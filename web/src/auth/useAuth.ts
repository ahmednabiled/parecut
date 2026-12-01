import { createContext, useContext } from "react";
import type { SessionUser } from "../api/types";

export interface AuthState {
  me: SessionUser | null;
  isLoading: boolean;
}

export const AuthContext = createContext<AuthState>({ me: null, isLoading: true });

export function useAuth(): AuthState {
  return useContext(AuthContext);
}
