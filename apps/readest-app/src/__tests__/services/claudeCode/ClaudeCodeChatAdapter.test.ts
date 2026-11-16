import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatModelRunOptions, ChatModelRunResult } from '@assistant-ui/react';

const { runClaudeMock, cancelClaudeMock } = vi.hoisted(() => ({
  runClaudeMock: vi.fn(),
  cancelClaudeMock: vi.fn(),
}));

vi.mock('@/services/claudeCode/bridge', () => ({
  runClaude: runClaudeMock,
  cancelClaude: cancelClaudeMock,
  prepareBook: vi.fn(),
}));

import {
  createClaudeCodeAdapter,
  type ClaudeAdapterOptions,
} from '@/services/claudeCode/ClaudeCodeChatAdapter';
import type { ClaudeRunRequest } from '@/services/claudeCode/bridge';
import type { BookPage, ClaudeStreamEvent } from '@/services/claudeCode/types';
import type { AISettings } from '@/services/ai/types';

type OnEvent = (e: ClaudeStreamEvent) => void;

const pages: BookPage[] = Array.from({ length: 10 }, (_, i) => ({
  index: i,
  sectionIndex: i < 5 ? 0 : 1,
  label: String(i + 1),
  chapter: i < 5 ? 'One' : 'Two',
  text: i === 5 ? 'The whale surfaced near the ship.' : `Page ${i + 1} text.`,
}));

/** runClaude stub that emits the given events, then resolves. */
const emitting =
  (events: ClaudeStreamEvent[]) =>
  async (_req: ClaudeRunRequest, onEvent: OnEvent): Promise<void> => {
    for (const e of events) onEvent(e);
  };

function makeOptions(overrides: Partial<ClaudeAdapterOptions> = {}): ClaudeAdapterOptions {
  return {
    bookHash: 'hash1',
    title: 'Moby Dick',
    author: 'Melville',
    chapter: 'Two',
    sectionIndex: 1,
    getPages: async () => pages,
    conversation: () => null,
    ensureConversation: vi.fn(async () => 'conv1'),
    saveSession: vi.fn(async () => {}),
    takePendingSelection: () => undefined,
    settings: { claudeModel: '', claudeCliPath: '' } as AISettings,
    onStatus: vi.fn(),
    ...overrides,
  };
}

function userMessages(text: string) {
  return [
    { role: 'user', content: [{ type: 'text', text }] },
  ] as unknown as ChatModelRunOptions['messages'];
}

async function collect(
  options: ClaudeAdapterOptions,
  text = 'What is happening?',
  abortSignal = new AbortController().signal,
): Promise<string[]> {
  const adapter = createClaudeCodeAdapter(() => options);
  const gen = adapter.run({
    messages: userMessages(text),
    abortSignal,
  } as ChatModelRunOptions) as AsyncGenerator<ChatModelRunResult>;
  const out: string[] = [];
  for await (const r of gen) {
    const part = r.content?.[0];
    out.push(part && part.type === 'text' ? part.text : '');
  }
  return out;
}

