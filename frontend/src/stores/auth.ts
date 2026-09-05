import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import type { User } from "@/types";
interface AuthState {
  token: string | null;
  user: User | null;
  restored: boolean;
  setSession: (token: string, user: User) => void;
  setRestored: () => void;
  clear: () => void;
}
export const useAuth = create<AuthState>()(
  persist(
    (set) => ({
      token: null,
      user: null,
      restored: false,
      setSession: (token, user) => set({ token, user, restored: true }),
      setRestored: () => set({ restored: true }),
      clear: () => set({ token: null, user: null, restored: true }),
    }),
    {
      name: "dealflow360.session",
      storage: createJSONStorage(() => sessionStorage),
      partialize: (state) => ({ token: state.token, user: state.user }),
      onRehydrateStorage: () => (state) => {
        if (!state?.token) state?.setRestored();
      },
    },
  ),
);
export const hasPermission = (user: User | null, permission?: string) =>
  !!user &&
  user.role !== "CUSTOMER" &&
  (!permission || user.permissions.includes(permission));
