/** Pure decisions for the Claude Code notebook panel. */
import { isTauriAppPlatform } from '@/services/environment';
import type { AISettings } from '@/services/ai/types';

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
