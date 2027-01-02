import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "../auth/AuthProvider";
import FeatureSeoPage, { type SeoFeatureSlug } from "./FeatureSeoPage";

function renderFeaturePage(slug: SeoFeatureSlug) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ detail: "Not authenticated" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    ),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <MemoryRouter initialEntries={[`/${slug}`]}>
          <FeatureSeoPage slug={slug} />
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("FeatureSeoPage", () => {
  it.each([
    [
      "podcast-audio-enhancer" as const,
      /make any podcast sound like a treated studio/i,
      "https://parecut.com/podcast-audio-enhancer",
    ],
    [
      "noise-reduction" as const,
      /remove background noise without touching your voice tone/i,
      "https://parecut.com/noise-reduction",
    ],
    [
      "audio-enhancement" as const,
      /restore muffled, echoey recordings to 48 khz studio clarity/i,
      "https://parecut.com/audio-enhancement",
    ],
    [
      "arabic-transcription" as const,
      /colloquial arabic & english transcription/i,
      "https://parecut.com/arabic-transcription",
    ],
  ])("renders %s with heading, FAQ, and canonical link", (slug, heading, canonical) => {
    renderFeaturePage(slug);
    expect(screen.getByRole("heading", { name: heading })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: /common questions, direct answers/i }),
    ).toBeInTheDocument();
    const canonicalEl = document.head.querySelector('link[rel="canonical"]');
    expect(canonicalEl).toHaveAttribute("href", canonical);
  });
});
