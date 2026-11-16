import { describe, expect, it, vi } from 'vitest';

const { tauriMock } = vi.hoisted(() => ({ tauriMock: vi.fn(() => true) }));
vi.mock('@/services/environment', () => ({ isTauriAppPlatform: tauriMock }));

import {
  activeConversationFor,
  initialThreadKey,
  isForeignActiveConversation,
  isClaudeCodeChatActive,
  nextThreadKey,
  openClaudeAsk,
  toggleClaudeChat,
  type ThreadKeyState,
} from '@/services/claudeCode/panel';
import type { AIConversation, AISettings } from '@/services/ai/types';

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
        pinNotebook: () => calls.push('pin'),
      },
    );
    expect(calls).toEqual([
      'pending:pane-2:t:4',
      'sidebar:pane-2',
      'tab:ai',
      'pin',
      'visible:true',
    ]);
  });
});

describe('toggleClaudeChat', () => {
  const record = (calls: string[]) => ({
    setSideBarBookKey: (key: string) => calls.push(`sidebar:${key}`),
    setNotebookActiveTab: (tab: string) => calls.push(`tab:${tab}`),
    setNotebookVisible: (visible: boolean) => calls.push(`visible:${visible}`),
    pinNotebook: () => calls.push('pin'),
  });

  it('opens the AI tab docked beside the book', () => {
    const calls: string[] = [];
    toggleClaudeChat(
      'b1',
      { isNotebookVisible: false, notebookActiveTab: 'notes', sideBarBookKey: 'b1' },
      record(calls),
    );
    expect(calls).toEqual(['sidebar:b1', 'tab:ai', 'pin', 'visible:true']);
  });

  it('closes the chat when it is already open for this book', () => {
    const calls: string[] = [];
    toggleClaudeChat(
      'b1',
      { isNotebookVisible: true, notebookActiveTab: 'ai', sideBarBookKey: 'b1' },
      record(calls),
    );
    expect(calls).toEqual(['visible:false']);
  });

  it('switches to the AI tab when the notebook shows notes', () => {
    const calls: string[] = [];
    toggleClaudeChat(
      'b1',
      { isNotebookVisible: true, notebookActiveTab: 'notes', sideBarBookKey: 'b1' },
      record(calls),
    );
    expect(calls).toEqual(['sidebar:b1', 'tab:ai', 'pin', 'visible:true']);
  });
});

describe('active conversation per book', () => {
  const conv = (id: string, bookHash: string) =>
    ({ id, bookHash, title: id, createdAt: 0, updatedAt: 0 }) as AIConversation;
  const a1 = conv('a1', 'A');
  const b1 = conv('b1', 'B');

  it('returns the active conversation only when it belongs to the book', () => {
    expect(activeConversationFor([a1, b1], 'b1', 'B')).toBe(b1);
    expect(activeConversationFor([a1], 'a1', 'B')).toBeNull();
    expect(activeConversationFor([b1], 'a1', 'B')).toBeNull();
    expect(activeConversationFor([b1], null, 'B')).toBeNull();
  });

  it('flags a previous book conversation as foreign', () => {
    // Book B opened while A's conversation is active and A's list still loaded.
    expect(
      isForeignActiveConversation(
        { activeConversationId: 'a1', conversations: [a1], currentBookHash: 'A' },
        'B',
      ),
    ).toBe(true);
    // B's list loaded and the active id is not in it.
    expect(
      isForeignActiveConversation(
        { activeConversationId: 'a1', conversations: [b1], currentBookHash: 'B' },
        'B',
      ),
    ).toBe(true);
  });

  it('keeps a conversation of this book and waits for an unknown id to load', () => {
    expect(
      isForeignActiveConversation(
        { activeConversationId: 'b1', conversations: [b1], currentBookHash: 'B' },
        'B',
      ),
    ).toBe(false);
    expect(
      isForeignActiveConversation(
        { activeConversationId: 'x', conversations: [], currentBookHash: null },
        'B',
      ),
    ).toBe(false);
    expect(
      isForeignActiveConversation(
        { activeConversationId: null, conversations: [a1], currentBookHash: 'A' },
        'B',
      ),
    ).toBe(false);
  });
});
