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
import type { ClaudeStreamEvent } from '@/services/claudeCode/types';

describe('claudeCode bridge', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    channels.length = 0;
  });

  it('runClaude forwards channel events and invokes claude_chat', async () => {
    const events: ClaudeStreamEvent[] = [];
    invokeMock.mockImplementation(async () => {
      channels[0]!.onmessage?.({ type: 'delta', text: 'hi' });
    });
    await runClaude({ requestId: 'r1', bookHash: 'h', prompt: 'p', systemAppend: 's' }, (e) =>
      events.push(e),
    );
    expect(events).toEqual([{ type: 'delta', text: 'hi' }]);
    expect(invokeMock).toHaveBeenCalledWith(
      'claude_chat',
      expect.objectContaining({
        request: expect.objectContaining({ bookHash: 'h', ephemeral: false }),
        onEvent: channels[0],
      }),
    );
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
