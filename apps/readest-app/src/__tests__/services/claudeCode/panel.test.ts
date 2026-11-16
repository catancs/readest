import { describe, expect, it, vi } from 'vitest';

const { tauriMock } = vi.hoisted(() => ({ tauriMock: vi.fn(() => true) }));
vi.mock('@/services/environment', () => ({ isTauriAppPlatform: tauriMock }));

import {
  initialThreadKey,
  isClaudeCodeChatActive,
  nextThreadKey,
  openClaudeAsk,
  type ThreadKeyState,
} from '@/services/claudeCode/panel';
import type { AISettings } from '@/services/ai/types';

const run = (start: string | null, steps: [string | null, boolean][]): string[] => {
  let state: ThreadKeyState = initialThreadKey(start);
  const keys = [state.key];
  for (const [id, creating] of steps) {
    state = nextThreadKey(state, id, creating);
    keys.push(state.key);
  }
  return keys;
};

describe('nextThreadKey', () => {
  it('keeps the thread when the panel creates a conversation', () => {
    const keys = run(null, [['c1', true]]);
    expect(keys[1]).toBe(keys[0]);
  });

  it('gives a new key when a created conversation is deleted', () => {
    const keys = run(null, [
      ['c1', true],
      [null, false],
    ]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it('gives a new key on every switch to no conversation', () => {
    const keys = run('c1', [
      [null, false],
      ['c2', true],
      [null, false],
    ]);
    expect(new Set([keys[0], keys[1], keys[3]]).size).toBe(3);
    expect(keys[2]).toBe(keys[1]);
  });

  it('switches to a conversation picked elsewhere', () => {
    expect(run(null, [['c9', false]])[1]).toBe('c9');
    expect(run('c1', [])[0]).toBe('c1');
  });
});

describe('isClaudeCodeChatActive', () => {
  const on = { enabled: true, provider: 'claude-code' } as AISettings;

  it('is true only when enabled, claude-code, Tauri and not mobile', () => {
    tauriMock.mockReturnValue(true);
    expect(isClaudeCodeChatActive(on, false)).toBe(true);
    expect(isClaudeCodeChatActive(on, true)).toBe(false);
    expect(isClaudeCodeChatActive({ ...on, enabled: false }, false)).toBe(false);
    expect(isClaudeCodeChatActive({ ...on, provider: 'ollama' }, false)).toBe(false);
    expect(isClaudeCodeChatActive(undefined, false)).toBe(false);
    tauriMock.mockReturnValue(false);
    expect(isClaudeCodeChatActive(on, false)).toBe(false);
  });
});

describe('openClaudeAsk', () => {
  it('points the sidebar at the asking book before opening the AI tab', () => {
    const calls: string[] = [];
    openClaudeAsk(
      { bookKey: 'pane-2', text: 't', sectionIndex: 4 },
      {
        setPending: (p) => calls.push(`pending:${p?.bookKey}:${p?.text}:${p?.sectionIndex}`),
        setSideBarBookKey: (key) => calls.push(`sidebar:${key}`),
        setNotebookActiveTab: (tab) => calls.push(`tab:${tab}`),
        setNotebookVisible: (visible) => calls.push(`visible:${visible}`),
      },
    );
    expect(calls).toEqual(['pending:pane-2:t:4', 'sidebar:pane-2', 'tab:ai', 'visible:true']);
  });
});
