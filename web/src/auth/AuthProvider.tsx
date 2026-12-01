import { useQuery } from "@tanstack/react-query";
import { type ReactNode } from "react";
import { apiFetch } from "../api/client";
import type { SessionUser } from "../api/types";
import { AuthContext } from "./useAuth";

export function AuthProvider({ children }: { children: ReactNode }) {
  const query = useQuery<SessionUser>({
    queryKey: ["me"],
    queryFn: () => apiFetch<SessionUser>("/api/auth/me"),
    retry: false,
    staleTime: 30_000,
  });

  return (
    <AuthContext.Provider
      value={{
        me: query.isError ? null : (query.data ?? null),
        isLoading: query.isLoading,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
