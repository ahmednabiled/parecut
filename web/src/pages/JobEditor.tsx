import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ApiError, apiFetch } from "../api/client";
import type {
  ArabicDialect,
  Artifact,
  AudioFormat,
  EffectName,
  Job,
  StudioChain,
  TranscriptionLanguage,
} from "../api/types";
import Inspector from "../components/editor/Inspector";
import Timeline from "../components/editor/Timeline";
import type { EditorTrack } from "../components/editor/types";
import Viewer from "../components/editor/Viewer";
import Icon from "../components/Icon";
import StatusPill from "../components/StatusPill";
import { useJobEvents } from "../hooks/useJobEvents";
import { useTimelineAudio } from "../hooks/useTimelineAudio";
import { applyJobEvent, type LiveJobEvent } from "../lib/jobEvents";
import {
  captionCueKey,
  chunkCaptions,
  cuesToSrt,
  parseTranscript,
  type CaptionCue,
} from "../lib/captions";
import {
  AUDIO_KINDS,
  DEFAULT_ARABIC_DIALECT,
  DEFAULT_AUDIO_FORMAT,
  DEFAULT_LANGUAGES,
  DEFAULT_STUDIO_PARAMS,
  effectLabel,
  RUNNING_STATUSES,
} from "../lib/effects";
import { formatDuration } from "../lib/format";
import { renderMixWav, type RealtimeStudioParams } from "../lib/studioDsp";

interface Shortfall {
  required: number;
  available: number;
}

interface TranscriptSource {
  job: Job;
  artifact: Artifact;
}

const EMPTY_EFFECTS: Job[] = [];

function findArtifact(
  job: Job | null,
  kind: string,
  format: string,
): Artifact | null {
  return (
    job?.artifacts.find(
      (artifact) => artifact.kind === kind && artifact.format === format,
    ) ?? null
  );
}

function locateTranscript(
  project: Job | null,
  effects: Job[],
  selectedTrackId: string,
): TranscriptSource | null {
  if (!project) return null;
  const sourceId = selectedTrackId === "original" ? null : selectedTrackId;

  for (let index = effects.length - 1; index >= 0; index -= 1) {
    const run = effects[index];
    if (run.effect !== "transcribe" || run.status !== "completed") continue;
    if ((run.source_artifact_id ?? null) !== sourceId) continue;
    const artifact =
      findArtifact(run, "transcript_before", "json") ??
      findArtifact(run, "transcript_after", "json");
    if (artifact) return { job: run, artifact };
  }

  if (sourceId !== null) return null;

  const artifact =
    findArtifact(project, "transcript_before", "json") ??
    findArtifact(project, "transcript_after", "json");
  return artifact ? { job: project, artifact } : null;
}

function locateSpeakerJob(
  project: Job | null,
  effects: Job[],
  selectedTrackId: string,
): Job | null {
  if (!project) return null;
  const sourceId = selectedTrackId === "original" ? null : selectedTrackId;

  for (let index = effects.length - 1; index >= 0; index -= 1) {
    const run = effects[index];
    if (run.effect !== "transcribe" || run.status !== "completed") continue;
    if ((run.source_artifact_id ?? null) !== sourceId) continue;
    if (Object.keys(run.speaker_roles ?? {}).length > 0) {
      return run;
    }
  }

  if (sourceId !== null) return null;
  return Object.keys(project.speaker_roles ?? {}).length > 0 ? project : null;
}

