import { createContext, useContext } from "react";
import type { SessionUser } from "../api/types";

export interface AuthState {
  me: SessionUser | null;
  isLoading: boolean;
  clerkEnabled: boolean;
  signOut: () => Promise<void>;
}

export const AuthContext = createContext<AuthState>({
  me: null,
  isLoading: true,
  clerkEnabled: false,
  signOut: async () => {},
});

export function useAuth(): AuthState {
  return useContext(AuthContext);
}
