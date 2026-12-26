import { useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../auth/useAuth";
import Icon from "../components/Icon";

type ClientId = "claude" | "cursor" | "antigravity" | "opencode";

interface ClientGuide {
  id: ClientId;
  label: string;
  configPath: string;
  note: string;
}

const MCP_CLIENTS: ClientGuide[] = [
  {
    id: "claude",
    label: "Claude Desktop",
    configPath: "~/Library/Application Support/Claude/claude_desktop_config.json (macOS) · %APPDATA%\\Claude\\claude_desktop_config.json (Windows)",
    note: "Paste into your Claude Desktop config file, then restart Claude Desktop.",
  },
  {
    id: "cursor",
    label: "Cursor",
    configPath: ".cursor/mcp.json (project) · ~/.cursor/mcp.json (global)",
    note: "Add to Cursor Settings → Tools & MCP or save directly into mcp.json.",
  },
  {
    id: "antigravity",
    label: "Antigravity",
    configPath: "~/.gemini/antigravity/mcp_config.json",
    note: "Paste into your Antigravity MCP config or ask the agent to register it for you.",
  },
  {
    id: "opencode",
    label: "Windsurf / OpenCode",
    configPath: "MCP servers JSON config in your client settings",
    note: "Works with any stdio-compatible MCP client running Node.js 18+.",
  },
];

const MCP_CONFIG_SNIPPET = JSON.stringify(
  {
    mcpServers: {
      parecut: {
        command: "npx",
        args: ["-y", "parecut-mcp"],
        env: {
          PARECUT_API_KEY: "parecut_sk_YOUR_KEY_HERE",
          PARECUT_BASE_URL: "https://parecut.com",
        },
      },
    },
  },
  null,
  2,
);

const MCP_TOOLS: Array<{
  name: string;
  cost: string;
  summary: string;
}> = [
  {
    name: "parecut_balance",
    cost: "0 cr",
    summary: "Check account info, timeline defaults, and available credit balance.",
  },
  {
    name: "parecut_list_projects",
    cost: "0 cr",
    summary: "List recent projects, statuses, durations, and generated artifacts.",
  },
  {
    name: "parecut_upload_project",
    cost: "0 cr",
    summary:
      "Upload a local audio or video file straight from disk to R2 and open a zero-cost draft project.",
  },
  {
    name: "parecut_apply_effect",
    cost: "1–4 cr/min",
    summary:
      "Run noise_reduction (DeepFilterNet3), enhance (Sidon 48 kHz + De-Reverb + condenser voicing), separate_music, separate_speakers, or transcribe (EN + 6 Arabic dialects + DeepSeek editing).",
  },
  {
    name: "parecut_job_status",
    cost: "0 cr",
    summary:
      "Poll stage progress, uncovered-speech warnings, speaker roles, and ready artifacts for any project or effect run.",
  },
  {
    name: "parecut_get_rough_cut",
    cost: "0 cr",
    summary:
      "Pull the latest ROUGH-CUT.md directly into your agent's context with SMPTE timecodes and speaker attribution.",
  },
  {
    name: "parecut_edit_transcript",
    cost: "0 cr",
    summary:
      "Persist word or line corrections on a transcript and automatically regenerate ROUGH-CUT.md and cut outputs.",
  },
  {
    name: "parecut_update_speaker_roles",
    cost: "0 cr",
    summary:
      "Assign presenter, cohost, or off-camera feeder roles and rebuild the cut plan without re-running ASR.",
  },
  {
    name: "parecut_download_artifact",
    cost: "0 cr",
    summary:
      "Download any processed stem, enhanced master, SRT, or ROUGH-CUT.md back to a local file or folder (defaults to the latest matching run).",
  },
  {
    name: "parecut_delete_artifact",
    cost: "0 cr",
    summary:
      "Delete a generated stem or artifact from a project to keep your workspace clean.",
  },
];

const EXAMPLE_PROMPTS: Array<{
  id: string;
  tag: string;
  title: string;
  prompt: string;
}> = [
  {
    id: "enhance",
    tag: "Restoration",
    title: "Enhance a noisy interview & save lossless WAV",
    prompt:
      "Upload ./interview_raw.m4a to Parecut, run AI enhancement with De-Reverb in lossless WAV format, wait until it completes, and download the enhanced file into ./clean/.",
  },
  {
    id: "transcribe",
    tag: "Bilingual ASR",
    title: "Egyptian Arabic + English transcription & rough cut",
    prompt:
      "Upload ./episode_12.mp4 to Parecut, transcribe it with English and Egyptian Arabic, fetch ROUGH-CUT.md, and summarize which takes should be cut.",
  },
  {
    id: "fix-roles",
    tag: "Post-edit",
    title: "Remove off-camera interviewer & fix a term",
    prompt:
      "In my latest Parecut project, mark SPEAKER_01 as feeder, fix any misheard 'Parecut' mentions in the transcript, and download the updated ROUGH-CUT.md.",
  },
];

export default function McpDocs() {
  const { me } = useAuth();
  const [activeClient, setActiveClient] = useState<ClientId>("claude");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const selectedClient =
    MCP_CLIENTS.find((c) => c.id === activeClient) ?? MCP_CLIENTS[0];

  async function copyText(id: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === id ? null : cur));
      }, 2000);
    } catch {
      // Clipboard may be unavailable in non-secure contexts.
    }
  }

  return (
    <div className="min-h-screen overflow-x-clip bg-surface text-on-surface antialiased">
      <header className="sticky top-0 z-30 border-b border-outline-variant/60 bg-surface/85 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-6 md:grid md:grid-cols-[1fr_auto_1fr]">
          <Link to="/" className="shrink-0 justify-self-start">
            <img
              src="/brand/login-logo.png"
              alt="Parecut"
              width={572}
              height={600}
              decoding="async"
              className="h-9 w-auto"
            />
          </Link>

          <nav
            aria-label="MCP documentation navigation"
            className="hidden items-center justify-center gap-1 text-[14px] text-on-surface-variant md:flex"
          >
            <Link
              to="/landing"
              className="rounded-full px-4 py-2 transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface"
            >
              Overview
            </Link>
            <Link
              to="/mcp"
              aria-current="page"
              className="rounded-full bg-surface-container-high px-4 py-2 font-medium text-on-surface"
            >
              MCP
            </Link>
            <a
              href="#setup"
              className="rounded-full px-4 py-2 transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface"
            >
              Setup
            </a>
            <a
              href="#tools"
              className="rounded-full px-4 py-2 transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface"
            >
              Tools
            </a>
            <a
              href="#prompts"
              className="rounded-full px-4 py-2 transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface"
            >
              Examples
            </a>
          </nav>

          <div className="flex items-center justify-end gap-2">
            {me ? (
              <Link
                to="/settings"
                className="inline-flex h-10 items-center gap-2 rounded-full bg-primary px-5 text-[14px] font-medium text-on-primary transition-colors duration-150 ease-standard hover:bg-[#dcdcdc] active:bg-[#c9c9c9]"
              >
                API keys
                <Icon name="arrow_forward" size={16} />
              </Link>
            ) : (
              <>
                <Link
                  to="/login?next=/settings"
                  className="inline-flex h-10 items-center rounded-full px-4 text-[14px] font-medium text-on-surface-variant transition-colors duration-150 ease-standard hover:bg-surface-container-high hover:text-on-surface"
                >
                  Sign in
                </Link>
                <Link
                  to="/register"
                  className="inline-flex h-10 items-center rounded-full bg-primary px-5 text-[14px] font-medium text-on-primary transition-colors duration-150 ease-standard hover:bg-[#dcdcdc] active:bg-[#c9c9c9]"
                >
                  Get started
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main>
        {/* Centered Hero */}
        <section className="border-b border-outline-variant/60 px-6 py-16 sm:py-24">
          <div className="mx-auto max-w-3xl text-center">
            <span className="inline-flex items-center gap-2 rounded-full border border-outline-variant bg-surface-container px-3.5 py-1 font-mono text-[11px] text-on-surface-variant">
              <span className="size-1.5 rounded-full bg-primary" aria-hidden="true" />
              parecut-mcp · Local Model Context Protocol server
            </span>
            <h1 className="mt-6 text-[40px] font-semibold leading-[1.06] tracking-[-0.03em] sm:text-[56px]">
              Drive Parecut straight from your AI agent.
            </h1>
            <p className="mx-auto mt-5 max-w-[58ch] text-[16px] leading-[1.65] text-on-surface-variant sm:text-[18px]">
              Connect Claude Desktop, Cursor, Antigravity, Windsurf, or OpenCode
              directly to your Parecut account. Upload files from disk, run Sidon
              48 kHz restoration or bilingual Arabic/English transcription, edit
              captions, and download stems back to your local folder.
            </p>

            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <Link
                to={me ? "/settings" : "/login?next=/settings"}
                className="inline-flex h-11 items-center gap-2 rounded-full bg-primary px-6 text-[14px] font-medium text-on-primary transition-colors duration-150 ease-standard hover:bg-[#dcdcdc] active:bg-[#c9c9c9]"
              >
                Create API key in Settings
                <Icon name="arrow_forward" size={16} />
              </Link>
              <button
                type="button"
                onClick={() => void copyText("npx", "npx -y parecut-mcp")}
                className="inline-flex h-11 items-center gap-2 rounded-full border border-outline px-5 font-mono text-[13px] text-on-surface transition-colors duration-150 ease-standard hover:bg-surface-container-high"
              >
                <Icon
                  name={copiedId === "npx" ? "check" : "content_copy"}
                  size={15}
                />
                {copiedId === "npx" ? "Copied command" : "npx -y parecut-mcp"}
              </button>
            </div>
          </div>
        </section>

        {/* 3-Step Setup */}
        <section
          id="setup"
          className="scroll-mt-20 border-b border-outline-variant/60 px-6 py-16 sm:py-24"
        >
          <div className="mx-auto max-w-5xl">
            <div className="mx-auto max-w-2xl text-center">
              <p className="font-mono text-[12px] text-on-surface-variant">
                Quickstart · Under 2 minutes
              </p>
              <h2 className="mt-3 text-[30px] font-semibold leading-[1.12] tracking-[-0.02em] sm:text-[38px]">
                Three steps to connect any MCP client.
              </h2>
            </div>

            <div className="mt-12 grid gap-5 md:grid-cols-3">
              <div className="rounded-2xl border border-outline-variant bg-surface-container p-6">
                <p className="font-mono text-[12px] text-on-surface-variant">
                  01 · API key
                </p>
                <h3 className="mt-3 text-[16px] font-medium text-on-surface">
                  Generate a personal key
                </h3>
                <p className="mt-2 text-[14px] leading-6 text-on-surface-variant">
                  Open{" "}
                  <Link
                    to={me ? "/settings" : "/login?next=/settings"}
                    className="text-on-surface underline decoration-outline underline-offset-4 hover:decoration-on-surface"
                  >
                    Settings → API keys
                  </Link>{" "}
                  and create a{" "}
                  <code className="font-mono text-[12px] text-on-surface">
                    parecut_sk_...
                  </code>{" "}
                  key. Keys are SHA-256 hashed and revocable anytime.
                </p>
              </div>

              <div className="rounded-2xl border border-outline-variant bg-surface-container p-6">
                <p className="font-mono text-[12px] text-on-surface-variant">
                  02 · Configure client
                </p>
                <h3 className="mt-3 text-[16px] font-medium text-on-surface">
                  Paste the JSON config
                </h3>
                <p className="mt-2 text-[14px] leading-6 text-on-surface-variant">
                  Add the snippet below to your client&rsquo;s MCP JSON config.{" "}
                  <code className="font-mono text-[12px] text-on-surface">
                    npx -y parecut-mcp
                  </code>{" "}
                  downloads and runs the zero-dependency package automatically
                  (Node.js 18+).
                </p>
              </div>

              <div className="rounded-2xl border border-outline-variant bg-surface-container p-6">
                <p className="font-mono text-[12px] text-on-surface-variant">
                  03 · Run in plain English
                </p>
                <h3 className="mt-3 text-[16px] font-medium text-on-surface">
                  Ask your agent to process files
                </h3>
                <p className="mt-2 text-[14px] leading-6 text-on-surface-variant">
                  Point your agent to any audio or video file on your machine. It
                  uploads directly to R2, runs effects on your credit balance, and
                  writes finished stems back to disk.
                </p>
              </div>
            </div>

            {/* Client Config Card */}
            <div className="mt-8 overflow-hidden rounded-2xl border border-outline-variant bg-surface-container">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-outline-variant bg-surface-container-low px-5 py-3.5">
                <div
                  role="tablist"
                  aria-label="MCP client configuration"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {MCP_CLIENTS.map((client) => {
                    const active = client.id === activeClient;
                    return (
                      <button
                        key={client.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setActiveClient(client.id)}
                        className={`h-8 rounded-full px-3.5 text-[12px] font-medium transition-colors duration-150 ease-standard ${
                          active
                            ? "bg-primary text-on-primary"
                            : "border border-outline-variant text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface"
                        }`}
                      >
                        {client.label}
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={() => void copyText("config", MCP_CONFIG_SNIPPET)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-full border border-outline px-3.5 text-[12px] font-medium text-on-surface transition-colors duration-150 ease-standard hover:bg-surface-container-high"
                >
                  <Icon
                    name={copiedId === "config" ? "check" : "content_copy"}
                    size={14}
                  />
                  {copiedId === "config" ? "Copied JSON" : "Copy JSON"}
                </button>
              </div>

              <div className="p-5 sm:p-6">
                <p className="font-mono text-[11px] text-on-surface-variant">
                  {selectedClient.configPath}
                </p>
                <p className="mt-1 text-[13px] text-on-surface-variant">
                  {selectedClient.note}
                </p>
                <pre className="mt-4 overflow-x-auto rounded-xl border border-outline-variant bg-surface-container-lowest p-4 font-mono text-[12px] leading-6 text-on-surface">
                  {MCP_CONFIG_SNIPPET}
                </pre>
              </div>
            </div>
          </div>
        </section>

        {/* 10 Tools Reference */}
        <section
          id="tools"
          className="scroll-mt-20 border-b border-outline-variant/60 px-6 py-16 sm:py-24"
        >
          <div className="mx-auto max-w-5xl">
            <div className="mx-auto max-w-2xl text-center">
              <p className="font-mono text-[12px] text-on-surface-variant">
                Tool reference · 10 tools
              </p>
              <h2 className="mt-3 text-[30px] font-semibold leading-[1.12] tracking-[-0.02em] sm:text-[38px]">
                Everything your agent can call.
              </h2>
              <p className="mt-3 text-[15px] leading-6 text-on-surface-variant">
                Uses the exact same credit balance, non-destructive project model,
                and automatic failure refunds as the web studio.
              </p>
            </div>

            <div className="mt-10 overflow-hidden rounded-2xl border border-outline-variant bg-surface-container">
              <div className="divide-y divide-outline-variant">
                {MCP_TOOLS.map((tool) => (
                  <div
                    key={tool.name}
                    className="grid gap-2 px-5 py-4 sm:grid-cols-[16rem_1fr_auto] sm:items-baseline sm:gap-4"
                  >
                    <code className="font-mono text-[13px] font-medium text-on-surface">
                      {tool.name}
                    </code>
                    <p className="text-[14px] leading-5 text-on-surface-variant">
                      {tool.summary}
                    </p>
                    <span className="justify-self-start rounded-lg border border-outline-variant bg-surface-container-low px-2.5 py-0.5 font-mono text-[11px] text-on-surface-variant sm:justify-self-end">
                      {tool.cost}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Copyable Example Prompts */}
        <section
          id="prompts"
          className="scroll-mt-20 border-b border-outline-variant/60 px-6 py-16 sm:py-24"
        >
          <div className="mx-auto max-w-5xl">
            <div className="mx-auto max-w-2xl text-center">
              <p className="font-mono text-[12px] text-on-surface-variant">
                Example prompts
              </p>
              <h2 className="mt-3 text-[30px] font-semibold leading-[1.12] tracking-[-0.02em] sm:text-[38px]">
                Copy, paste, and let your agent edit.
              </h2>
            </div>

            <div className="mt-10 grid gap-5 md:grid-cols-3">
              {EXAMPLE_PROMPTS.map((item) => (
                <article
                  key={item.id}
                  className="flex flex-col justify-between rounded-2xl border border-outline-variant bg-surface-container p-6"
                >
                  <div>
                    <p className="font-mono text-[11px] text-on-surface-variant">
                      {item.tag}
                    </p>
                    <h3 className="mt-2 text-[16px] font-medium text-on-surface">
                      {item.title}
                    </h3>
                    <p className="mt-3 rounded-xl border border-outline-variant bg-surface-container-lowest p-3.5 text-[13px] leading-5 text-on-surface-variant">
                      &ldquo;{item.prompt}&rdquo;
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyText(item.id, item.prompt)}
                    className="mt-4 inline-flex h-8 w-fit items-center gap-1.5 rounded-full border border-outline px-3.5 text-[12px] font-medium text-on-surface transition-colors duration-150 ease-standard hover:bg-surface-container-high"
                  >
                    <Icon
                      name={copiedId === item.id ? "check" : "content_copy"}
                      size={14}
                    />
                    {copiedId === item.id ? "Copied prompt" : "Copy prompt"}
                  </button>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* Bottom CTA */}
        <section className="px-6 py-16 sm:py-24">
          <div className="mx-auto max-w-4xl rounded-3xl border border-outline-variant bg-surface-container px-8 py-14 text-center sm:px-14">
            <h2 className="text-[30px] font-semibold leading-[1.1] tracking-[-0.02em] sm:text-[40px]">
              Ready to automate your audio prep?
            </h2>
            <p className="mx-auto mt-3 max-w-[48ch] text-[15px] leading-6 text-on-surface-variant">
              Every account starts with 100 free credits and full MCP access.
              Generate an API key in Settings and connect in under two minutes.
            </p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <Link
                to={me ? "/settings" : "/register"}
                className="inline-flex h-11 items-center gap-2 rounded-full bg-primary px-6 text-[14px] font-medium text-on-primary transition-colors duration-150 ease-standard hover:bg-[#dcdcdc] active:bg-[#c9c9c9]"
              >
                {me ? "Open API key settings" : "Start free (100 credits)"}
                <Icon name="arrow_forward" size={16} />
              </Link>
              <Link
                to="/landing"
                className="inline-flex h-11 items-center rounded-full border border-outline px-5 text-[14px] font-medium text-on-surface transition-colors duration-150 ease-standard hover:bg-surface-container-high"
              >
                Back to overview
              </Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-outline-variant/60 bg-surface">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-6 py-8 text-[13px] text-on-surface-variant">
          <div className="flex flex-wrap items-center gap-4">
            <Link
              to="/landing"
              className="font-mono text-[12px] tracking-[0.22em] text-on-surface"
            >
              PARECUT
            </Link>
            <span>Local MCP server · parecut-mcp</span>
          </div>
          <div className="flex flex-wrap items-center gap-5">
            <Link
              to="/terms"
              className="transition-colors duration-150 ease-standard hover:text-on-surface"
            >
              Terms
            </Link>
            <Link
              to="/privacy"
              className="transition-colors duration-150 ease-standard hover:text-on-surface"
            >
              Privacy
            </Link>
            <Link
              to="/refund"
              className="transition-colors duration-150 ease-standard hover:text-on-surface"
            >
              Refund Policy
            </Link>
            <span aria-hidden="true" className="text-outline">
              ·
            </span>
            <Link
              to={me ? "/" : "/login"}
              className="transition-colors duration-150 ease-standard hover:text-on-surface"
            >
              {me ? "Dashboard" : "Sign in"}
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
