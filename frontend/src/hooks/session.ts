import { useEffect } from "react";
import { authApi } from "@/services";
import { useAuth } from "@/stores/auth";
/**
 * Revalidates a session restored from storage. Permissions are re-read from the
 * service on every load so a stale copy can never widen access, and a token the
 * service no longer accepts ends the session before any page renders.
 */
export function useRestoreSession() {
  const restored = useAuth((s) => s.restored);
  useEffect(() => {
    if (restored) return;
    const { token, user } = useAuth.getState();
    if (!token || !user) {
      useAuth.getState().setRestored();
      return;
    }
    if (user.role === "CUSTOMER") {
      useAuth.getState().setRestored();
      return;
    }
    let active = true;
    authApi
      .me()
      .then(
        (verified) => active && useAuth.getState().setSession(token, verified),
      )
      .catch(() => active && useAuth.getState().clear());
    return () => {
      active = false;
    };
  }, [restored]);
  return restored;
}
