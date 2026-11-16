import { beforeEach, describe, expect, it, vi } from 'vitest';

const { runClaudeMock, writeNotesMock } = vi.hoisted(() => ({
  runClaudeMock: vi.fn(),
  writeNotesMock: vi.fn(),
}));

vi.mock('@/services/claudeCode/bridge', () => ({
  runClaude: runClaudeMock,
  writeNotes: writeNotesMock,
}));

import { generateNotes } from '@/services/claudeCode/notes';
import type { ClaudeRunRequest } from '@/services/claudeCode/bridge';
import type { ClaudeStreamEvent } from '@/services/claudeCode/types';
import type { AIMessage, AISettings } from '@/services/ai/types';

type OnEvent = (e: ClaudeStreamEvent) => void;

const emitting =
  (events: ClaudeStreamEvent[]) =>
  async (_req: ClaudeRunRequest, onEvent: OnEvent): Promise<void> => {
    for (const e of events) onEvent(e);
  };

const message = (role: 'user' | 'assistant', content: string): AIMessage => ({
  id: `${role}-${content}`,
  conversationId: 'conv1',
  role,
  content,
  createdAt: 0,
});

const args = (overrides: Partial<Parameters<typeof generateNotes>[0]> = {}) => ({
  bookHash: 'hash1',
  title: 'My Book',
  author: 'Ann Author',
  sentPages: [4, 5, 6],
  messages: [message('user', 'What is a whale?'), message('assistant', 'A large marine mammal.')],
  settings: { claudeCliPath: '', claudeNotesFolder: '' } as AISettings,
  today: '2026-11-16',
  ...overrides,
});

describe('generateNotes', () => {
  beforeEach(() => {
    runClaudeMock.mockReset();
    writeNotesMock.mockReset();
    writeNotesMock.mockResolvedValue('/Users/me/Documents/Reading Notes/My Book.md');
  });

  it('runs an ephemeral haiku turn and appends the notes section', async () => {
    runClaudeMock.mockImplementation(
      emitting([
        { type: 'delta', text: '- a' },
        { type: 'delta', text: '\n- b' },
        { type: 'done', isError: false },
      ]),
    );

    const path = await generateNotes(args());

    expect(path).toBe('/Users/me/Documents/Reading Notes/My Book.md');
    expect(runClaudeMock).toHaveBeenCalledTimes(1);
    const req = runClaudeMock.mock.calls[0]![0] as ClaudeRunRequest;
    expect(req.model).toBe('haiku');
    expect(req.ephemeral).toBe(true);
    expect(req.sessionId).toBeUndefined();
    expect(req.systemAppend).toBe('');
    expect(req.bookHash).toBe('hash1');
    expect(req.requestId).toBeTruthy();
    expect(req.prompt).toContain('What is a whale?');
    expect(req.prompt).toContain('A large marine mammal.');

    expect(writeNotesMock).toHaveBeenCalledWith(
      '~/Documents/Reading Notes',
      'My Book.md',
      expect.stringContaining('title: "My Book"'),
      '## 2026-11-16 (pp. 5-7)\n\n- a\n- b\n\n',
    );
  });

  it('uses the configured notes folder', async () => {
    runClaudeMock.mockImplementation(
      emitting([
        { type: 'delta', text: '- a' },
        { type: 'done', isError: false },
      ]),
    );
    await generateNotes(args({ settings: { claudeNotesFolder: '~/Vault/Books' } as AISettings }));
    expect(writeNotesMock.mock.calls[0]![0]).toBe('~/Vault/Books');
  });

  it('rejects on an error event and writes nothing', async () => {
    runClaudeMock.mockImplementation(emitting([{ type: 'error', message: 'boom' }]));
    await expect(generateNotes(args())).rejects.toThrow('boom');
    expect(writeNotesMock).not.toHaveBeenCalled();
  });

  it('rejects when done reports an error', async () => {
    runClaudeMock.mockImplementation(
      emitting([{ type: 'done', isError: true, result: 'rate limited' }]),
    );
    await expect(generateNotes(args())).rejects.toThrow('rate limited');
    expect(writeNotesMock).not.toHaveBeenCalled();
  });

  it('rejects on an empty answer and writes nothing', async () => {
    runClaudeMock.mockImplementation(
      emitting([
        { type: 'delta', text: '  \n' },
        { type: 'done', isError: false },
      ]),
    );
    await expect(generateNotes(args())).rejects.toThrow();
    expect(writeNotesMock).not.toHaveBeenCalled();
  });

  it('rejects when runClaude itself fails', async () => {
    runClaudeMock.mockRejectedValue(new Error('spawn failed'));
    await expect(generateNotes(args())).rejects.toThrow('spawn failed');
    expect(writeNotesMock).not.toHaveBeenCalled();
  });
});
