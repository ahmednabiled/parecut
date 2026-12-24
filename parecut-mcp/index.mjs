#!/usr/bin/env node
/**
 * Parecut Local MCP Server (stdio JSON-RPC 2.0, zero external dependencies).
 *
 * Lets local AI agents (Claude Desktop, Cursor, Antigravity, OpenCode, etc.)
 * upload local audio/video files straight from disk to Parecut R2, run
 * standalone Noise Reduction (DeepFilterNet3), AI Enhancement (Sidon 48 kHz +
 * De-Reverb + condenser voicing), stem separation, bilingual AR/EN
 * transcription, edit transcripts & speaker roles, read ROUGH-CUT.md, and
 * download processed artifacts back to disk.
 *
 * Environment variables:
 *   PARECUT_API_KEY   - Personal API key from https://parecut.com/settings (parecut_sk_...)
 *   PARECUT_BASE_URL  - Optional base URL (defaults to https://parecut.com)
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const VERSION = "0.2.0";
const BASE_URL = (process.env.PARECUT_BASE_URL || "https://parecut.com").replace(/\/+$/, "");
const API_KEY = (process.env.PARECUT_API_KEY || "").trim();

const MIME_BY_EXT = {
  ".wav": "audio/wav",
  ".flac": "audio/flac",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".webm": "video/webm",
};

function requireApiKey() {
  if (!API_KEY) {
    throw new Error(
      "PARECUT_API_KEY is not set. Create a key at https://parecut.com/settings and add it to your MCP server env.",
    );
  }
}

async function apiJson(endpoint, init = {}) {
  requireApiKey();
  const url = endpoint.startsWith("http") ? endpoint : `${BASE_URL}${endpoint}`;
  const headers = {
    Authorization: `Bearer ${API_KEY}`,
    ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
    ...(init.headers || {}),
  };
  const res = await fetch(url, { ...init, headers });
  if (res.status === 204) {
    return null;
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const detail =
      data && typeof data === "object" && "detail" in data
        ? typeof data.detail === "string"
          ? data.detail
          : JSON.stringify(data.detail)
        : text || `HTTP ${res.status}`;
    throw new Error(`Parecut API ${res.status}: ${detail}`);
  }
  return data;
}

async function fetchArtifactResponse(artifact) {
  requireApiKey();
  const preferredPath = artifact.content_url || artifact.download_url;
  const targetUrl = preferredPath.startsWith("http")
    ? preferredPath
    : `${BASE_URL}${preferredPath}`;

  // Handle redirects manually so Authorization is never forwarded to a
  // cross-origin presigned R2 URL (which rejects requests carrying Bearer).
  const res = await fetch(targetUrl, {
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      "Cache-Control": "no-store",
    },
    redirect: "manual",
  });
  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get("location");
    if (!location) {
      throw new Error(`Artifact redirect missing location (HTTP ${res.status})`);
    }
    const redirectUrl = new URL(location, targetUrl).toString();
    const sameOrigin = redirectUrl.startsWith(BASE_URL);
    return fetch(redirectUrl, {
      headers: sameOrigin
        ? { Authorization: `Bearer ${API_KEY}`, "Cache-Control": "no-store" }
        : { "Cache-Control": "no-store" },
      redirect: "follow",
    });
  }
  return res;
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForJob(jobId, timeoutSeconds = 600) {
  const deadline = Date.now() + Math.max(10, timeoutSeconds) * 1000;
  let job = await apiJson(`/api/jobs/${encodeURIComponent(jobId)}`);
  while (
    job &&
    job.status !== "completed" &&
    job.status !== "failed" &&
    Date.now() < deadline
  ) {
    await sleep(3000);
    job = await apiJson(`/api/jobs/${encodeURIComponent(jobId)}`);
  }
  return job;
}

async function resolveArtifactsForJob(jobId) {
  const job = await apiJson(`/api/jobs/${encodeURIComponent(jobId)}`);
  const artifacts = [...(job.artifacts || [])];
  // If this is a parent project, also collect child effect runs' artifacts.
  if (!job.parent_job_id) {
    try {
      const effects = await apiJson(`/api/jobs/${encodeURIComponent(jobId)}/effects`);
      if (Array.isArray(effects)) {
        for (const child of effects) {
          for (const art of child.artifacts || []) {
            artifacts.push({ ...art, _job_id: child.id, _effect: child.effect });
          }
        }
      }
    } catch {
      // Ignore if /effects listing is unavailable.
    }
  }
  return { job, artifacts };
}

function findLatest(items, predicate) {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (predicate(items[i])) return items[i];
  }
  return null;
}

const TOOLS = [
  {
    name: "parecut_balance",
    description:
      "Check the authenticated Parecut account email, display name, and available credit balance.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "parecut_list_projects",
    description:
      "List recent Parecut projects with their IDs, filenames, statuses, durations, and credit-free draft info.",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          description: "Maximum number of projects to return (default 10, max 50).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "parecut_upload_project",
    description:
      "Upload a local audio or video file from disk directly to Parecut R2 storage and create a draft project (costs 0 credits).",
    inputSchema: {
      type: "object",
      properties: {
        file_path: {
          type: "string",
          description: "Absolute local path to the audio or video file on disk.",
        },
        fps: {
          type: "string",
          enum: ["24", "25", "29.97", "30", "50", "60"],
          description: "Timeline frame rate for timecodes (default: 25).",
        },
      },
      required: ["file_path"],
      additionalProperties: false,
    },
  },
  {
    name: "parecut_apply_effect",
    description:
      "Apply an AI audio or transcription effect to a Parecut project (reserves credits per rounded-up minute; auto-refunds on failure). " +
      "'noise_reduction' runs pure 48 kHz DeepFilterNet3 (1 cr/min, preserves good mics untouched). " +
      "'enhance' runs the standalone 4-layer studio chain: noise removal, optional De-Reverb, phase-pure Sidon v0.1 48 kHz multilingual restoration, and warm condenser-mic voicing + two-pass -15.5 LUFS loudnorm (3-4 cr/min). " +
      "'transcribe' runs dual-pass AR/EN transcription with DeepSeek bilingual editing, gap retry, and ROUGH-CUT.md generation (2-3 cr/min).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Parent project ID returned by parecut_upload_project or parecut_list_projects.",
        },
        effect: {
          type: "string",
          enum: [
            "noise_reduction",
            "enhance",
            "separate_music",
            "separate_speakers",
            "transcribe",
          ],
          description: "Effect to run.",
        },
        languages: {
          type: "array",
          items: { type: "string", enum: ["en", "ar"] },
          description: "For transcribe: languages to transcribe, e.g. ['ar', 'en'].",
        },
        arabic_dialect: {
          type: "string",
          enum: ["auto", "msa", "egyptian", "gulf", "levantine", "maghrebi", "iraqi"],
          description: "For transcribe when 'ar' is selected (default: auto).",
        },
        audio_format: {
          type: "string",
          enum: ["mp3", "wav"],
          description: "Output audio format for audio effects (default: mp3).",
        },
        dereverb: {
          type: "boolean",
          description:
            "For enhance: run UVR De-Reverb before Sidon 48 kHz (default: true; set false for dry mics to run ~4x faster).",
        },
        enhance_mix: {
          type: "number",
          description:
            "For enhance: condenser voicing intensity from 0.0 to 1.0 (default: 0.8; 0.0 passes clean denoised/dereverbed audio without Sidon).",
        },
        studio: {
          type: "object",
          description:
            "Optional custom deterministic StudioChain overrides for enhance (set enabled: true to replace default condenser voicing with custom gain_db, highpass_hz, body_db, mud_db, presence_db, deesser, compressor_*, limiter_db, loudness_lufs).",
        },
        source_artifact_id: {
          type: "string",
          description:
            "Optional artifact ID to chain this effect onto instead of the raw source.",
        },
        wait: {
          type: "boolean",
          description: "Wait until the effect finishes before returning (default: true).",
        },
        timeout_seconds: {
          type: "integer",
          description: "Maximum seconds to wait when wait=true (default: 600).",
        },
      },
      required: ["project_id", "effect"],
      additionalProperties: false,
    },
  },
  {
    name: "parecut_job_status",
    description:
      "Get the status, stage progress, warnings, speaker roles, and generated artifacts for a Parecut project or effect job. Set wait=true to poll until completion.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: {
          type: "string",
          description: "Project ID or effect job ID.",
        },
        wait: {
          type: "boolean",
          description: "Poll until completed or failed (default: false).",
        },
        timeout_seconds: {
          type: "integer",
          description: "Maximum seconds to wait when wait=true (default: 600).",
        },
      },
      required: ["job_id"],
      additionalProperties: false,
    },
  },
  {
    name: "parecut_get_rough_cut",
    description:
      "Fetch the latest generated ROUGH-CUT.md (word-level timestamps & cut plan) for a project or transcribe effect job directly into context.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: {
          type: "string",
          description: "Parent project ID or transcribe effect job ID.",
        },
      },
      required: ["job_id"],
      additionalProperties: false,
    },
  },
  {
    name: "parecut_edit_transcript",
    description:
      "Persist corrected transcript/caption lines on a transcribe job and automatically regenerate transcript_before, transcript_after, and ROUGH-CUT.md.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: {
          type: "string",
          description: "Transcribe effect job ID (or project ID with a transcript).",
        },
        edits: {
          type: "array",
          description: "List of time-bounded cue edits to apply.",
          items: {
            type: "object",
            properties: {
              start: { type: "number", description: "Cue start time in seconds." },
              end: { type: "number", description: "Cue end time in seconds." },
              text: { type: "string", description: "Corrected text for this cue." },
            },
            required: ["start", "end", "text"],
            additionalProperties: false,
          },
        },
      },
      required: ["job_id", "edits"],
      additionalProperties: false,
    },
  },
  {
    name: "parecut_update_speaker_roles",
    description:
      "Assign speaker roles (presenter, cohost, or feeder) on a transcribed job and regenerate cut outputs and ROUGH-CUT.md (feeder lines are removed from the cut).",
    inputSchema: {
      type: "object",
      properties: {
        job_id: {
          type: "string",
          description: "Transcribe effect job ID (or project ID with speaker_roles).",
        },
        roles: {
          type: "object",
          description:
            "Mapping of every detected speaker label (e.g. SPEAKER_00) to 'presenter', 'cohost', or 'feeder'.",
          additionalProperties: {
            type: "string",
            enum: ["presenter", "cohost", "feeder"],
          },
        },
      },
      required: ["job_id", "roles"],
      additionalProperties: false,
    },
  },
  {
    name: "parecut_download_artifact",
    description:
      "Download a generated Parecut artifact (latest matching kind if artifact_id is omitted: cleaned_audio, enhanced_audio, stem_music, stem_dialogue, stem_speaker, rough_cut_md, transcript_before, transcript_after) to a local file path or directory.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: {
          type: "string",
          description: "Parent project ID or effect job ID.",
        },
        artifact_id: {
          type: "string",
          description: "Exact artifact ID to download (optional if 'kind' is given).",
        },
        kind: {
          type: "string",
          description:
            "Artifact kind to download if artifact_id is omitted (selects the latest matching run).",
        },
        output_path: {
          type: "string",
          description:
            "Local destination file path or existing directory where the file should be saved.",
        },
      },
      required: ["job_id", "output_path"],
      additionalProperties: false,
    },
  },
  {
    name: "parecut_delete_artifact",
    description:
      "Delete a generated track/artifact from a Parecut project (useful for cleaning up old effect variations).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Parent project ID.",
        },
        artifact_id: {
          type: "string",
          description: "Artifact ID to delete.",
        },
      },
      required: ["project_id", "artifact_id"],
      additionalProperties: false,
    },
  },
];

async function handleToolCall(name, args = {}) {
  switch (name) {
    case "parecut_balance": {
      const data = await apiJson("/api/profile");
      return {
        email: data.user.email,
        full_name: data.user.full_name,
        credit_balance: data.profile.credit_balance_minutes,
        default_fps: data.profile.default_fps,
        default_enhance_mix: data.profile.default_enhance_mix,
      };
    }

    case "parecut_list_projects": {
      const limit = Math.max(1, Math.min(50, Number(args.limit) || 10));
      const jobs = await apiJson("/api/jobs");
      const list = Array.isArray(jobs) ? jobs.slice(0, limit) : [];
      return list.map((j) => ({
        id: j.id,
        source_filename: j.source_filename,
        status: j.status,
        duration_seconds: j.duration_seconds,
        fps: j.fps,
        created_at: j.created_at,
        artifacts: (j.artifacts || []).map((a) => ({
          id: a.id,
          kind: a.kind,
          label: a.label,
          format: a.format,
          size_bytes: a.size_bytes,
        })),
      }));
    }

    case "parecut_upload_project": {
      requireApiKey();
      const filePath = path.resolve(String(args.file_path || ""));
      const stat = await fsp.stat(filePath);
      if (!stat.isFile()) {
        throw new Error(`Not a file: ${filePath}`);
      }
      const filename = path.basename(filePath);
      const ext = path.extname(filename).toLowerCase();
      const contentType = MIME_BY_EXT[ext] || "application/octet-stream";

      const presign = await apiJson("/api/uploads", {
        method: "POST",
        body: JSON.stringify({
          filename,
          size_bytes: stat.size,
          content_type: contentType,
        }),
      });

      const uploadUrl = presign.upload_url.startsWith("http")
        ? presign.upload_url
        : `${BASE_URL}${presign.upload_url}`;
      const isSameOrigin = uploadUrl.startsWith(BASE_URL);
      const putHeaders = {
        "Content-Type": contentType,
        "Content-Length": String(stat.size),
        ...(isSameOrigin ? { Authorization: `Bearer ${API_KEY}` } : {}),
      };

      const stream = Readable.toWeb(fs.createReadStream(filePath));
      const putRes = await fetch(uploadUrl, {
        method: "PUT",
        headers: putHeaders,
        body: stream,
        duplex: "half",
      });
      if (!putRes.ok) {
        const errText = await putRes.text().catch(() => "");
        throw new Error(`Upload PUT failed (${putRes.status}): ${errText}`);
      }

      const job = await apiJson("/api/jobs", {
        method: "POST",
        body: JSON.stringify({
          upload_key: presign.upload_key,
          source_filename: filename,
          fps: args.fps || "25",
          draft: true,
        }),
      });

      return {
        project_id: job.id,
        source_filename: job.source_filename,
        size_bytes: stat.size,
        duration_seconds: job.duration_seconds,
        fps: job.fps,
        status: job.status,
      };
    }

    case "parecut_apply_effect": {
      const payload = { effect: args.effect };
      if (args.languages) payload.languages = args.languages;
      if (args.arabic_dialect) payload.arabic_dialect = args.arabic_dialect;
      if (args.audio_format) payload.audio_format = args.audio_format;
      if (typeof args.dereverb === "boolean") payload.dereverb = args.dereverb;
      if (typeof args.enhance_mix === "number") payload.enhance_mix = args.enhance_mix;
      if (args.studio && typeof args.studio === "object") payload.studio = args.studio;
      if (args.source_artifact_id) payload.source_artifact_id = args.source_artifact_id;

      let run = await apiJson(
        `/api/jobs/${encodeURIComponent(args.project_id)}/effects`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      );

      const shouldWait = args.wait !== false;
      if (shouldWait && run.status !== "completed" && run.status !== "failed") {
        run = await waitForJob(run.id, Number(args.timeout_seconds) || 600);
      }

      return {
        job_id: run.id,
        parent_job_id: run.parent_job_id,
        effect: run.effect,
        status: run.status,
        error_code: run.error_code,
        warnings: run.warnings || [],
        speaker_roles: run.speaker_roles || {},
        artifacts: (run.artifacts || []).map((a) => ({
          id: a.id,
          kind: a.kind,
          label: a.label,
          format: a.format,
          size_bytes: a.size_bytes,
        })),
      };
    }

    case "parecut_job_status": {
      const job = args.wait
        ? await waitForJob(args.job_id, Number(args.timeout_seconds) || 600)
        : await apiJson(`/api/jobs/${encodeURIComponent(args.job_id)}`);
      const { artifacts } = await resolveArtifactsForJob(job.id);
      return {
        id: job.id,
        parent_job_id: job.parent_job_id,
        effect: job.effect,
        status: job.status,
        error_code: job.error_code,
        warnings: job.warnings || [],
        speaker_roles: job.speaker_roles || {},
        stage_states: job.stage_states,
        artifacts: artifacts.map((a) => ({
          id: a.id,
          kind: a.kind,
          label: a.label,
          format: a.format,
          size_bytes: a.size_bytes,
          job_id: a._job_id || job.id,
          effect: a._effect || job.effect,
        })),
      };
    }

    case "parecut_get_rough_cut": {
      requireApiKey();
      const { job, artifacts } = await resolveArtifactsForJob(args.job_id);
      const roughCut =
        findLatest(artifacts, (a) => a.kind === "rough_cut_md") ||
        findLatest(artifacts, (a) => a.kind === "transcript_before" && a.format === "md");
      if (!roughCut) {
        throw new Error(
          `No ROUGH-CUT.md artifact found for job ${job.id}. Run parecut_apply_effect with effect="transcribe" first.`,
        );
      }
      const res = await fetchArtifactResponse(roughCut);
      if (!res.ok) {
        throw new Error(`Failed to fetch ROUGH-CUT.md (HTTP ${res.status})`);
      }
      return await res.text();
    }

    case "parecut_edit_transcript": {
      const updated = await apiJson(
        `/api/jobs/${encodeURIComponent(args.job_id)}/transcript`,
        {
          method: "PATCH",
          body: JSON.stringify({ edits: args.edits }),
        },
      );
      return {
        job_id: updated.id,
        status: updated.status,
        artifacts: (updated.artifacts || []).map((a) => ({
          id: a.id,
          kind: a.kind,
          label: a.label,
          format: a.format,
          size_bytes: a.size_bytes,
        })),
      };
    }

    case "parecut_update_speaker_roles": {
      const updated = await apiJson(
        `/api/jobs/${encodeURIComponent(args.job_id)}/speakers`,
        {
          method: "PATCH",
          body: JSON.stringify({ roles: args.roles }),
        },
      );
      return {
        job_id: updated.id,
        speaker_roles: updated.speaker_roles || {},
        artifacts: (updated.artifacts || []).map((a) => ({
          id: a.id,
          kind: a.kind,
          label: a.label,
          format: a.format,
          size_bytes: a.size_bytes,
        })),
      };
    }

    case "parecut_download_artifact": {
      requireApiKey();
      const { job, artifacts } = await resolveArtifactsForJob(args.job_id);
      let target = null;
      if (args.artifact_id) {
        target = artifacts.find((a) => a.id === args.artifact_id) || null;
      } else if (args.kind) {
        target = findLatest(artifacts, (a) => a.kind === args.kind);
      } else {
        target = artifacts[artifacts.length - 1] || null;
      }
      if (!target) {
        throw new Error(
          `No matching artifact found for job ${job.id}. Available kinds: ${artifacts.map((a) => `${a.kind} (${a.id})`).join(", ") || "none"}`,
        );
      }

      const res = await fetchArtifactResponse(target);
      if (!res.ok || !res.body) {
        throw new Error(`Download failed (HTTP ${res.status})`);
      }

      let destPath = path.resolve(String(args.output_path));
      try {
        const destStat = await fsp.stat(destPath);
        if (destStat.isDirectory()) {
          const safeName = `${target.kind}.${target.format || "bin"}`;
          destPath = path.join(destPath, safeName);
        }
      } catch {
        // File does not exist yet — create parent directory if needed.
        await fsp.mkdir(path.dirname(destPath), { recursive: true });
      }

      await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(destPath));
      const savedStat = await fsp.stat(destPath);
      return {
        saved_path: destPath,
        artifact_id: target.id,
        kind: target.kind,
        label: target.label,
        format: target.format,
        size_bytes: savedStat.size,
      };
    }

    case "parecut_delete_artifact": {
      await apiJson(
        `/api/jobs/${encodeURIComponent(args.project_id)}/artifacts/${encodeURIComponent(args.artifact_id)}`,
        { method: "DELETE" },
      );
      return {
        deleted: true,
        project_id: args.project_id,
        artifact_id: args.artifact_id,
      };
    }

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function writeMessage(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleRequest(msg) {
  const { id, method, params } = msg;

  // Notifications have no id and expect no response.
  if (id === undefined || id === null) {
    return;
  }

  try {
    if (method === "initialize") {
      writeMessage({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params?.protocolVersion || "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "parecut-mcp", version: VERSION },
        },
      });
      return;
    }

    if (method === "ping") {
      writeMessage({ jsonrpc: "2.0", id, result: {} });
      return;
    }

    if (method === "tools/list") {
      writeMessage({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
      return;
    }

    if (method === "tools/call") {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      try {
        const result = await handleToolCall(toolName, toolArgs);
        const text =
          typeof result === "string" ? result : JSON.stringify(result, null, 2);
        writeMessage({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text }],
            isError: false,
          },
        });
      } catch (err) {
        writeMessage({
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: err instanceof Error ? err.message : String(err),
              },
            ],
            isError: true,
          },
        });
      }
      return;
    }

    writeMessage({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  } catch (err) {
    writeMessage({
      jsonrpc: "2.0",
      id,
      error: {
        code: -32603,
        message: err instanceof Error ? err.message : String(err),
      },
    });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const parsed = JSON.parse(trimmed);
    void handleRequest(parsed);
  } catch (err) {
    process.stderr.write(`Invalid JSON-RPC input: ${String(err)}\n`);
  }
});
