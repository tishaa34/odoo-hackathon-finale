import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";

/**
 * The currency the workspace is being READ in.
 *
 * This is a display preference, not a commercial fact. Quotations, orders and
 * invoices keep the currency they were agreed in — nothing here rewrites a
 * stored amount. It only decides which currency consolidated figures are
 * presented in, so a team in Mumbai and a team in New York can look at the
 * same pipeline without doing arithmetic in their heads.
 *
 * Persisted to localStorage rather than the session, because a preference like
 * this should survive signing out and back in.
 */
interface CurrencyState {
  display: string;
  setDisplay: (currency: string) => void;
}

export const useCurrency = create<CurrencyState>()(
  persist(
    (set) => ({
      display: "USD",
      setDisplay: (display) => set({ display }),
    }),
    {
      name: "dealflow360.currency",
      storage: createJSONStorage(() => localStorage),
    },
  ),
);