function buildTracks(project: Job | null, effects: Job[]): EditorTrack[] {
  if (!project) return [];

  const tracks: EditorTrack[] = [
    {
      id: "original",
      label: "Original audio",
      src: project.source_url,
      peaksSrc: project.source_peaks_url,
      kind: "original",
      group: "Source",
    },
  ];

  const mergedArtifacts: Artifact[] = [];
  for (const artifact of project.artifacts) {
    if (!AUDIO_KINDS.has(artifact.kind)) continue;
    if (artifact.kind === "merged_audio") {
      mergedArtifacts.push(artifact);
      continue;
    }
    tracks.push({
      id: artifact.id,
      label: artifact.label,
      src: artifact.content_url,
      peaksSrc: artifact.peaks_url,
      kind: "audio",
      group: "Project files",
      artifact,
    });
  }

  for (const run of effects) {
    if (run.status !== "completed") continue;
    for (const artifact of run.artifacts) {
      if (!AUDIO_KINDS.has(artifact.kind)) continue;
      tracks.push({
        id: artifact.id,
        label: artifact.label,
        src: artifact.content_url,
        peaksSrc: artifact.peaks_url,
        kind: "audio",
        group: effectLabel(run.effect),
        artifact,
      });
    }
  }

  for (const artifact of mergedArtifacts) {
    tracks.push({
      id: artifact.id,
      label: artifact.label,
      src: artifact.content_url,
      peaksSrc: artifact.peaks_url,
      kind: "audio",
      group: "Merged stems",
      artifact,
    });
  }

  return tracks;
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function runProgress(run: Job): number | null {
  const states = Object.values(run.stage_states ?? {}).filter(
    (state) => state.status !== "skipped",
  );
  if (states.length === 0) return null;
  const total = states.reduce((sum, state) => sum + (state.percent ?? 0), 0);
  return Math.round(total / states.length);
}

function readStoredCaptions(storageKey: string | null): Record<string, string> {
  if (!storageKey) return {};
  try {
    const raw = window.localStorage.getItem(storageKey);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function sanitizeStudioParams(raw: unknown): RealtimeStudioParams {
  if (!raw || typeof raw !== "object") return DEFAULT_STUDIO_PARAMS;
  const record = raw as Partial<Record<keyof RealtimeStudioParams, unknown>>;
  return {
    enabled:
      typeof record.enabled === "boolean"
        ? record.enabled
        : DEFAULT_STUDIO_PARAMS.enabled,
    gain_db: clamp(
      numberOr(record.gain_db, DEFAULT_STUDIO_PARAMS.gain_db),
      -24,
      24,
    ),
    highpass_hz: clamp(
      numberOr(record.highpass_hz, DEFAULT_STUDIO_PARAMS.highpass_hz),
      20,
      300,
    ),
    body_db: clamp(
      numberOr(record.body_db, DEFAULT_STUDIO_PARAMS.body_db),
      -12,
      12,
    ),
    mud_db: clamp(
      numberOr(record.mud_db, DEFAULT_STUDIO_PARAMS.mud_db),
      -12,
      6,
    ),
    presence_db: clamp(
      numberOr(record.presence_db, DEFAULT_STUDIO_PARAMS.presence_db),
      -12,
      12,
    ),
    deesser: clamp(
      numberOr(record.deesser, DEFAULT_STUDIO_PARAMS.deesser),
      0,
      1,
    ),
    compressor_threshold_db: clamp(
      numberOr(
        record.compressor_threshold_db,
        DEFAULT_STUDIO_PARAMS.compressor_threshold_db,
      ),
      -60,
      0,
    ),
    compressor_ratio: clamp(
      numberOr(
        record.compressor_ratio,
        DEFAULT_STUDIO_PARAMS.compressor_ratio,
      ),
      1,
      20,
    ),
    compressor_attack_ms: clamp(
      numberOr(
        record.compressor_attack_ms,
        DEFAULT_STUDIO_PARAMS.compressor_attack_ms,
      ),
      0.1,
      200,
    ),
    compressor_release_ms: clamp(
      numberOr(
        record.compressor_release_ms,
        DEFAULT_STUDIO_PARAMS.compressor_release_ms,
      ),
      10,
      2000,
    ),
    limiter_db: clamp(
      numberOr(record.limiter_db, DEFAULT_STUDIO_PARAMS.limiter_db),
      -12,
      0,
    ),
  };
}

function readStoredStudioMap(
  storageKey: string | null,
): Record<string, RealtimeStudioParams> {
  if (!storageKey) return {};
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, RealtimeStudioParams> = {};
    for (const [trackId, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (value && typeof value === "object") {
        result[trackId] = sanitizeStudioParams(value);
      }
    }
    return result;
  } catch {
    return {};
  }
}

function readStoredVolumesMap(
  storageKey: string | null,
): Record<string, number> {
  if (!storageKey) return {};
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, number> = {};
    for (const [trackId, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (typeof value === "number" && Number.isFinite(value)) {
        result[trackId] = clamp(value, -24, 12);
      }
    }
    return result;
  } catch {
    return {};
  }
}

export default function JobEditor() {
  const { id } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [chunkWords, setChunkWords] = useState(5);
  const [muted, setMuted] = useState<Record<string, boolean>>({});
  const [autoSolo, setAutoSolo] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem("parecut-editor-auto-solo");
      return saved === null ? true : saved === "true";
    } catch {
      return true;
    }
  });
  const [selectedTrackId, setSelectedTrackId] = useState("original");
  const [deletingTrackId, setDeletingTrackId] = useState<string | null>(null);
  const [captionEditsState, setCaptionEditsState] = useState<{
    key: string | null;
    edits: Record<string, string>;
  } | null>(null);
  const studioStorageKey = id ? `parecut-studio-tracks:${id}` : null;
  const [studioState, setStudioState] = useState<{
    key: string | null;
    byTrack: Record<string, RealtimeStudioParams>;
  } | null>(null);
  const studioParamsByTrack = useMemo(
    () =>
      studioState && studioState.key === studioStorageKey
        ? studioState.byTrack
        : readStoredStudioMap(studioStorageKey),
    [studioState, studioStorageKey],
  );
  const volumeStorageKey = id ? `parecut-track-volumes:${id}` : null;
  const [volumeState, setVolumeState] = useState<{
    key: string | null;
    byTrack: Record<string, number>;
  } | null>(null);
  const trackVolumesDb = useMemo(
    () =>
      volumeState && volumeState.key === volumeStorageKey
        ? volumeState.byTrack
        : readStoredVolumesMap(volumeStorageKey),
    [volumeState, volumeStorageKey],
  );
  const handleChangeTrackVolume = useCallback(
    (trackId: string, volumeDb: number) => {
      const clamped = clamp(volumeDb, -24, 12);
      const updated = {
        ...trackVolumesDb,
        [trackId]: clamped,
      };
      if (volumeStorageKey) {
        try {
          window.localStorage.setItem(
            volumeStorageKey,
            JSON.stringify(updated),
          );
        } catch {
          // Persistence is best effort.
        }
      }
      setVolumeState({ key: volumeStorageKey, byTrack: updated });
    },
    [trackVolumesDb, volumeStorageKey],
  );
  const [merging, setMerging] = useState(false);
  const [mergeError, setMergeError] = useState<string | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [projectError, setProjectError] = useState<string | null>(null);
  const [shortfall, setShortfall] = useState<Shortfall | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [confirmDeleteProject, setConfirmDeleteProject] = useState(false);

  const projectQuery = useQuery<Job>({
    queryKey: ["job", id],
    queryFn: () => apiFetch<Job>(`/api/jobs/${id}`),
    enabled: Boolean(id),
    refetchInterval: (query) =>
      query.state.data && RUNNING_STATUSES.has(query.state.data.status)
        ? 2500
        : false,
  });

  const effectsQuery = useQuery<Job[]>({
    queryKey: ["job-effects", id],
    queryFn: () => apiFetch<Job[]>(`/api/jobs/${id}/effects`),
    enabled: Boolean(id),
    refetchInterval: (query) =>
      query.state.data?.some((run) => RUNNING_STATUSES.has(run.status))
        ? 2500
        : false,
  });

  const project = projectQuery.data ?? null;
  const effects = effectsQuery.data ?? EMPTY_EFFECTS;

  const activeEffectRun = useMemo(
    () => effects.find((run) => RUNNING_STATUSES.has(run.status)) ?? null,
    [effects],
  );
  const liveJobId =
    project && RUNNING_STATUSES.has(project.status)
      ? project.id
      : activeEffectRun?.id;

  const handleLiveEvent = useCallback(
    (event: LiveJobEvent) => {
      if (!liveJobId || !id) return;
      if (liveJobId === id) {
        queryClient.setQueryData<Job>(["job", id], (current) =>
          current ? applyJobEvent(current, event) : current,
        );
      } else {
        queryClient.setQueryData<Job[]>(["job-effects", id], (current) =>
          current?.map((run) =>
            run.id === liveJobId ? applyJobEvent(run, event) : run,
          ),
        );
      }
      if (event.type === "job.completed" || event.type === "job.failed") {
        void queryClient.invalidateQueries({ queryKey: ["job", id] });
        void queryClient.invalidateQueries({ queryKey: ["job-effects", id] });
        void queryClient.invalidateQueries({ queryKey: ["profile"] });
      }
    },
    [id, liveJobId, queryClient],
  );

  useJobEvents(liveJobId, Boolean(liveJobId), handleLiveEvent);

  const tracks = useMemo(() => buildTracks(project, effects), [project, effects]);
  const selectedTrack = useMemo(
    () =>
      tracks.find((track) => track.id === selectedTrackId) ??
      tracks[0] ??
      null,
    [tracks, selectedTrackId],
  );
  const activeTrackId = selectedTrack?.id ?? "original";
  const selectedStudioParams =
    studioParamsByTrack[activeTrackId] ?? DEFAULT_STUDIO_PARAMS;
  const handleStudioChange = useCallback(
    (next: RealtimeStudioParams) => {
      const updated = {
        ...studioParamsByTrack,
        [activeTrackId]: next,
      };
      if (studioStorageKey) {
        try {
          window.localStorage.setItem(
            studioStorageKey,
            JSON.stringify(updated),
          );
        } catch {
          // Persistence is best effort.
        }
      }
      setStudioState({ key: studioStorageKey, byTrack: updated });
    },
    [activeTrackId, studioParamsByTrack, studioStorageKey],
  );
  const transcriptSource = useMemo(
    () => locateTranscript(project, effects, activeTrackId),
    [project, effects, activeTrackId],
  );
  const sourceTranscript = useMemo(
    () => locateTranscript(project, effects, "original"),
    [project, effects],
  );
  const speakerJob = useMemo(
    () => locateSpeakerJob(project, effects, "original"),
    [project, effects],
  );
  const transcriptArtifact = transcriptSource?.artifact ?? null;

  const transcriptQuery = useQuery<string>({
    queryKey: ["transcript", transcriptArtifact?.id],
    queryFn: async () => {
      if (!transcriptArtifact) throw new Error("No transcript");
      const response = await fetch(transcriptArtifact.content_url, {
        credentials: "include",
        cache: "no-store",
      });
      if (!response.ok) {
        throw new Error("Could not load the transcript.");
      }
      return response.text();
    },
    enabled: Boolean(transcriptArtifact),
    staleTime: Infinity,
  });

  const segments = useMemo(
    () => parseTranscript(transcriptQuery.data ?? ""),
    [transcriptQuery.data],
  );
  const cues = useMemo(
    () => chunkCaptions(segments, chunkWords),
    [segments, chunkWords],
  );
  const storageKey = transcriptArtifact
    ? `parecut-captions:${id}:${transcriptArtifact.id}`
    : null;

  const captionEdits = useMemo(
    () =>
      captionEditsState && captionEditsState.key === storageKey
        ? captionEditsState.edits
        : readStoredCaptions(storageKey),
    [captionEditsState, storageKey],
  );

  const editedCues = useMemo(
    () =>
      cues.map((cue) => {
        const edit = captionEdits[captionCueKey(cue)];
        return edit ? { ...cue, text: edit } : cue;
      }),
    [cues, captionEdits],
  );

  const duration = project?.duration_seconds ?? 0;
  const mutedTracks = useMemo(
    () =>
      Object.fromEntries(
        tracks.map((track) => [
          track.id,
          muted[track.id] ?? track.kind !== "original",
        ]),
      ) as Record<string, boolean>,
    [tracks, muted],
  );
  const activeMixTracks = useMemo(
    () =>
      tracks
        .filter((track) => !mutedTracks[track.id])
        .map((track) => ({
          id: track.id,
          label: track.label,
          src: track.src,
          params: studioParamsByTrack[track.id] ?? DEFAULT_STUDIO_PARAMS,
          volumeDb: trackVolumesDb[track.id] ?? 0,
        })),
    [tracks, mutedTracks, studioParamsByTrack, trackVolumesDb],
  );
  const audio = useTimelineAudio(
    tracks,
    mutedTracks,
    duration > 0 ? duration : 3600,
    studioParamsByTrack,
    trackVolumesDb,
  );

  const applyMutation = useMutation({
    mutationFn: (variables: {
      effect: EffectName;
      enhanceMix?: number;
      dereverb?: boolean;
      studio?: StudioChain;
      languages?: TranscriptionLanguage[];
      audioFormat?: AudioFormat;
      arabicDialect?: ArabicDialect;
      sourceArtifactId?: string;
    }) => {
      const payload: Record<string, unknown> = { effect: variables.effect };
      if (variables.enhanceMix !== undefined) {
        payload.enhance_mix = variables.enhanceMix;
      }
      if (variables.dereverb !== undefined) {
        payload.dereverb = variables.dereverb;
      }
      if (variables.effect !== "enhance" && variables.studio !== undefined) {
        payload.studio = variables.studio;
      }
      if (variables.languages !== undefined) {
        payload.languages = variables.languages;
      }
      if (variables.arabicDialect !== undefined) {
        payload.arabic_dialect = variables.arabicDialect;
      }
      if (variables.audioFormat !== undefined) {
        payload.audio_format = variables.audioFormat;
      }
      if (variables.sourceArtifactId !== undefined) {
        payload.source_artifact_id = variables.sourceArtifactId;
      }
      return apiFetch<Job>(`/api/jobs/${id}/effects`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
    },
    onSuccess: (run) => {
      queryClient.setQueryData<Job[]>(["job-effects", id], (current) => [
        ...(current ?? []),
        run,
      ]);
      void queryClient.invalidateQueries({ queryKey: ["job-effects", id] });
      void queryClient.invalidateQueries({ queryKey: ["profile"] });
      setApplyError(null);
      setShortfall(null);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 402) {
        const payload = error.payload as {
          required_minutes?: unknown;
          available_minutes?: unknown;
        } | null;
        setShortfall({
          required: numberOr(payload?.required_minutes, 1),
          available: numberOr(payload?.available_minutes, 0),
        });
        setApplyError(null);
        return;
      }
      setShortfall(null);
      setApplyError(
        error instanceof Error
          ? error.message
          : "Could not apply the effect. Try again.",
      );
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (artifactId: string) =>
      apiFetch<void>(`/api/jobs/${id}/artifacts/${artifactId}`, {
        method: "DELETE",
      }),
    onMutate: (artifactId) => {
      setDeletingTrackId(artifactId);
      setApplyError(null);
    },
    onSuccess: () => {
      setDeletingTrackId(null);
      void queryClient.invalidateQueries({ queryKey: ["job", id] });
      void queryClient.invalidateQueries({ queryKey: ["job-effects", id] });
    },
    onError: (error) => {
      setDeletingTrackId(null);
      setApplyError(
        error instanceof Error
          ? error.message
          : "Could not delete the track. Try again.",
      );
    },
  });

  const renameMutation = useMutation({
    mutationFn: (sourceFilename: string) =>
      apiFetch<Job>(`/api/jobs/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ source_filename: sourceFilename }),
      }),
    onSuccess: (updated) => {
      queryClient.setQueryData(["job", id], updated);
      void queryClient.invalidateQueries({ queryKey: ["profile"] });
      setRenaming(false);
      setProjectError(null);
    },
    onError: (error) => {
      setProjectError(
        error instanceof Error ? error.message : "Could not rename project.",
      );
    },
  });

  const deleteProjectMutation = useMutation({
    mutationFn: () =>
      apiFetch<void>(`/api/jobs/${id}`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["profile"] });
      navigate("/", { replace: true });
    },
    onError: (error) => {
      setConfirmDeleteProject(false);
      setProjectError(
        error instanceof Error ? error.message : "Could not delete project.",
      );
    },
  });

  const handleDeleteTrack = useCallback(
    (trackId: string) => {
      deleteMutation.mutate(trackId);
    },
    [deleteMutation],
  );

  const handleApply = useCallback(
    (
      effect: EffectName,
      enhanceMix?: number,
      studio?: StudioChain,
      languages?: TranscriptionLanguage[],
      audioFormat?: AudioFormat,
      arabicDialect?: ArabicDialect,
      dereverb?: boolean,
    ) => {
      setApplyError(null);
      setShortfall(null);
      const sourceArtifactId =
        selectedTrack && selectedTrack.kind !== "original"
          ? selectedTrack.id
          : undefined;
      applyMutation.mutate({
        effect,
        enhanceMix,
        dereverb,
        studio: effect === "enhance" ? undefined : studio,
        languages,
        audioFormat,
        arabicDialect,
        sourceArtifactId,
      });
    },
    [applyMutation, selectedTrack],
  );

  const handleToggleMute = useCallback(
    (trackId: string) => {
      const track = tracks.find((item) => item.id === trackId);
      setMuted((current) => {
        const isMuted =
          current[trackId] ?? (track ? track.kind !== "original" : true);
        return { ...current, [trackId]: !isMuted };
      });
    },
    [tracks],
  );

  const soloTrack = useCallback(
    (trackId: string) => {
      setMuted(
        Object.fromEntries(
          tracks.map((track) => [track.id, track.id !== trackId]),
        ) as Record<string, boolean>,
      );
    },
    [tracks],
  );

  const handleSelectTrack = useCallback(
    (trackId: string) => {
      setSelectedTrackId(trackId);
      if (autoSolo) {
        soloTrack(trackId);
      }
    },
    [autoSolo, soloTrack],
  );

  const handleToggleAutoSolo = useCallback(() => {
    setAutoSolo((current) => {
      const next = !current;
      try {
        window.localStorage.setItem("parecut-editor-auto-solo", String(next));
      } catch {
        // Persistence is best effort.
      }
      if (next) {
        soloTrack(activeTrackId);
      }
      return next;
    });
  }, [activeTrackId, soloTrack]);

  const handleAuditionMergeTracks = useCallback(
    (trackIds: string[]) => {
      const selectedSet = new Set(trackIds);
      if (autoSolo) {
        setAutoSolo(false);
        try {
          window.localStorage.setItem("parecut-editor-auto-solo", "false");
        } catch {
          // Persistence is best effort.
        }
      }
      setMuted(
        Object.fromEntries(
          tracks.map((track) => [track.id, !selectedSet.has(track.id)]),
        ) as Record<string, boolean>,
      );
    },
    [autoSolo, tracks],
  );

  const handleMergeTracks = useCallback(
    async (trackIds: string[], label: string) => {
      if (!id) return;
      const chosen = tracks.filter((track) => trackIds.includes(track.id));
      if (chosen.length < 2) {
        throw new Error("Select at least 2 tracks to merge.");
      }

      setMerging(true);
      setMergeError(null);
      try {
        const blob = await renderMixWav(
          chosen.map((track) => ({
            src: track.src,
            params: studioParamsByTrack[track.id] ?? DEFAULT_STUDIO_PARAMS,
            volumeDb: trackVolumesDb[track.id] ?? 0,
          })),
        );

        const presign = await apiFetch<{
          upload_url: string;
          upload_key: string;
        }>("/api/uploads", {
          method: "POST",
          body: JSON.stringify({
            filename: "merged.wav",
            size_bytes: blob.size,
            content_type: "audio/wav",
          }),
        });

        const sameOrigin =
          presign.upload_url.startsWith("/") ||
          presign.upload_url.startsWith(window.location.origin);
        const putRes = await fetch(presign.upload_url, {
          method: "PUT",
          headers: { "Content-Type": "audio/wav" },
          credentials: sameOrigin ? "include" : "omit",
          body: blob,
        });
        if (!putRes.ok) {
          throw new Error(`Failed to upload merged stem (${putRes.status}).`);
        }

        const created = await apiFetch<Artifact>(`/api/jobs/${id}/merged`, {
          method: "POST",
          body: JSON.stringify({
            upload_key: presign.upload_key,
            label,
            format: "wav",
          }),
        });

        queryClient.setQueryData<Job>(["job", id], (current) =>
          current
            ? {
                ...current,
                artifacts: [...current.artifacts, created],
              }
            : current,
        );
        void queryClient.invalidateQueries({ queryKey: ["job", id] });

        setSelectedTrackId(created.id);
        setMuted({
          ...Object.fromEntries(tracks.map((track) => [track.id, true])),
          [created.id]: false,
        });
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "Could not merge selected tracks.";
        setMergeError(message);
        throw error;
      } finally {
        setMerging(false);
      }
    },
    [id, queryClient, studioParamsByTrack, trackVolumesDb, tracks],
  );

  const { toggle: togglePlay } = audio;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.code !== "Space" ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
      ) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.tagName === "BUTTON" ||
          target.tagName === "A" ||
          target.isContentEditable ||
          Boolean(
            target.closest(
              'button,a,[role="button"],[role="switch"],[role="slider"]',
            ),
          ))
      ) {
        return;
      }
      event.preventDefault();
      togglePlay();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [togglePlay]);

  const saveTranscriptMutation = useMutation({
    mutationFn: async (variables: {
      jobId: string;
      cue: CaptionCue;
      text: string;
      cueKey: string;
      keyForStorage: string | null;
    }) => {
      return apiFetch<Job>(`/api/jobs/${variables.jobId}/transcript`, {
        method: "PATCH",
        body: JSON.stringify({
          edits: [
            {
              start: variables.cue.start,
              end: variables.cue.end,
              text: variables.text,
            },
          ],
        }),
      });
    },
    onSuccess: (_updated, variables) => {
      setCaptionEditsState((prev) => {
        if (!prev || prev.key !== variables.keyForStorage) return prev;
        if (!(variables.cueKey in prev.edits)) return prev;
        const next = { ...prev.edits };
        delete next[variables.cueKey];
        if (variables.keyForStorage) {
          try {
            window.localStorage.setItem(
              variables.keyForStorage,
              JSON.stringify(next),
            );
          } catch {
            // Best effort cleanup.
          }
        }
        return { key: variables.keyForStorage, edits: next };
      });
      setProjectError(null);
      void queryClient.invalidateQueries({ queryKey: ["transcript"] });
      void queryClient.invalidateQueries({ queryKey: ["job-effects", id] });
      void queryClient.invalidateQueries({ queryKey: ["job", id] });
    },
    onError: (error) => {
      setProjectError(
        error instanceof Error
          ? error.message
          : "Could not save caption edit to transcript.",
      );
    },
  });

  const { mutate: saveTranscript } = saveTranscriptMutation;
  const transcriptJobId = transcriptSource?.job.id;

  const handleEditCue = useCallback(
    (cue: CaptionCue, text: string) => {
      const cueKey = captionCueKey(cue);
      setCaptionEditsState((prev) => {
        const base =
          prev && prev.key === storageKey
            ? prev.edits
            : readStoredCaptions(storageKey);
        const next = { ...base };
        if (text === cue.text) delete next[cueKey];
        else next[cueKey] = text;
        if (storageKey) {
          try {
            window.localStorage.setItem(storageKey, JSON.stringify(next));
          } catch {
            // Editing still works for this session without storage.
          }
        }
        return { key: storageKey, edits: next };
      });

      if (transcriptJobId && text.trim() !== cue.text.trim()) {
        saveTranscript({
          jobId: transcriptJobId,
          cue,
          text,
          cueKey,
          keyForStorage: storageKey,
        });
      }
    },
    [storageKey, transcriptJobId, saveTranscript],
  );

  const handleSpeakerUpdated = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["job-effects", id] });
    void queryClient.invalidateQueries({ queryKey: ["transcript"] });
  }, [queryClient, id]);

  function downloadCaptions() {
    if (!project || editedCues.length === 0) return;
    const srt = cuesToSrt(editedCues);
    const blob = new Blob([srt], {
      type: "application/x-subrip",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    const base = project.source_filename.replace(/\.[^.]+$/, "");
    const trackSlug =
      selectedTrack && selectedTrack.kind !== "original"
        ? selectedTrack.label
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "_")
            .replace(/^_|_$/g, "")
        : "";
    anchor.href = url;
    anchor.download = trackSlug
      ? `${base || "captions"}_${trackSlug}.srt`
      : `${base || "captions"}.srt`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  if (!id) {
    return (
      <div>
        <h1 className="text-[32px] font-semibold leading-10 tracking-[-0.02em]">
          Project not found
        </h1>
        <Link
          to="/"
          className="mt-4 inline-block text-sm text-on-surface-variant underline decoration-outline underline-offset-4 hover:text-on-surface"
        >
          Back to dashboard
        </Link>
      </div>
    );
  }

  if (projectQuery.isError) {
    return (
      <div>
        <h1 className="text-[32px] font-semibold leading-10 tracking-[-0.02em]">
          Project
        </h1>
        <p
          role="alert"
          className="mt-6 max-w-xl rounded-lg border border-error/25 bg-error-container px-4 py-3 text-sm text-on-error-container"
        >
          {projectQuery.error instanceof ApiError
            ? projectQuery.error.message
            : "Could not load this project."}
        </p>
        <Link
          to="/"
          className="mt-4 inline-block text-sm text-on-surface-variant underline decoration-outline underline-offset-4 hover:text-on-surface"
        >
          Back to dashboard
        </Link>
      </div>
    );
  }

  if (projectQuery.isPending || !project) {
    return (
      <div>
        <h1 className="text-[32px] font-semibold leading-10 tracking-[-0.02em]">
          Project
        </h1>
        <p className="mt-4 flex items-center gap-2 text-[13px] text-on-surface-variant">
          <span className="spinner" aria-hidden="true" />
          Loading project
        </p>
      </div>
    );
  }

  const processing = effects
    .filter((run) => RUNNING_STATUSES.has(run.status))
    .map((run) => ({
      id: run.id,
      effect: run.effect ?? "transcribe",
      label: run.effect ? effectLabel(run.effect) : "effect",
      percent: runProgress(run),
    }));

  const hasActiveRun =
    RUNNING_STATUSES.has(project.status) || processing.length > 0;

  function commitRename() {
    const trimmed = nameDraft.trim();
    if (!trimmed || trimmed === project?.source_filename) {
      setRenaming(false);
      return;
    }
    renameMutation.mutate(trimmed);
  }

  return (
    <div className="flex flex-col lg:h-full lg:min-h-0 lg:flex-1">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-outline-variant pb-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          {renaming ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                commitRename();
              }}
              className="flex items-center gap-1.5"
            >
              <input
                autoFocus
                aria-label="Project name"
                value={nameDraft}
                disabled={renameMutation.isPending}
                onChange={(event) => setNameDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    setRenaming(false);
                  }
                }}
                className="h-7 rounded border border-on-surface bg-surface-container-low px-2 text-[15px] font-medium text-on-surface focus:outline-none"
              />
              <button
                type="submit"
                disabled={renameMutation.isPending}
                aria-label="Save project name"
                className="grid size-7 place-items-center rounded-full text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface"
              >
                <Icon name="check" size={15} />
              </button>
              <button
                type="button"
                onClick={() => setRenaming(false)}
                aria-label="Cancel rename"
                className="grid size-7 place-items-center rounded-full text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface"
              >
                <Icon name="close" size={15} />
              </button>
            </form>
          ) : (
            <div className="flex min-w-0 items-center gap-1.5">
              <h1 className="truncate text-[18px] font-semibold leading-6 tracking-[-0.01em]">
                {project.source_filename}
              </h1>
              <button
                type="button"
                onClick={() => {
                  setNameDraft(project.source_filename);
                  setRenaming(true);
                }}
                aria-label="Rename project"
                title="Rename project"
                className="grid size-7 shrink-0 place-items-center rounded-full text-on-surface-variant transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface"
              >
                <Icon name="edit" size={14} />
              </button>
            </div>
          )}
          <StatusPill status={project.status} />
          <p className="font-mono text-[11px] text-on-surface-variant">
            {formatDuration(project.duration_seconds)} · {project.fps} fps
            {project.sample_rate ? ` · ${project.sample_rate} Hz` : ""}
            {" · "}
            {tracks.length} track{tracks.length === 1 ? "" : "s"}
            {" · "}
            {effects.length} effect run{effects.length === 1 ? "" : "s"}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {confirmDeleteProject ? (
            <div className="flex items-center gap-1 rounded-full border border-error/30 bg-error-container px-2.5 py-1">
              <span className="text-[11px] font-medium text-on-error-container">
                Delete project?
              </span>
              <button
                type="button"
                disabled={deleteProjectMutation.isPending}
                onClick={() => deleteProjectMutation.mutate()}
                aria-label="Confirm deleting project"
                className="grid size-6 place-items-center rounded-full text-on-error-container hover:bg-error/20"
              >
                <Icon name="check" size={14} />
              </button>
              <button
                type="button"
                disabled={deleteProjectMutation.isPending}
                onClick={() => setConfirmDeleteProject(false)}
                aria-label="Cancel deleting project"
                className="grid size-6 place-items-center rounded-full text-on-error-container hover:bg-error/20"
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={hasActiveRun || deleteProjectMutation.isPending}
              onClick={() => setConfirmDeleteProject(true)}
              aria-label="Delete project"
              title={
                hasActiveRun
                  ? "Wait for processing to finish before deleting"
                  : "Delete project"
              }
              className="grid size-8 shrink-0 place-items-center rounded-full text-on-surface-variant transition-colors duration-150 ease-standard hover:bg-error-container hover:text-error disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Icon name="delete" size={16} />
            </button>
          )}
          <Link
            to="/"
            aria-label="Back to dashboard"
            className="grid size-8 shrink-0 place-items-center rounded-full text-on-surface-variant transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface"
          >
            <Icon name="arrow_back" size={16} />
          </Link>
        </div>
      </div>

      {projectError ? (
        <div
          role="alert"
          className="mt-4 flex shrink-0 items-center justify-between gap-3 rounded-lg border border-error/25 bg-error-container px-4 py-3 text-sm text-on-error-container"
        >
          <p>{projectError}</p>
          <button
            type="button"
            onClick={() => setProjectError(null)}
            aria-label="Dismiss error"
            className="grid size-6 shrink-0 place-items-center rounded-full text-on-error-container hover:bg-error/20"
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      ) : null}

      {project.status === "failed" ? (
        <div
          role="alert"
          className="mt-4 shrink-0 rounded-xl border border-error/25 bg-error-container p-4 text-sm text-on-error-container"
        >
          <p className="font-medium">
            This project failed{project.error_code ? ` (${project.error_code})` : ""}.
          </p>
          <p className="mt-1 text-on-error-container/80">
            Reserved credits were refunded. The source file is still available
            in the timeline.
          </p>
        </div>
      ) : null}

      <div className="mt-4 grid min-h-0 min-w-0 gap-6 lg:flex-1 lg:grid-cols-[minmax(0,1fr)_minmax(18.5rem,22rem)] lg:overflow-hidden xl:grid-cols-[minmax(0,1fr)_minmax(20rem,23rem)]">
        <div className="flex min-h-0 min-w-0 flex-col gap-6 lg:grid lg:min-h-0 lg:grid-rows-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
          <Viewer
            cues={editedCues}
            currentTime={audio.currentTime}
            chunkWords={chunkWords}
            onChunkWords={setChunkWords}
            onSeek={audio.seek}
            onEditCue={handleEditCue}
            onDownload={downloadCaptions}
            loading={Boolean(transcriptSource) && transcriptQuery.isPending}
            error={transcriptQuery.isError}
            hasTranscript={Boolean(transcriptSource)}
          />
          <Timeline
            tracks={tracks}
            muted={mutedTracks}
            onToggleMute={handleToggleMute}
            autoSolo={autoSolo}
            onToggleAutoSolo={handleToggleAutoSolo}
            selectedTrackId={activeTrackId}
            onSelectTrack={handleSelectTrack}
            onDeleteTrack={handleDeleteTrack}
            deletingTrackId={deletingTrackId}
            duration={duration}
            currentTime={audio.currentTime}
            getCurrentTime={audio.getCurrentTime}
            onSeek={audio.seek}
            isPlaying={audio.isPlaying}
            onTogglePlay={audio.toggle}
            levels={audio.levels}
            processing={processing}
            studioParamsByTrack={studioParamsByTrack}
            trackVolumesDb={trackVolumesDb}
            onChangeTrackVolume={handleChangeTrackVolume}
            onMergeTracks={handleMergeTracks}
            onAuditionMergeTracks={handleAuditionMergeTracks}
            merging={merging}
            mergeError={mergeError}
          />
        </div>

        <Inspector
          effects={effects}
          durationSeconds={project.duration_seconds}
          applying={
            applyMutation.isPending
              ? (applyMutation.variables?.effect ?? null)
              : null
          }
          onApply={handleApply}
          inputLabel={selectedTrack?.label ?? "Original audio"}
          selectedTrackSrc={selectedTrack?.src ?? null}
          selectedTrackLabel={selectedTrack?.label ?? "Original audio"}
          studioParams={selectedStudioParams}
          onStudioChange={handleStudioChange}
          activeMixTracks={activeMixTracks}
          error={applyError}
          shortfall={shortfall}
          transcriptJob={transcriptSource?.job ?? sourceTranscript?.job ?? null}
          speakerJob={speakerJob}
          onSpeakerUpdated={handleSpeakerUpdated}
          defaultMix={project.pipeline_config.enhance_mix}
          defaultDereverb={project.pipeline_config.dereverb ?? true}
          defaultLanguages={
            project.pipeline_config.transcription_languages ??
            DEFAULT_LANGUAGES
          }
          defaultAudioFormat={
            project.pipeline_config.audio_format ?? DEFAULT_AUDIO_FORMAT
          }
          defaultDialect={
            project.pipeline_config.arabic_dialect ?? DEFAULT_ARABIC_DIALECT
          }
        />
      </div>

      <div className="hidden">
        {tracks.map((track) => (
          <audio
            key={track.id}
            ref={audio.registerTrack(track.id)}
            src={track.src}
            preload={mutedTracks[track.id] ? "none" : "metadata"}
          />
        ))}
      </div>
    </div>
  );
}
