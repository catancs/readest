import { create } from 'zustand';

export interface ClaudeAskPending {
  bookKey: string;
  text: string;
  sectionIndex: number;
}

interface ClaudeAskState {
  /** Selection handed from the reader to the Claude panel, waiting to be picked up. */
  pending: ClaudeAskPending | null;
  setPending: (pending: ClaudeAskPending | null) => void;
  /** Return and clear the pending selection if it belongs to `bookKey`; otherwise keep it. */
  take: (bookKey: string) => { text: string; sectionIndex: number } | null;
}

export const useClaudeAskStore = create<ClaudeAskState>((set, get) => ({
  pending: null,
  setPending: (pending) => set({ pending }),
  take: (bookKey) => {
    const { pending } = get();
    if (!pending || pending.bookKey !== bookKey) return null;
    set({ pending: null });
    return { text: pending.text, sectionIndex: pending.sectionIndex };
  },
}));
