import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "../auth/AuthProvider";
import McpDocs from "./McpDocs";

function renderMcpDocs(meResponse: Response) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(meResponse));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <MemoryRouter initialEntries={["/mcp"]}>
          <McpDocs />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("McpDocs", () => {
  it("renders setup steps, client switcher, and all 10 MCP tools", async () => {
    renderMcpDocs(
      new Response(JSON.stringify({ detail: "Not authenticated" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );

    expect(
      screen.getByRole("heading", { name: /drive parecut straight from your ai agent/i }),
    ).toBeInTheDocument();

    expect(screen.getByText(/standard mcpservers json/i)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: /command & env/i }));
    expect(screen.getByText(/direct stdio server fields/i)).toBeInTheDocument();

    for (const tool of [
      "parecut_balance",
      "parecut_list_projects",
      "parecut_upload_project",
      "parecut_apply_effect",
      "parecut_job_status",
      "parecut_get_rough_cut",
      "parecut_edit_transcript",
      "parecut_update_speaker_roles",
      "parecut_download_artifact",
      "parecut_delete_artifact",
    ]) {
      expect(screen.getByText(tool)).toBeInTheDocument();
    }
  });
});
