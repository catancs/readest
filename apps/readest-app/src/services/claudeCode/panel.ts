/** Pure decisions for the Claude Code notebook panel. */
import { isTauriAppPlatform } from '@/services/environment';
import type { AISettings } from '@/services/ai/types';
import type { ClaudeAskPending } from '@/store/claudeAskStore';
import type { NotebookTab } from '@/store/notebookStore';

/** True when the notebook AI tab should render the Claude Code panel. */
export const isClaudeCodeChatActive = (
  aiSettings: AISettings | undefined,
  isMobile: boolean,
): boolean =>
  !!aiSettings?.enabled &&
  aiSettings.provider === 'claude-code' &&
  isTauriAppPlatform() &&
  !isMobile;

export interface ThreadKeyState {
  key: string;
  /** Bumped on every switch to no conversation, so each fresh thread gets its own key. */
  newCount: number;
}

export const initialThreadKey = (activeId: string | null): ThreadKeyState => ({
  key: activeId ?? 'new-0',
  newCount: 0,
});

/**
 * Thread key after the active conversation changes to `activeId`. A
 * conversation the panel creates mid-turn (`creating`) keeps the running
 * thread; any other change, including back to none, remounts it.
 */
export function nextThreadKey(
  state: ThreadKeyState,
  activeId: string | null,
  creating: boolean,
): ThreadKeyState {
  if (creating) return state;
  if (activeId) return { ...state, key: activeId };
  const newCount = state.newCount + 1;
  return { key: `new-${newCount}`, newCount };
}

export interface ClaudeAskOpeners {
  setPending: (pending: ClaudeAskPending) => void;
  setSideBarBookKey: (key: string) => void;
  setNotebookActiveTab: (tab: NotebookTab) => void;
  setNotebookVisible: (visible: boolean) => void;
}

/**
 * Hand a selection to the Claude panel and show it. The notebook only renders
 * the sidebar book's assistant, so in parallel view the sidebar has to move to
 * the asking pane first, or the ask would sit unclaimed until a later switch.
 */
export function openClaudeAsk(ask: ClaudeAskPending, openers: ClaudeAskOpeners): void {
  openers.setPending(ask);
  openers.setSideBarBookKey(ask.bookKey);
  openers.setNotebookActiveTab('ai');
  openers.setNotebookVisible(true);
}
