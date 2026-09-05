import { create } from "zustand";
import type { QuotationLine } from "@/types";
interface QuoteState {
  id: string | null;
  lines: QuotationLine[];
  dirty: boolean;
  load: (id: string, lines: QuotationLine[]) => void;
  edit: (id: string, values: Partial<QuotationLine>) => void;
  drop: (id: string) => void;
  reset: () => void;
}
export const useQuoteStore = create<QuoteState>((set) => ({
  id: null,
  lines: [],
  dirty: false,
  load: (id, lines) => set({ id, lines, dirty: false }),
  edit: (id, values) =>
    set((s) => ({
      lines: s.lines.map((l) => (l.id === id ? { ...l, ...values } : l)),
      dirty: true,
    })),
  drop: (id) =>
    set((s) => ({ lines: s.lines.filter((l) => l.id !== id), dirty: true })),
  reset: () => set({ id: null, lines: [], dirty: false }),
}));
