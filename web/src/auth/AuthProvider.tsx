import { useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useCallback, useEffect, type ReactNode } from "react";
import { apiFetch, setAuthTokenProvider } from "../api/client";
import type { AuthConfig, SessionUser } from "../api/types";
import { AuthContext } from "./useAuth";

const ClerkAuthWrapper = lazy(() => import("./ClerkAuthWrapper"));

const AUTH_CONFIG_CACHE_KEY = "parecut-auth-config-v1";

const ENV_PUBLISHABLE_KEY =
  import.meta.env.MODE === "test"
    ? ""
    : (import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as string | undefined)?.trim() ||
      "";

function readCachedAuthConfig(): AuthConfig | undefined {
  if (import.meta.env.MODE === "test") return undefined;
  try {
    const raw = window.sessionStorage.getItem(AUTH_CONFIG_CACHE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as AuthConfig;
    if (parsed && typeof parsed.clerk_enabled === "boolean") {
      return parsed;
    }
  } catch {
    // Ignore storage errors.
  }
  return undefined;
}

function AuthBootstrapFallback() {
  return (
    <div className="grid min-h-screen place-items-center bg-surface">
      <span className="spinner" role="status" aria-label="Loading" />
    </div>
  );
}

function FallbackAuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();

  useEffect(() => {
    setAuthTokenProvider(null);
  }, []);

  const query = useQuery<SessionUser>({
    queryKey: ["me"],
    queryFn: () => apiFetch<SessionUser>("/api/auth/me"),
    retry: false,
    staleTime: 30_000,
  });

  const signOut = useCallback(async () => {
    try {
      await apiFetch<void>("/api/auth/logout", { method: "POST" });
    } catch {
      // Clear local session state even if network request fails.
    } finally {
      queryClient.setQueryData(["me"], null);
      queryClient.removeQueries({
        predicate: (q) => q.queryKey[0] !== "me" && q.queryKey[0] !== "auth-config",
      });
    }
  }, [queryClient]);

  return (
    <AuthContext.Provider
      value={{
        me: query.isError ? null : (query.data ?? null),
        isLoading: query.isLoading,
        clerkEnabled: false,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const configQuery = useQuery<AuthConfig>({
    queryKey: ["auth-config"],
    queryFn: async () => {
      const data = await apiFetch<AuthConfig>("/api/auth/config");
      if (import.meta.env.MODE !== "test") {
        try {
          window.sessionStorage.setItem(
            AUTH_CONFIG_CACHE_KEY,
            JSON.stringify(data),
          );
        } catch {
          // Ignore storage errors.
        }
      }
      return data;
    },
    initialData: readCachedAuthConfig,
    enabled: !ENV_PUBLISHABLE_KEY,
    retry: false,
    staleTime: 300_000,
  });

  const publishableKey =
    ENV_PUBLISHABLE_KEY ||
    (configQuery.data?.clerk_enabled
      ? (configQuery.data.clerk_publishable_key ?? "")
      : "");

  if (publishableKey) {
    return (
      <Suspense fallback={<AuthBootstrapFallback />}>
        <ClerkAuthWrapper publishableKey={publishableKey}>
          {children}
        </ClerkAuthWrapper>
      </Suspense>
    );
  }

  return <FallbackAuthProvider>{children}</FallbackAuthProvider>;
}
