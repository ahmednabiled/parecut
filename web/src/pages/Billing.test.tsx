import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import Billing from "./Billing";

afterEach(() => {
  vi.unstubAllGlobals();
});

const PACKS = [
  { id: "pack_2", label: "$2 Top-up", price_usd: 2, credits: 400, bonus_percent: 0 },
  { id: "pack_5", label: "$5 Top-up", price_usd: 5, credits: 1000, bonus_percent: 0 },
  { id: "pack_10", label: "$10 Top-up", price_usd: 10, credits: 2100, bonus_percent: 5 },
];

const PROFILE = {
  user: {
    id: "u1",
    email: "demo@parecut.app",
    full_name: "Demo Editor",
    avatar_url: null,
    has_password: true,
    oauth_provider: null,
    created_at: "2026-01-01T00:00:00Z",
  },
  profile: {
    credit_balance_minutes: 100,
    default_fps: "25",
    default_enhance_mix: 80,
    default_silence_pad_ms: 150,
  },
  jobs: [],
  ledger: [
    {
      id: "l1",
      job_id: null,
      delta_minutes: 100,
      reason: "signup_bonus",
      created_at: "2026-01-01T00:00:00Z",
    },
  ],
};

describe("Billing", () => {
  it("displays balance, packs, and checkout notice", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/profile") {
          return new Response(JSON.stringify(PROFILE), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url === "/api/billing/packs") {
          return new Response(JSON.stringify(PACKS), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url === "/api/billing/checkout" && init?.method === "POST") {
          return new Response(
            JSON.stringify({
              status: "coming_soon",
              pack_id: "pack_10",
              message: "Online checkout is coming soon.",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        throw new Error(`Unexpected request: ${url}`);
      }),
    );

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <Billing />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("2,100 credits")).toBeInTheDocument();
    expect(screen.getByText("+5% bonus")).toBeInTheDocument();
    expect(screen.getByText("Welcome bonus")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Buy $10 pack" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Online checkout is coming soon.",
    );
  });
});
