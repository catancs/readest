import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invokeMock, channels } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  channels: [] as { onmessage?: (e: unknown) => void }[],
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
  Channel: class {
    onmessage?: (e: unknown) => void;
    constructor() {
      channels.push(this);
    }
  },
}));

import {
  cancelClaude,
  openInCmux,
  prepareBook,
  runClaude,
  writeNotes,
} from '@/services/claudeCode/bridge';
import { createClaudeCodeAdapter } from '@/services/claudeCode/ClaudeCodeChatAdapter';
import type { ClaudeStreamEvent } from '@/services/claudeCode/types';
import type { AISettings } from '@/services/ai/types';
import type { ChatModelRunOptions, ChatModelRunResult } from '@assistant-ui/react';

describe('claudeCode bridge', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    channels.length = 0;
  });

  it('runClaude forwards channel events and invokes claude_chat', async () => {
    const events: ClaudeStreamEvent[] = [];
    invokeMock.mockImplementation(async () => {
      channels[0]!.onmessage?.({ type: 'delta', text: 'hi' });
      channels[0]!.onmessage?.({ type: 'done', sessionId: 'S', isError: false });
    });
    await runClaude({ requestId: 'r1', bookHash: 'h', prompt: 'p', systemAppend: 's' }, (e) =>
      events.push(e),
    );
    expect(events).toEqual([
      { type: 'delta', text: 'hi' },
      { type: 'done', sessionId: 'S', isError: false },
    ]);
    expect(invokeMock).toHaveBeenCalledWith(
      'claude_chat',
      expect.objectContaining({
        request: expect.objectContaining({ bookHash: 'h', ephemeral: false }),
        onEvent: channels[0],
      }),
    );
  });

  it('runClaude waits for a terminal event that lands after invoke resolves', async () => {
    // Large Channel payloads are fetched separately and can arrive after the command returns.
    invokeMock.mockResolvedValue(undefined);
    const events: ClaudeStreamEvent[] = [];
    let settled = false;
    const run = runClaude({ requestId: 'r1', bookHash: 'h', prompt: 'p', systemAppend: '' }, (e) =>
      events.push(e),
    ).then(() => {
      settled = true;
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(settled).toBe(false);
    channels[0]!.onmessage?.({ type: 'delta', text: 'late' });
    channels[0]!.onmessage?.({ type: 'done', sessionId: 'S', isError: false });
    await run;
    expect(events.map((e) => e.type)).toEqual(['delta', 'done']);
  });

  it('adapter saves the session when done lands after invoke resolves', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd !== 'claude_chat') return;
      const channel = channels[channels.length - 1]!;
      setTimeout(() => {
        channel.onmessage?.({ type: 'delta', text: 'x'.repeat(9000) });
        channel.onmessage?.({ type: 'done', sessionId: 'S9', isError: false });
      }, 5);
    });
    const saveSession = vi.fn(async () => {});
    const adapter = createClaudeCodeAdapter(() => ({
      bookHash: 'h',
      title: 'T',
      author: 'A',
      chapter: '',
      sectionIndex: 0,
      getPages: async () => [],
      conversation: () => ({ id: 'c1', sentPages: [] }),
      ensureConversation: async () => 'c1',
      saveSession,
      takePendingSelection: () => undefined,
      settings: {} as AISettings,
      onStatus: () => {},
    }));
    const gen = adapter.run({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Q' }] }],
      abortSignal: new AbortController().signal,
    } as unknown as ChatModelRunOptions) as AsyncGenerator<ChatModelRunResult>;
    let last = '';
    for await (const r of gen) {
      const part = r.content?.[0];
      last = part && part.type === 'text' ? part.text : '';
    }
    expect(last).toHaveLength(9000);
    expect(saveSession).toHaveBeenCalledWith('c1', 'S9', []);
  });

  it('runClaude resolves on an error event', async () => {
    invokeMock.mockImplementation(async () => {
      channels[0]!.onmessage?.({ type: 'error', message: 'boom' });
    });
    const events: ClaudeStreamEvent[] = [];
    await runClaude({ requestId: 'r1', bookHash: 'h', prompt: 'p', systemAppend: '' }, (e) =>
      events.push(e),
    );
    expect(events).toEqual([{ type: 'error', message: 'boom' }]);
  });

  it('runClaude rejects when invoke rejects', async () => {
    invokeMock.mockRejectedValue(new Error('ipc down'));
    await expect(
      runClaude({ requestId: 'r1', bookHash: 'h', prompt: 'p', systemAppend: '' }, () => {}),
    ).rejects.toThrow('ipc down');
  });

  it('maps other commands to their invoke args', async () => {
    invokeMock.mockResolvedValue('/tmp/x');
    expect(await prepareBook('h', 'text')).toBe('/tmp/x');
    expect(invokeMock).toHaveBeenLastCalledWith('claude_prepare_book', {
      bookHash: 'h',
      content: 'text',
    });
    await cancelClaude('r1');
    expect(invokeMock).toHaveBeenLastCalledWith('claude_cancel', { requestId: 'r1' });
    await openInCmux('h', 's', 'Dune', '/bin/claude');
    expect(invokeMock).toHaveBeenLastCalledWith('claude_open_in_cmux', {
      bookHash: 'h',
      sessionId: 's',
      title: 'Dune',
      cliPath: '/bin/claude',
    });
    expect(await writeNotes('/n', 'Dune.md', 'H', 'S')).toBe('/tmp/x');
    expect(invokeMock).toHaveBeenLastCalledWith('claude_write_notes', {
      folder: '/n',
      fileName: 'Dune.md',
      header: 'H',
      section: 'S',
    });
  });
});
