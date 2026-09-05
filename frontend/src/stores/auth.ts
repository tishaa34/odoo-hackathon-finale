import { create } from "zustand";
import type { User } from "@/types";
interface AuthState {
  token: string | null;
  user: User | null;
  setSession: (token: string, user: User) => void;
  clear: () => void;
}
export const useAuth = create<AuthState>((set) => ({
  token: null,
  user: null,
  setSession: (token, user) => set({ token, user }),
  clear: () => set({ token: null, user: null }),
}));
export const hasPermission = (user: User | null, permission?: string) =>
  !!user &&
  user.role !== "CUSTOMER" &&
  (!permission || user.permissions.includes(permission));
