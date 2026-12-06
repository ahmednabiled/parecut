import { ClerkProvider, useAuth as useClerkAuth } from "@clerk/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, type ReactNode } from "react";
import { apiFetch, setAuthTokenProvider } from "../api/client";
import type { AuthConfig, SessionUser } from "../api/types";
import { AuthContext } from "./useAuth";

const ENV_PUBLISHABLE_KEY =
  import.meta.env.MODE === "test"
    ? ""
    : (import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as string | undefined)?.trim() ||
      "";

const CLERK_APPEARANCE = {
  variables: {
    colorPrimary: "#f5f5f5",
    colorTextOnPrimaryBackground: "#0d0d0d",
    colorBackground: "#141414",
    colorInputBackground: "#0d0d0d",
    colorInputText: "#f5f5f5",
    colorText: "#f5f5f5",
    colorTextSecondary: "#a3a3a3",
    colorNeutral: "#f5f5f5",
    borderRadius: "0.75rem",
    fontFamily: '"Google Sans", system-ui, -apple-system, sans-serif',
  },
  elements: {
    card: "shadow-none border border-outline-variant bg-surface-container",
    rootBox: "w-full",
    cardBox: "w-full shadow-none",
    formButtonPrimary:
      "bg-primary text-on-primary hover:opacity-90 shadow-none rounded-full",
    socialButtonsBlockButton:
      "border border-outline bg-surface-container-low text-on-surface hover:bg-surface-container-high",
  },
};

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

function ClerkAuthBridge({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn, getToken, signOut: clerkSignOut } = useClerkAuth();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!isLoaded) return;
    setAuthTokenProvider(isSignedIn ? () => getToken() : null);
    void queryClient.invalidateQueries({ queryKey: ["me"] });
    return () => {
      setAuthTokenProvider(null);
    };
  }, [isLoaded, isSignedIn, getToken, queryClient]);

  const query = useQuery<SessionUser>({
    queryKey: ["me"],
    queryFn: () => apiFetch<SessionUser>("/api/auth/me"),
    enabled: isLoaded,
    retry: false,
    staleTime: 30_000,
  });

  const signOut = useCallback(async () => {
    try {
      if (isSignedIn) {
        await clerkSignOut();
      }
      await apiFetch<void>("/api/auth/logout", { method: "POST" });
    } catch {
      // Clear local session state even if network request fails.
    } finally {
      setAuthTokenProvider(null);
      queryClient.setQueryData(["me"], null);
      queryClient.removeQueries({
        predicate: (q) => q.queryKey[0] !== "me" && q.queryKey[0] !== "auth-config",
      });
    }
  }, [isSignedIn, clerkSignOut, queryClient]);

  return (
    <AuthContext.Provider
      value={{
        me: query.isError ? null : (query.data ?? null),
        isLoading: !isLoaded || query.isLoading,
        clerkEnabled: true,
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
    queryFn: () => apiFetch<AuthConfig>("/api/auth/config"),
    enabled: !ENV_PUBLISHABLE_KEY,
    retry: false,
    staleTime: 60_000,
  });

  const publishableKey =
    ENV_PUBLISHABLE_KEY ||
    (configQuery.data?.clerk_enabled
      ? (configQuery.data.clerk_publishable_key ?? "")
      : "");

  if (publishableKey) {
    return (
      <ClerkProvider
        publishableKey={publishableKey}
        afterSignOutUrl="/login"
        appearance={CLERK_APPEARANCE}
      >
        <ClerkAuthBridge>{children}</ClerkAuthBridge>
      </ClerkProvider>
    );
  }

  return <FallbackAuthProvider>{children}</FallbackAuthProvider>;
}
