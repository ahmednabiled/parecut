#!/usr/bin/env node
/**
 * Parecut Local MCP Server (stdio JSON-RPC 2.0, zero external dependencies).
 *
 * Lets local AI agents (Claude Desktop, Cursor, Antigravity, etc.) upload local
 * audio/video files straight from disk to Parecut R2, apply audio/transcription
 * effects, inspect ROUGH-CUT.md, and download processed stems back to disk.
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
      "Apply an AI audio or transcription effect to a Parecut project (reserves credits per rounded-up minute; auto-refunds on failure).",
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
          enum: ["auto", "msa", "egyptian", "gulf", "levantine"],
          description: "For transcribe when 'ar' is selected (default: auto).",
        },
        audio_format: {
          type: "string",
          enum: ["mp3", "wav"],
          description: "Output audio format for audio effects (default: mp3).",
        },
        dereverb: {
          type: "boolean",
          description: "For enhance: remove room echo/reverb before enhancement (default: true).",
        },
        enhance_mix: {
          type: "number",
          description: "For enhance: wet/dry mix between 0.0 and 1.0 (default: 0.8).",
        },
        source_artifact_id: {
          type: "string",
          description: "Optional artifact ID to chain this effect onto instead of the raw source.",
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
      "Get the status, stage progress, and generated artifacts for a Parecut project or effect job. Set wait=true to poll until completion.",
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
      "Fetch the generated ROUGH-CUT.md (word-level timestamps & cut plan) for a project or transcribe effect job directly into context.",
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
    name: "parecut_download_artifact",
    description:
      "Download a generated Parecut artifact (cleaned audio, enhanced audio, music/speaker stems, or ROUGH-CUT.md) to a local file path on disk.",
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
            "Artifact kind to download if artifact_id is omitted (e.g. cleaned_audio, enhanced_audio, stem_music, stem_dialogue, stem_speaker, rough_cut_md).",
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
        stage_states: job.stage_states,
        artifacts: artifacts.map((a) => ({
          id: a.id,
          kind: a.kind,
          label: a.label,
          format: a.format,
          size_bytes: a.size_bytes,
          job_id: a._job_id || job.id,
        })),
      };
    }

    case "parecut_get_rough_cut": {
      requireApiKey();
      const { job, artifacts } = await resolveArtifactsForJob(args.job_id);
      const roughCut =
        artifacts.find((a) => a.kind === "rough_cut_md") ||
        artifacts.find((a) => a.kind === "transcript_before" && a.format === "md");
      if (!roughCut) {
        throw new Error(
          `No ROUGH-CUT.md artifact found for job ${job.id}. Run parecut_apply_effect with effect="transcribe" first.`,
        );
      }
      const downloadUrl = roughCut.download_url.startsWith("http")
        ? roughCut.download_url
        : `${BASE_URL}${roughCut.download_url}`;
      const res = await fetch(downloadUrl, {
        headers: { Authorization: `Bearer ${API_KEY}` },
        redirect: "follow",
      });
      if (!res.ok) {
        throw new Error(`Failed to fetch ROUGH-CUT.md (HTTP ${res.status})`);
      }
      return await res.text();
    }

    case "parecut_download_artifact": {
      requireApiKey();
      const { job, artifacts } = await resolveArtifactsForJob(args.job_id);
      let target = null;
      if (args.artifact_id) {
        target = artifacts.find((a) => a.id === args.artifact_id);
      } else if (args.kind) {
        target = artifacts.find((a) => a.kind === args.kind);
      } else {
        target = artifacts[0];
      }
      if (!target) {
        throw new Error(
          `No matching artifact found for job ${job.id}. Available kinds: ${artifacts.map((a) => `${a.kind} (${a.id})`).join(", ") || "none"}`,
        );
      }

      const downloadUrl = target.download_url.startsWith("http")
        ? target.download_url
        : `${BASE_URL}${target.download_url}`;
      const res = await fetch(downloadUrl, {
        headers: { Authorization: `Bearer ${API_KEY}` },
        redirect: "follow",
      });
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
          serverInfo: { name: "parecut-mcp", version: "0.1.0" },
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
