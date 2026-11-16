import type { ChatModelAdapter, ChatModelRunResult } from '@assistant-ui/react';
import type { AISettings } from '@/services/ai/types';
import { stubTranslation as _ } from '@/utils/misc';
import { cancelClaude, runClaude } from './bridge';
import { buildContextBlock, findAnchorPage } from './contextWindow';
import { buildCompanionSystemPrompt, buildContextHeader } from './prompts';
import type { BookPage, ClaudeStreamEvent } from './types';

export type ClaudeStatus = 'searching' | null;

export interface ClaudeAdapterOptions {
  bookHash: string;
  title: string;
  author: string;
  chapter: string;
  sectionIndex: number;
  /** Reading position (0..1) within a reflowable section; anchors questions without a selection. */
  getSectionFraction?: () => number | undefined;
  getPages: () => Promise<BookPage[]>;
  conversation: () => { id: string; sessionId?: string; sentPages: number[] } | null;
  ensureConversation: (firstMessage: string) => Promise<string>;
  saveSession: (
    conversationId: string,
    sessionId: string | undefined,
    sentPages: number[],
  ) => Promise<void>;
  takePendingSelection: () => string | undefined;
  settings: AISettings;
  /** Status key; the component maps 'searching' to translated copy. */
  onStatus: (status: ClaudeStatus) => void;
}

const FALLBACK_ERROR = _('Claude Code returned an error.');

/** CLI text for `--resume` with an unknown id (claude 2.1.326: "No conversation found with session ID: <id>"). */
const MISSING_SESSION = /No conversation found/i;

const newRequestId = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `claude-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

/** Push-based async queue bridging the CLI event callback into a generator. */
function eventQueue() {
  const items: ClaudeStreamEvent[] = [];
  let closed = false;
  let wake: (() => void) | null = null;
  const notify = () => {
    wake?.();
    wake = null;
  };
  return {
    push(e: ClaudeStreamEvent) {
      if (closed) return;
      items.push(e);
      notify();
    },
    close() {
      closed = true;
      notify();
    },
    async *[Symbol.asyncIterator]() {
      while (true) {
        if (items.length) {
          yield items.shift()!;
        } else if (closed) {
          return;
        } else {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      }
    },
  };
}

const textResult = (text: string): ChatModelRunResult => ({ content: [{ type: 'text', text }] });

export function createClaudeCodeAdapter(getOptions: () => ClaudeAdapterOptions): ChatModelAdapter {
  return {
    async *run({ messages, abortSignal }): AsyncGenerator<ChatModelRunResult> {
      const options = getOptions();
      const { bookHash, title, author, settings, onStatus } = options;

      const lastUser = [...messages].reverse().find((m) => m.role === 'user');
      const userText =
        lastUser?.content
          .filter((c) => c.type === 'text')
          .map((c) => c.text)
          .join('\n') ?? '';
      const selection = options.takePendingSelection();

      const conv = options.conversation() ?? {
        id: await options.ensureConversation(userText),
        sentPages: [],
      };
      const pages = await options.getPages();
      if (abortSignal.aborted) return;

      const anchor = findAnchorPage(
        pages,
        options.sectionIndex,
        selection,
        options.getSectionFraction?.(),
      );
      const anchorPage = pages.find((p) => p.index === anchor);
      const header = buildContextHeader({
        title,
        author,
        chapter: options.chapter || anchorPage?.chapter || '',
        pageLabel: anchorPage?.label ?? String(anchor + 1),
      });
      const systemAppend = buildCompanionSystemPrompt(title, author);

      let sessionId = conv.sessionId;
      let sentPages = conv.sentPages;

      for (let attempt = 0; ; attempt++) {
        const { block, newlySent } = buildContextBlock({
          pages,
          anchor,
          sentPages,
          header,
          selectedText: selection,
        });
        const requestId = newRequestId();
        const queue = eventQueue();
        const onAbort = () => {
          cancelClaude(requestId).catch(() => {});
          queue.close();
        };
        abortSignal.addEventListener('abort', onAbort, { once: true });

        runClaude(
          {
            requestId,
            bookHash,
            prompt: `${block}\n\n${userText}`,
            systemAppend,
            sessionId,
            model: settings.claudeModel || undefined,
            cliPath: settings.claudeCliPath || undefined,
          },
          queue.push,
        ).then(queue.close, (e: unknown) => {
          queue.push({ type: 'error', message: e instanceof Error ? e.message : String(e) });
          queue.close();
        });

        let text = '';
        let gotDelta = false;
        let failure: string | null = null;
        try {
          for await (const ev of queue) {
            if (ev.type === 'delta') {
              text += ev.text;
              gotDelta = true;
              onStatus(null);
              yield textResult(text);
            } else if (ev.type === 'tool') {
              onStatus('searching');
            } else if (ev.type === 'done') {
              onStatus(null);
              if (ev.isError) {
                failure = ev.result || FALLBACK_ERROR;
              } else {
                await options.saveSession(conv.id, ev.sessionId ?? sessionId, [
                  ...sentPages,
                  ...newlySent,
                ]);
              }
            } else {
              failure = ev.message;
            }
          }
        } finally {
          abortSignal.removeEventListener('abort', onAbort);
          onStatus(null);
        }

        // Yield once more so the runtime sees the abort and marks the partial answer cancelled.
        if (abortSignal.aborted) {
          yield textResult(text);
          return;
        }
        if (failure === null) return;
        if (attempt === 0 && sessionId && !gotDelta && MISSING_SESSION.test(failure)) {
          // The resumed session is gone: start fresh and resend the full context.
          sessionId = undefined;
          sentPages = [];
          continue;
        }
        yield textResult(text ? `${text}\n\n**Error:** ${failure}` : `**Error:** ${failure}`);
        return;
      }
    },
  };
}
