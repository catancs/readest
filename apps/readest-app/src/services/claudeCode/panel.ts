/** Pure decisions for the Claude Code notebook panel. */
import { isTauriAppPlatform } from '@/services/environment';
import type { AIConversation, AISettings } from '@/services/ai/types';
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

/**
 * The active conversation if it belongs to `bookHash`. The chat store keeps
 * one global active id, so after a book switch it can still point at the
 * previous book's conversation.
 */
export const activeConversationFor = (
  conversations: AIConversation[],
  activeId: string | null,
  bookHash: string,
): AIConversation | null => {
  if (!activeId) return null;
  const conv = conversations.find((c) => c.id === activeId);
  return conv && conv.bookHash === bookHash ? conv : null;
};

/**
 * True when the active conversation is known to belong to another book:
 * found with a different book hash, or missing from this book's loaded list.
 */
export function isForeignActiveConversation(
  state: {
    activeConversationId: string | null;
    conversations: AIConversation[];
    currentBookHash: string | null;
  },
  bookHash: string,
): boolean {
  const { activeConversationId: id, conversations, currentBookHash } = state;
  if (!id) return false;
  const conv = conversations.find((c) => c.id === id);
  if (conv) return conv.bookHash !== bookHash;
  return currentBookHash === bookHash;
}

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
  /** Dock the notebook beside the book so the chat never covers the text. */
  pinNotebook: () => void;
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
  openers.pinNotebook();
  openers.setNotebookVisible(true);
}

export interface ClaudeChatView {
  isNotebookVisible: boolean;
  notebookActiveTab: NotebookTab;
  sideBarBookKey: string | null;
}

/** Header button: open the docked AI chat for this book, or close it if it is showing. */
export function toggleClaudeChat(
  bookKey: string,
  view: ClaudeChatView,
  openers: Omit<ClaudeAskOpeners, 'setPending'>,
): void {
  const showing =
    view.isNotebookVisible && view.notebookActiveTab === 'ai' && view.sideBarBookKey === bookKey;
  if (showing) {
    openers.setNotebookVisible(false);
    return;
  }
  openers.setSideBarBookKey(bookKey);
  openers.setNotebookActiveTab('ai');
  openers.pinNotebook();
  openers.setNotebookVisible(true);
}
