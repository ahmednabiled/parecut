import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { ApiError, apiFetch } from "../api/client";
import type { ApiKeyCreated, ApiKeyRead } from "../api/types";

export default function ApiKeysPanel() {
  const queryClient = useQueryClient();
  const [name, setName] = useState("Local MCP");
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedConfig, setCopiedConfig] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const keysQuery = useQuery<ApiKeyRead[]>({
    queryKey: ["api-keys"],
    queryFn: async () => {
      const data = await apiFetch<ApiKeyRead[]>("/api/profile/api-keys");
      return Array.isArray(data) ? data : [];
    },
    retry: false,
  });

  const createMutation = useMutation({
    mutationFn: (keyName: string) =>
      apiFetch<ApiKeyCreated>("/api/profile/api-keys", {
        method: "POST",
        body: JSON.stringify({ name: keyName.trim() || "Local MCP" }),
      }),
    onSuccess: (created) => {
      setError(null);
      setCreatedKey(created.api_key);
      setCopiedKey(false);
      setName("Local MCP");
      void queryClient.invalidateQueries({ queryKey: ["api-keys"] });
    },
    onError: (err) => {
      setError(
        err instanceof ApiError ? err.message : "Could not create API key.",
      );
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (keyId: string) =>
      apiFetch<void>(`/api/profile/api-keys/${keyId}`, { method: "DELETE" }),
    onSuccess: () => {
      setError(null);
      void queryClient.invalidateQueries({ queryKey: ["api-keys"] });
    },
    onError: (err) => {
      setError(
        err instanceof ApiError ? err.message : "Could not revoke API key.",
      );
    },
  });

  function handleCreate(event: FormEvent) {
    event.preventDefault();
    createMutation.mutate(name);
  }

  async function copyText(text: string, which: "key" | "config") {
    try {
      await navigator.clipboard.writeText(text);
      if (which === "key") {
        setCopiedKey(true);
        window.setTimeout(() => setCopiedKey(false), 2000);
      } else {
        setCopiedConfig(true);
        window.setTimeout(() => setCopiedConfig(false), 2000);
      }
    } catch {
      // Clipboard may be unavailable in non-secure contexts.
    }
  }

  const keys = keysQuery.data ?? [];
  const mcpConfigSnippet = JSON.stringify(
    {
      mcpServers: {
        parecut: {
          command: "npx",
          args: ["-y", "parecut-mcp"],
          env: {
            PARECUT_API_KEY: createdKey ?? "parecut_sk_YOUR_KEY_HERE",
            PARECUT_BASE_URL: "https://parecut.com",
          },
        },
      },
    },
    null,
    2,
  );

  return (
    <section className="mt-10 max-w-2xl rounded-xl border border-outline-variant bg-surface-container p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[18px] font-medium text-on-surface">
            API keys &amp; local MCP
          </h2>
          <p className="mt-1 text-[13px] leading-5 text-on-surface-variant">
            Use a personal API key to let local AI agents (Claude, Cursor,
            Antigravity) upload audio from your disk, apply Parecut effects, and
            download stems or{" "}
            <code className="font-mono text-[12px] text-on-surface">
              ROUGH-CUT.md
            </code>
            .{" "}
            <Link
              to="/mcp"
              className="text-on-surface underline decoration-outline underline-offset-4 transition-colors duration-150 ease-standard hover:decoration-on-surface"
            >
              Read full MCP guide
            </Link>
          </p>
        </div>
      </div>

      <form
        onSubmit={handleCreate}
        className="mt-5 flex flex-wrap items-center gap-3"
      >
        <input
          type="text"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Key label (e.g. Studio Workstation)"
          maxLength={80}
          aria-label="API key name"
          className="h-10 min-w-[200px] flex-1 rounded border border-outline bg-transparent px-3.5 text-sm text-on-surface transition-colors duration-150 ease-standard hover:border-on-surface-variant focus:border-on-surface"
        />
        <button
          type="submit"
          disabled={createMutation.isPending}
          className="h-10 rounded-[20px] bg-primary px-5 text-sm font-semibold text-on-primary transition-colors duration-150 ease-standard hover:bg-[#dcdcdc] active:bg-[#c9c9c9] disabled:opacity-50"
        >
          {createMutation.isPending ? "Creating…" : "Create API key"}
        </button>
      </form>

      {error ? (
        <p className="mt-4 rounded-lg border border-error/25 bg-error-container px-4 py-3 text-sm text-on-error-container">
          {error}
        </p>
      ) : null}

      {createdKey ? (
        <div className="mt-5 rounded-lg border border-outline bg-surface-container-lowest p-4">
          <p className="text-[12px] font-medium text-on-surface">
            Copy this key now — it won&rsquo;t be shown again.
          </p>
          <div className="mt-2 flex items-center gap-2">
            <code className="min-w-0 flex-1 overflow-x-auto rounded bg-surface-container px-3 py-2 font-mono text-[12px] text-on-surface">
              {createdKey}
            </code>
            <button
              type="button"
              onClick={() => void copyText(createdKey, "key")}
              className="h-9 shrink-0 rounded-full border border-outline px-3.5 text-xs font-medium text-on-surface transition-colors duration-150 ease-standard hover:bg-surface-container-high"
            >
              {copiedKey ? "Copied" : "Copy"}
            </button>
          </div>
        </div>
      ) : null}

      {keys.length > 0 ? (
        <ul className="mt-5 divide-y divide-outline-variant border-t border-outline-variant">
          {keys.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-3 py-3 text-[13px]"
            >
              <div className="min-w-0">
                <p className="font-medium text-on-surface">{item.name}</p>
                <p className="font-mono text-[11px] text-on-surface-variant">
                  {item.key_prefix}
                  {item.last_used_at
                    ? ` · last used ${new Date(item.last_used_at).toLocaleDateString()}`
                    : " · never used"}
                </p>
              </div>
              <button
                type="button"
                disabled={revokeMutation.isPending}
                onClick={() => revokeMutation.mutate(item.id)}
                className="h-8 rounded-full border border-outline px-3 text-xs font-medium text-on-surface-variant transition-colors duration-150 ease-standard hover:border-error/40 hover:text-error disabled:opacity-50"
              >
                Revoke
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="mt-6 border-t border-outline-variant pt-5">
        <div className="flex items-center justify-between gap-2">
          <p className="font-mono text-[11px] uppercase tracking-[0.08em] text-on-surface-variant">
            MCP client config
          </p>
          <button
            type="button"
            onClick={() => void copyText(mcpConfigSnippet, "config")}
            className="text-xs text-on-surface-variant underline decoration-outline underline-offset-4 transition-colors duration-150 ease-standard hover:text-on-surface"
          >
            {copiedConfig ? "Copied" : "Copy JSON"}
          </button>
        </div>
        <pre className="mt-2 overflow-x-auto rounded-lg border border-outline-variant bg-surface-container-lowest p-3.5 font-mono text-[11px] leading-5 text-on-surface-variant">
          {mcpConfigSnippet}
        </pre>
      </div>
    </section>
  );
}