describe('createClaudeCodeAdapter', () => {
  beforeEach(() => {
    runClaudeMock.mockReset();
    cancelClaudeMock.mockReset();
    cancelClaudeMock.mockResolvedValue(undefined);
  });

  it('first turn: no session, selection block, cumulative text, saves session', async () => {
    runClaudeMock.mockImplementation(
      emitting([
        { type: 'delta', text: 'Hel' },
        { type: 'delta', text: 'lo' },
        { type: 'done', sessionId: 'S1', isError: false },
      ]),
    );
    const options = makeOptions({ takePendingSelection: () => 'The whale surfaced' });
    const out = await collect(options);

    expect(out).toEqual(['Hel', 'Hello']);
    expect(runClaudeMock).toHaveBeenCalledTimes(1);
    const req = runClaudeMock.mock.calls[0]![0] as ClaudeRunRequest;
    expect(req.sessionId).toBeUndefined();
    expect(req.bookHash).toBe('hash1');
    expect(req.model).toBeUndefined();
    expect(req.cliPath).toBeUndefined();
    expect(req.prompt).toContain('<<<SELECTED>>>');
    expect(req.prompt).toContain('=== Page 6 | Two ===');
    expect(req.prompt.endsWith('\n\nWhat is happening?')).toBe(true);
    expect(req.systemAppend).toContain('Moby Dick');
    expect(options.ensureConversation).toHaveBeenCalledWith('What is happening?');
    expect(options.saveSession).toHaveBeenCalledWith('conv1', 'S1', [4, 5, 6]);
  });

  it('second turn: resumes the session and skips already-sent pages', async () => {
    runClaudeMock.mockImplementation(
      emitting([
        { type: 'delta', text: 'Ok' },
        { type: 'done', sessionId: 'S1', isError: false },
      ]),
    );
    const options = makeOptions({
      conversation: () => ({ id: 'conv1', sessionId: 'S1', sentPages: [4, 5, 6] }),
      settings: { claudeModel: 'sonnet', claudeCliPath: '/bin/claude' } as AISettings,
    });
    await collect(options, 'And then?');

    const req = runClaudeMock.mock.calls[0]![0] as ClaudeRunRequest;
    expect(req.sessionId).toBe('S1');
    expect(req.model).toBe('sonnet');
    expect(req.cliPath).toBe('/bin/claude');
    expect(req.prompt).not.toContain('=== Page');
    expect(options.ensureConversation).not.toHaveBeenCalled();
    expect(options.saveSession).toHaveBeenCalledWith('conv1', 'S1', [4, 5, 6]);
  });

  it('resume failure: retries once without a session and with the full window', async () => {
    runClaudeMock
      .mockImplementationOnce(
        emitting([
          {
            type: 'done',
            isError: true,
            result: 'No conversation found with session ID: GONE',
          },
        ]),
      )
      .mockImplementationOnce(
        emitting([
          { type: 'delta', text: 'Fresh' },
          { type: 'done', sessionId: 'S2', isError: false },
        ]),
      );
    const options = makeOptions({
      conversation: () => ({ id: 'conv1', sessionId: 'GONE', sentPages: [4, 5, 6] }),
    });
    const out = await collect(options);

    expect(runClaudeMock).toHaveBeenCalledTimes(2);
    const first = runClaudeMock.mock.calls[0]![0] as ClaudeRunRequest;
    const second = runClaudeMock.mock.calls[1]![0] as ClaudeRunRequest;
    expect(first.sessionId).toBe('GONE');
    expect(second.sessionId).toBeUndefined();
    expect(second.prompt).toContain('=== Page 5 | One ===');
    expect(second.prompt).toContain('=== Page 6 | Two ===');
    expect(second.prompt).toContain('=== Page 7 | Two ===');
    expect(second.requestId).not.toBe(first.requestId);
    expect(out).toEqual(['Fresh']);
    expect(options.saveSession).toHaveBeenCalledWith('conv1', 'S2', [4, 5, 6]);
  });

  it('resume failure reported as an error event also retries', async () => {
    runClaudeMock
      .mockImplementationOnce(
        emitting([{ type: 'error', message: 'No conversation found with session ID: GONE' }]),
      )
      .mockImplementationOnce(
        emitting([
          { type: 'delta', text: 'Fresh' },
          { type: 'done', sessionId: 'S2', isError: false },
        ]),
      );
    const options = makeOptions({
      conversation: () => ({ id: 'conv1', sessionId: 'GONE', sentPages: [4, 5, 6] }),
    });
    const out = await collect(options);
    expect(runClaudeMock).toHaveBeenCalledTimes(2);
    expect(out).toEqual(['Fresh']);
  });

  it('other errors on a resumed turn do not fork the session', async () => {
    runClaudeMock.mockImplementation(
      emitting([{ type: 'done', isError: true, result: 'API Error: 529 Overloaded' }]),
    );
    const options = makeOptions({
      conversation: () => ({ id: 'conv1', sessionId: 'S1', sentPages: [4, 5, 6] }),
    });
    const out = await collect(options);
    expect(runClaudeMock).toHaveBeenCalledTimes(1);
    expect(out).toEqual(['**Error:** API Error: 529 Overloaded']);
    expect(options.saveSession).not.toHaveBeenCalled();
  });

  it('no retry once the resumed turn has streamed text', async () => {
    runClaudeMock.mockImplementation(
      emitting([
        { type: 'delta', text: 'Half' },
        { type: 'error', message: 'No conversation found with session ID: S1' },
      ]),
    );
    const options = makeOptions({
      conversation: () => ({ id: 'conv1', sessionId: 'S1', sentPages: [4, 5, 6] }),
    });
    const out = await collect(options);
    expect(runClaudeMock).toHaveBeenCalledTimes(1);
    expect(out.at(-1)).toBe('Half\n\n**Error:** No conversation found with session ID: S1');
  });

  it('error event on a fresh session yields an error message', async () => {
    runClaudeMock.mockImplementation(
      emitting([
        { type: 'error', message: 'Claude CLI not found. Set its path in Settings > AI.' },
      ]),
    );
    const options = makeOptions();
    const out = await collect(options);

    expect(runClaudeMock).toHaveBeenCalledTimes(1);
    expect(out).toHaveLength(1);
    expect(out[0]!.startsWith('**Error:** ')).toBe(true);
    expect(out[0]).toContain('Claude CLI not found');
    expect(options.saveSession).not.toHaveBeenCalled();
  });

  it('plain question anchors to the reading position within the chapter', async () => {
    runClaudeMock.mockImplementation(emitting([{ type: 'done', sessionId: 'S1', isError: false }]));
    const options = makeOptions({ getSectionFraction: () => 0.99 });
    await collect(options);
    const req = runClaudeMock.mock.calls[0]![0] as ClaudeRunRequest;
    expect(req.prompt).toContain('=== Page 10 | Two ===');
    expect(req.prompt).not.toContain('=== Page 6 | Two ===');
  });

  it('tool events report searching status, cleared by the next delta', async () => {
    runClaudeMock.mockImplementation(
      emitting([
        { type: 'tool', name: 'Grep' },
        { type: 'delta', text: 'Found' },
        { type: 'done', sessionId: 'S1', isError: false },
      ]),
    );
    const options = makeOptions();
    await collect(options);
    const calls = (options.onStatus as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    expect(calls[0]).toBe('searching');
    expect(calls[1]).toBeNull();
  });

  it('abort cancels the CLI run and keeps the partial answer', async () => {
    const controller = new AbortController();
    let requestId = '';
    runClaudeMock.mockImplementation(
      (req: ClaudeRunRequest, onEvent: OnEvent) =>
        new Promise<void>((resolve) => {
          requestId = req.requestId;
          onEvent({ type: 'delta', text: 'Partial' });
          cancelClaudeMock.mockImplementation(async () => resolve());
          setTimeout(() => controller.abort(), 0);
        }),
    );
    const options = makeOptions();
    const out = await collect(options, 'Q', controller.signal);

    expect(cancelClaudeMock).toHaveBeenCalledWith(requestId);
    expect(out[0]).toBe('Partial');
    expect(out.every((t) => !t.includes('**Error:**'))).toBe(true);
    expect(options.saveSession).not.toHaveBeenCalled();
  });
});
