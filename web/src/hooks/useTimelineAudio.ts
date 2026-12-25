import { useCallback, useEffect, useRef, useState } from "react";
import {
  createStudioDspChain,
  dbToGain,
  type RealtimeStudioParams,
  type StudioDspChain,
} from "../lib/studioDsp";

export interface TimelineTrack {
  id: string;
  label: string;
  src: string;
  kind: "original" | "audio";
}

interface Levels {
  left: number;
  right: number;
}

const BYPASSED_STUDIO_PARAMS: RealtimeStudioParams = {
  enabled: false,
  gain_db: 0,
  highpass_hz: 10,
  body_db: 0,
  mud_db: 0,
  presence_db: 0,
  deesser: 0,
  compressor_threshold_db: 0,
  compressor_ratio: 1,
  compressor_attack_ms: 15,
  compressor_release_ms: 150,
  limiter_db: 0,
};

function linearTrackGain(isMuted: boolean, volumeDb?: number): number {
  if (isMuted) return 0;
  if (typeof volumeDb !== "number" || !Number.isFinite(volumeDb)) return 1;
  const clamped = Math.min(12, Math.max(-24, volumeDb));
  return dbToGain(clamped);
}

export function useTimelineAudio(
  tracks: TimelineTrack[],
  muted: Record<string, boolean>,
  duration: number,
  studioParamsByTrack?: Record<string, RealtimeStudioParams>,
  trackVolumesDb?: Record<string, number>,
) {
  const elements = useRef(new Map<string, HTMLAudioElement>());
  const refCallbacks = useRef(
    new Map<string, (element: HTMLAudioElement | null) => void>(),
  );
  const contextRef = useRef<AudioContext | null>(null);
  const sourcesRef = useRef(new Map<string, MediaElementAudioSourceNode>());
  const gainsRef = useRef(new Map<string, GainNode>());
  const dspChainsRef = useRef(new Map<string, StudioDspChain>());
  const studioParamsByTrackRef = useRef<
    Record<string, RealtimeStudioParams> | undefined
  >(studioParamsByTrack);
  const trackVolumesDbRef = useRef<Record<string, number> | undefined>(
    trackVolumesDb,
  );
  const analyserRef = useRef<AnalyserNode | null>(null);
  const analyserDataRef = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const rafRef = useRef<number | null>(null);
  const masterRef = useRef<HTMLAudioElement | null>(null);
  const timeRef = useRef(0);
  const lastUiRef = useRef(0);
  const seekTargetRef = useRef<number | null>(null);
  const seekStartedRef = useRef(0);
  const lastResyncRef = useRef(new Map<string, number>());
  const mutedRef = useRef(muted);
  const isPlayingRef = useRef(false);
  const playSessionRef = useRef(0);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [levels, setLevels] = useState<Levels>({ left: 0, right: 0 });

  const pickMaster = useCallback((): HTMLAudioElement | null => {
    for (const [id, element] of elements.current.entries()) {
      if (!mutedRef.current[id]) return element;
    }
    return (
      elements.current.get("original") ??
      Array.from(elements.current.values())[0] ??
      null
    );
  }, []);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  const tracksKey = tracks.map((track) => track.id).join("|");

  const registerTrack = useCallback((id: string) => {
    let callback = refCallbacks.current.get(id);
    if (!callback) {
      callback = (element: HTMLAudioElement | null) => {
        if (element) {
          element.dataset.trackId = id;
          elements.current.set(id, element);
          return;
        }
        elements.current.delete(id);
        const source = sourcesRef.current.get(id);
        if (source) {
          try {
            source.disconnect();
          } catch {
            // Already disconnected.
          }
          sourcesRef.current.delete(id);
        }
        const gain = gainsRef.current.get(id);
        if (gain) {
          try {
            gain.disconnect();
          } catch {
            // Already disconnected.
          }
          gainsRef.current.delete(id);
        }
        const chain = dspChainsRef.current.get(id);
        if (chain) {
          chain.disconnect();
          dspChainsRef.current.delete(id);
        }
      };
      refCallbacks.current.set(id, callback);
    }
    return callback;
  }, []);

  const pause = useCallback(() => {
    playSessionRef.current += 1;
    isPlayingRef.current = false;
    for (const element of elements.current.values()) {
      element.pause();
    }
    const master = masterRef.current;
    if (master) {
      timeRef.current = master.currentTime;
      setCurrentTime(master.currentTime);
    }
    setIsPlaying(false);
    setLevels({ left: 0, right: 0 });
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const tick = useCallback(function tick() {
    const master = masterRef.current;
    if (master) {
      const seekTarget = seekTargetRef.current;
      let displayTime = master.currentTime;

      if (seekTarget !== null) {
        const elapsed = performance.now() - seekStartedRef.current;
        if (
          (!master.seeking && Math.abs(master.currentTime - seekTarget) < 0.5) ||
          elapsed > 700
        ) {
          seekTargetRef.current = null;
        } else {
          displayTime = seekTarget;
        }
      } else if (!master.paused) {
        const nowMs = performance.now();
        for (const [id, element] of elements.current.entries()) {
          if (
            element === master ||
            mutedRef.current[id] ||
            element.seeking ||
            element.ended
          ) {
            continue;
          }
          if (element.paused) {
            if (element.readyState >= 2) {
              const last = lastResyncRef.current.get(id) ?? 0;
              if (nowMs - last > 500) {
                lastResyncRef.current.set(id, nowMs);
                try {
                  element.currentTime = Math.min(
                    master.currentTime,
                    element.duration || master.currentTime,
                  );
                } catch {
                  // Element may not be seekable yet.
                }
                void element.play().catch(() => undefined);
              }
            }
            continue;
          }
          if (Math.abs(element.currentTime - master.currentTime) <= 0.15) {
            continue;
          }
          const last = lastResyncRef.current.get(id) ?? 0;
          if (nowMs - last < 600) {
            continue;
          }
          lastResyncRef.current.set(id, nowMs);
          try {
            element.currentTime = Math.min(
              master.currentTime,
              element.duration || master.currentTime,
            );
          } catch {
            // The element may not be seekable yet.
          }
        }
      }

      timeRef.current = displayTime;
      if (master.ended) {
        pause();
        return;
      }
    }

    const now = performance.now();
    if (now - lastUiRef.current >= 100) {
      lastUiRef.current = now;
      setCurrentTime(timeRef.current);

      const analyser = analyserRef.current;
      if (analyser) {
        if (
          !analyserDataRef.current ||
          analyserDataRef.current.length !== analyser.fftSize
        ) {
          analyserDataRef.current = new Uint8Array(analyser.fftSize);
        }
        const data = analyserDataRef.current;
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        let peak = 0;
        for (const value of data) {
          const sample = (value - 128) / 128;
          sum += sample * sample;
          peak = Math.max(peak, Math.abs(sample));
        }
        const rms = Math.sqrt(sum / data.length);
        const level = Math.min(1, Math.max(rms * 2.4, peak * 0.6));
        setLevels({ left: level, right: level });
      }
    }

    rafRef.current = requestAnimationFrame(tick);
  }, [pause]);

  const ensureGraph = useCallback(() => {
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctor) return null;

    if (contextRef.current === null) {
      const context = new Ctor();
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.7;
      analyser.connect(context.destination);
      contextRef.current = context;
      analyserRef.current = analyser;
    }

    const context = contextRef.current;
    const analyser = analyserRef.current as AnalyserNode;
    for (const [id, element] of elements.current) {
      if (!sourcesRef.current.has(id)) {
        try {
          const source = context.createMediaElementSource(element);
          const gain = context.createGain();
          const trackParams =
            studioParamsByTrackRef.current?.[id] ?? BYPASSED_STUDIO_PARAMS;
          const chain = createStudioDspChain(context, trackParams);
          source.connect(gain);
          gain.connect(chain.input);
          chain.output.connect(analyser);
          sourcesRef.current.set(id, source);
          gainsRef.current.set(id, gain);
          dspChainsRef.current.set(id, chain);
        } catch {
          // A media element can only be connected once; ignore failures.
        }
      }
      const gain = gainsRef.current.get(id);
      if (gain) {
        gain.gain.value = linearTrackGain(
          Boolean(mutedRef.current[id]),
          trackVolumesDbRef.current?.[id],
        );
      }
      // oxlint-disable-next-line react/immutability
      element.muted = false;
      element.volume = 1;
    }
    return context;
  }, []);

  const play = useCallback(async () => {
    const entries = Array.from(elements.current.entries());
    if (entries.length === 0) return;

    const session = ++playSessionRef.current;
    const context = ensureGraph();
    const activeMaster = pickMaster() ?? entries[0][1];
    masterRef.current = activeMaster;

    const target = activeMaster.ended
      ? 0
      : (seekTargetRef.current ?? timeRef.current);

    const activeEntries = entries.filter(([id]) => !mutedRef.current[id]);
    const toPlay =
      activeEntries.length > 0
        ? activeEntries
        : entries.filter(([, el]) => el === activeMaster);

    // Flip UI state and start playhead animation immediately on click.
    isPlayingRef.current = true;
    setIsPlaying(true);
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(tick);

    for (const [id, element] of entries) {
      const shouldPlay = toPlay.some(([playId]) => playId === id);
      if (!shouldPlay) {
        element.pause();
        continue;
      }
      if (Math.abs(element.currentTime - target) > 0.15) {
        try {
          element.currentTime = Math.min(target, element.duration || target);
        } catch {
          // Some browsers reject seeking before metadata is ready.
        }
      }
      if (context) {
        element.muted = false;
      } else {
        element.muted = mutedRef.current[id] ?? false;
      }
    }

    if (context && context.state === "suspended") {
      void context.resume().catch(() => undefined);
    }

    const results = await Promise.all(
      toPlay.map(([, element]) =>
        element
          .play()
          .then(() => true)
          .catch(() => false),
      ),
    );
    if (playSessionRef.current !== session) {
      for (const [, element] of toPlay) element.pause();
      return;
    }
    if (!results.some(Boolean)) {
      pause();
      return;
    }

    const syncTime = activeMaster.currentTime;
    for (const [, element] of toPlay) {
      if (element === activeMaster) continue;
      if (Math.abs(element.currentTime - syncTime) > 0.08) {
        try {
          element.currentTime = syncTime;
        } catch {
          // Ignore elements that are not seekable yet.
        }
      }
    }
  }, [ensureGraph, pause, pickMaster, tick]);

  const seek = useCallback(
    (time: number) => {
      if (!Number.isFinite(time)) return;
      const maxDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
      const target = Math.max(0, Math.min(maxDuration, time));
      seekTargetRef.current = target;
      seekStartedRef.current = performance.now();
      timeRef.current = target;
      for (const [id, element] of elements.current.entries()) {
        if (mutedRef.current[id] && element.readyState < 1) continue;
        try {
          element.currentTime = Math.min(target, element.duration || target);
        } catch {
          // Ignore seeks before metadata is ready.
        }
      }
      setCurrentTime(target);
    },
    [duration],
  );

  const toggle = useCallback(() => {
    if (isPlaying) pause();
    else void play();
  }, [isPlaying, pause, play]);

  const getCurrentTime = useCallback(() => timeRef.current, []);

  useEffect(() => {
    masterRef.current = pickMaster();
  }, [tracksKey, pickMaster]);

  useEffect(() => {
    if (!isPlaying) return;
    const context = ensureGraph();
    if (context && context.state === "suspended") {
      void context.resume().catch(() => undefined);
    }
    const master = pickMaster();
    masterRef.current = master;
    const cleanups: (() => void)[] = [];

    for (const [id, element] of elements.current.entries()) {
      if (mutedRef.current[id] && element !== master) {
        element.pause();
        continue;
      }
      const syncAndPlay = () => {
        if (!isPlayingRef.current || (mutedRef.current[id] && element !== master)) {
          return;
        }
        try {
          if (master && element !== master) {
            element.currentTime = Math.min(
              master.currentTime,
              element.duration || master.currentTime,
            );
          }
        } catch {
          // The element may not be seekable yet.
        }
        void element.play().catch(() => undefined);
      };

      if (element.readyState < 1) {
        element.addEventListener("loadedmetadata", syncAndPlay, { once: true });
        cleanups.push(() =>
          element.removeEventListener("loadedmetadata", syncAndPlay),
        );
        continue;
      }

      if (element.paused && !element.ended) {
        syncAndPlay();
      }
    }

    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }, [tracksKey, isPlaying, ensureGraph, pickMaster]);

  useEffect(() => {
    mutedRef.current = muted;
    const context = contextRef.current;
    for (const [id, gain] of gainsRef.current) {
      const targetGain = linearTrackGain(
        Boolean(muted[id]),
        trackVolumesDbRef.current?.[id],
      );
      if (context && typeof gain.gain.setTargetAtTime === "function") {
        gain.gain.setTargetAtTime(targetGain, context.currentTime, 0.015);
      } else {
        // oxlint-disable-next-line react/immutability
        gain.gain.value = targetGain;
      }
    }
    if (!contextRef.current) {
      for (const [id, element] of elements.current) {
        // oxlint-disable-next-line react/immutability
        element.muted = muted[id] ?? false;
      }
    }
    const nextMaster = pickMaster();
    masterRef.current = nextMaster;
    if (!isPlayingRef.current) return;

    const target = timeRef.current;
    for (const [id, element] of elements.current.entries()) {
      const shouldPlay = !muted[id] || element === nextMaster;
      if (!shouldPlay) {
        element.pause();
        continue;
      }
      if (element.paused && !element.ended) {
        try {
          if (Math.abs(element.currentTime - target) > 0.15) {
            element.currentTime = Math.min(target, element.duration || target);
          }
        } catch {
          // Ignore seeks before metadata is ready.
        }
        void element.play().catch(() => undefined);
      }
    }
  }, [muted, pickMaster]);

  useEffect(() => {
    trackVolumesDbRef.current = trackVolumesDb;
    const context = contextRef.current;
    for (const [id, gain] of gainsRef.current) {
      const targetGain = linearTrackGain(
        Boolean(mutedRef.current[id]),
        trackVolumesDb?.[id],
      );
      if (context && typeof gain.gain.setTargetAtTime === "function") {
        gain.gain.setTargetAtTime(targetGain, context.currentTime, 0.015);
      } else {
        // oxlint-disable-next-line react/immutability
        gain.gain.value = targetGain;
      }
    }
  }, [trackVolumesDb]);

  useEffect(() => {
    studioParamsByTrackRef.current = studioParamsByTrack;
    for (const [id, chain] of dspChainsRef.current) {
      chain.update(studioParamsByTrack?.[id] ?? BYPASSED_STUDIO_PARAMS);
    }
  }, [studioParamsByTrack]);

  useEffect(() => {
    const trackedElements = elements.current;
    const trackedSources = sourcesRef.current;
    const trackedGains = gainsRef.current;
    const trackedChains = dspChainsRef.current;
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      for (const element of trackedElements.values()) element.pause();
      for (const source of trackedSources.values()) {
        try {
          source.disconnect();
        } catch {
          // Already disconnected.
        }
      }
      trackedSources.clear();
      for (const gain of trackedGains.values()) {
        try {
          gain.disconnect();
        } catch {
          // Already disconnected.
        }
      }
      trackedGains.clear();
      for (const chain of trackedChains.values()) {
        chain.disconnect();
      }
      trackedChains.clear();
      try {
        analyserRef.current?.disconnect();
      } catch {
        // Already disconnected.
      }
      analyserRef.current = null;
      void contextRef.current?.close();
      contextRef.current = null;
    };
  }, []);

  return {
    registerTrack,
    isPlaying,
    currentTime,
    levels,
    play,
    pause,
    seek,
    toggle,
    getCurrentTime,
  };
}
