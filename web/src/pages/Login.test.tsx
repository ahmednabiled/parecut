import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import Login from "./Login";

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderLogin() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Login />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Login", () => {
  it("shows the server error on bad credentials", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/auth/config") {
          return new Response(
            JSON.stringify({ demo_enabled: false, google_enabled: false }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({ detail: "Invalid email or password" }),
          { status: 401, headers: { "content-type": "application/json" } },
        );
      }),
    );
    renderLogin();
    await userEvent.type(screen.getByLabelText(/email/i), "a@example.com");
    await userEvent.type(screen.getByLabelText(/password/i), "wrong");
    await userEvent.click(screen.getByRole("button", { name: /sign in/i }));
    expect(
      await screen.findByText("Invalid email or password"),
    ).toBeInTheDocument();
  });

  it("validates empty fields before sending a login request", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({ demo_enabled: false, google_enabled: false }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    renderLogin();

    await userEvent.click(screen.getByRole("button", { name: /sign in/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/enter your email/i);
    expect(fetchMock).not.toHaveBeenCalledWith(
      "/api/auth/login",
      expect.anything(),
    );
  });

  it("renders Google OAuth when enabled and hides demo when disabled", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({ demo_enabled: false, google_enabled: true }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );

    renderLogin();
    expect(
      await screen.findByRole("link", { name: /continue with google/i }),
    ).toHaveAttribute("href", "/api/auth/google/start?next=%2F");
    expect(
      screen.queryByRole("button", { name: /use demo account/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /forgot password/i }),
    ).toHaveAttribute("href", "/forgot-password");
  });
});
