/** Thin wrappers over the desktop-only claude_code Tauri commands. */
import { Channel, invoke } from '@tauri-apps/api/core';
import type { ClaudeStreamEvent } from './types';

export interface ClaudeRunRequest {
  requestId: string;
  bookHash: string;
  prompt: string;
  systemAppend: string;
  sessionId?: string;
  model?: string;
  cliPath?: string;
  ephemeral?: boolean;
}

/** Write book.txt into the book's session folder; returns the folder path. */
export const prepareBook = (bookHash: string, content: string): Promise<string> =>
  invoke<string>('claude_prepare_book', { bookHash, content });

/**
 * Run one CLI turn. Events stream to `onEvent`; resolves once the terminal
 * `done` or `error` event has been delivered. The command's own response is
 * not enough: Channel payloads of 8 KiB or more travel by a separate fetch and
 * can arrive after `invoke` resolves. Rejects if the command itself fails.
 */
export const runClaude = (
  req: ClaudeRunRequest,
  onEvent: (e: ClaudeStreamEvent) => void,
): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    const channel = new Channel<ClaudeStreamEvent>();
    channel.onmessage = (e) => {
      onEvent(e);
      if (e.type === 'done' || e.type === 'error') resolve();
    };
    invoke('claude_chat', {
      request: { ...req, ephemeral: req.ephemeral ?? false },
      onEvent: channel,
    }).catch(reject);
  });

export const cancelClaude = (requestId: string): Promise<void> =>
  invoke('claude_cancel', { requestId });

export const openInCmux = (
  bookHash: string,
  sessionId: string,
  title: string,
  cliPath?: string,
): Promise<void> => invoke('claude_open_in_cmux', { bookHash, sessionId, title, cliPath });

/** Append a notes section (creating the file with `header` if new); returns the file path. */
export const writeNotes = (
  folder: string,
  fileName: string,
  header: string,
  section: string,
): Promise<string> => invoke<string>('claude_write_notes', { folder, fileName, header, section });
