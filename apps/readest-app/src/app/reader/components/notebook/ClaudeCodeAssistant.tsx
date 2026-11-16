'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  AssistantRuntimeProvider,
  useAssistantRuntime,
  useAssistantState,
  useLocalRuntime,
  type ChatModelAdapter,
  type ThreadHistoryAdapter,
} from '@assistant-ui/react';
import { Loader2Icon, NotebookPenIcon, SquareTerminalIcon } from 'lucide-react';

import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useBookProgress } from '@/store/readerProgressStore';
import { useAIChatStore } from '@/store/aiChatStore';
import { useClaudeAskStore } from '@/store/claudeAskStore';
import { Thread } from '@/components/assistant/Thread';
import { extractBookPages, formatBookTxt, loadBookPagesOnce } from '@/services/claudeCode/bookText';
import { openInCmux, prepareBook } from '@/services/claudeCode/bridge';
import { generateNotes } from '@/services/claudeCode/notes';
import type { AISettings } from '@/services/ai/types';
import { eventDispatcher } from '@/utils/event';
import {
  createClaudeCodeAdapter,
  type ClaudeAdapterOptions,
  type ClaudeStatus,
} from '@/services/claudeCode/ClaudeCodeChatAdapter';
import { sectionFractionOfRange } from '@/services/claudeCode/contextWindow';
import type { BookPage } from '@/services/claudeCode/types';
import {
  activeConversationFor,
  initialThreadKey,
  isForeignActiveConversation,
  nextThreadKey,
} from '@/services/claudeCode/panel';
import { convertToExportedMessages } from './AIAssistant';

interface ClaudeCodeAssistantProps {
  bookKey: string;
}

/**
 * Notebook AI tab for the local Claude Code CLI. Mirrors AIAssistantChat
 * without sources or indexing: the book is written to book.txt once per book
 * and each turn sends a sliding page window plus the question.
 */
const ClaudeCodeAssistant = ({ bookKey }: ClaudeCodeAssistantProps) => {
  const _ = useTranslation();
  const { settings } = useSettingsStore();
  const getBookData = useBookDataStore((s) => s.getBookData);
  const bookData = getBookData(bookKey);
  const progress = useBookProgress(bookKey);
  const {
    activeConversationId,
    conversations,
    currentBookHash,
    createConversation,
    addMessage,
    loadConversations,
    setActiveConversation,
  } = useAIChatStore();

  const aiSettings = settings?.aiSettings;
  const bookHash = bookKey.split('-')[0] || '';
  const title = bookData?.book?.title || 'Unknown';
  const author = bookData?.book?.author || '';
  const chapter = progress?.sectionLabel ?? '';
  const sectionIndex = progress?.section?.current ?? 0;
  const bookDoc = bookData?.bookDoc ?? null;
  const isFixedLayout = bookData?.isFixedLayout ?? false;

  const [prepared, setPrepared] = useState(false);
  const [status, setStatus] = useState<ClaudeStatus>(null);
  const pagesRef = useRef<Promise<BookPage[]> | null>(null);
  const selectionRef = useRef<string | undefined>(undefined);
  // True while this panel creates a conversation, so the switch it causes
  // does not remount the running thread.
  const creatingRef = useRef(false);
  const [threadKey, setThreadKey] = useState(() => initialThreadKey(activeConversationId));

  // Session ids live on the conversation records; make sure they are loaded.
  useEffect(() => {
    if (bookHash) loadConversations(bookHash);
  }, [bookHash, loadConversations]);

  // The active id is global: drop it when it belongs to the previous book.
  useEffect(() => {
    if (
      bookHash &&
      isForeignActiveConversation(
        { activeConversationId, conversations, currentBookHash },
        bookHash,
      )
    ) {
      setActiveConversation(null);
    }
  }, [bookHash, activeConversationId, conversations, currentBookHash, setActiveConversation]);

  // Remount the thread when another conversation is picked (history view,
  // clear), but not when this panel created one mid-turn.
  useEffect(
    () =>
      useAIChatStore.subscribe((state, prev) => {
        if (state.activeConversationId === prev.activeConversationId) return;
        const creating = creatingRef.current;
        setThreadKey((current) => nextThreadKey(current, state.activeConversationId, creating));
      }),
    [],
  );

  // Extract and write book.txt once per book (cached across mounts) without blocking history.
  useEffect(() => {
    if (!bookDoc || pagesRef.current) return;
    pagesRef.current = loadBookPagesOnce(
      bookHash,
      () => extractBookPages(bookDoc, isFixedLayout),
      async (pages) => {
        await prepareBook(bookHash, formatBookTxt(pages));
      },
    )
      .catch((e) => {
        console.warn('claudeCode: failed to extract book', e);
        return [];
      })
      .finally(() => setPrepared(true));
  }, [bookDoc, isFixedLayout, bookHash]);

  const ensureConversation = useCallback(
    async (firstMessage: string) => {
      creatingRef.current = true;
      try {
        const id = await createConversation(bookHash, firstMessage);
        // The user message was appended before the conversation existed.
        await addMessage({ conversationId: id, role: 'user', content: firstMessage });
        return id;
      } finally {
        creatingRef.current = false;
      }
    },
    [bookHash, createConversation, addMessage],
  );

  const buildOptions = (): ClaudeAdapterOptions | null =>
    aiSettings
      ? {
          bookHash,
          title,
          author,
          chapter,
          sectionIndex,
          // PDFs: one section is one page, so the section index is enough.
          getSectionFraction: () =>
            isFixedLayout ? undefined : sectionFractionOfRange(progress?.range),
          getPages: () => pagesRef.current ?? Promise.resolve([]),
          conversation: () => {
            const { activeConversationId: id, conversations } = useAIChatStore.getState();
            const conv = activeConversationFor(conversations, id, bookHash);
            if (!conv) return null;
            return {
              id: conv.id,
              sessionId: conv.claudeSessionId,
              sentPages: conv.claudeSentPages ?? [],
            };
          },
          ensureConversation,
          saveSession: (id, sessionId, sentPages) =>
            useAIChatStore.getState().updateClaudeSession(id, sessionId, sentPages),
          takePendingSelection: () => {
            const text = selectionRef.current;
            selectionRef.current = undefined;
            return text;
          },
          settings: aiSettings,
          onStatus: setStatus,
        }
      : null;

  const optionsRef = useRef<ClaudeAdapterOptions | null>(null);
  useEffect(() => {
    optionsRef.current = buildOptions();
  });

  const adapter = useMemo(
    () =>
      createClaudeCodeAdapter(() => {
        const options = optionsRef.current;
        if (!options) throw new Error('Claude Code settings are not loaded');
        return options;
      }),
    [],
  );

  if (!aiSettings || !bookDoc) return null;

  const statusText =
    status === 'searching'
      ? _('Searching the book...')
      : !prepared
        ? _('Preparing book for Claude...')
        : undefined;

  return (
    <ClaudeCodeChat
      key={threadKey.key}
      bookKey={bookKey}
      adapter={adapter}
      selectionRef={selectionRef}
      statusText={statusText}
      extraActions={
        <ClaudeCodeActions
          bookHash={bookHash}
          title={title}
          author={author}
          settings={aiSettings}
        />
      }
    />
  );
};

/** Local date as YYYY-MM-DD. */
const localDate = (d = new Date()): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const actionClass =
  'text-base-content hover:bg-base-300 mb-0.5 flex size-7 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-40 disabled:hover:bg-transparent';

/** Composer buttons: "Turn into notes" and "Open in terminal". Rendered inside the runtime. */
const ClaudeCodeActions = ({
  bookHash,
  title,
  author,
  settings,
}: {
  bookHash: string;
  title: string;
  author: string;
  settings: AISettings;
}) => {
  const _ = useTranslation();
  const isRunning = useAssistantState((s) => s.thread.isRunning);
  const { activeConversationId, conversations, messages } = useAIChatStore();
  const [notesRunning, setNotesRunning] = useState(false);
  const conversation = conversations.find((c) => c.id === activeConversationId);
  const sessionId = conversation?.claudeSessionId;

  const handleNotes = async () => {
    setNotesRunning(true);
    try {
      const path = await generateNotes({
        bookHash,
        title,
        author,
        sentPages: conversation?.claudeSentPages ?? [],
        messages,
        settings,
        today: localDate(),
      });
      eventDispatcher.dispatch('toast', {
        type: 'info',
        message: _('Notes saved to {{path}}', { path }),
      });
    } catch (e) {
      eventDispatcher.dispatch('toast', { type: 'error', message: errorMessage(e) });
    } finally {
      setNotesRunning(false);
    }
  };

  const handleTerminal = async () => {
    if (!sessionId) return;
    try {
      await openInCmux(bookHash, sessionId, title, settings.claudeCliPath || undefined);
    } catch (e) {
      eventDispatcher.dispatch('toast', { type: 'error', message: errorMessage(e) });
    }
  };

  return (
    <>
      <button
        type='button'
        onClick={handleNotes}
        disabled={messages.length < 2 || isRunning || notesRunning}
        className={actionClass}
        title={_('Turn into notes')}
        aria-label={_('Turn into notes')}
      >
        {notesRunning ? (
          <Loader2Icon className='size-3.5 animate-spin' />
        ) : (
          <NotebookPenIcon className='size-3.5' />
        )}
      </button>
      {sessionId && (
        <button
          type='button'
          onClick={handleTerminal}
          className={actionClass}
          title={_('Open in terminal')}
          aria-label={_('Open in terminal')}
        >
          <SquareTerminalIcon className='size-3.5' />
        </button>
      )}
    </>
  );
};

const ClaudeCodeChat = ({
  bookKey,
  adapter,
  selectionRef,
  statusText,
  extraActions,
}: {
  bookKey: string;
  adapter: ChatModelAdapter;
  selectionRef: RefObject<string | undefined>;
  statusText?: string;
  extraActions?: ReactNode;
}) => {
  const {
    activeConversationId,
    messages: storedMessages,
    addMessage,
    isLoadingHistory,
  } = useAIChatStore();

  const historyAdapter = useMemo<ThreadHistoryAdapter | undefined>(() => {
    if (!activeConversationId) return undefined;
    return {
      async load() {
        return { messages: convertToExportedMessages(storedMessages) };
      },
      async append(item) {
        const msg = item.message;
        if (msg.role === 'system') return;
        const textContent = msg.content
          .filter(
            (part): part is { type: 'text'; text: string } =>
              'type' in part && part.type === 'text',
          )
          .map((part) => part.text)
          .join('\n');
        if (textContent) {
          await addMessage({
            conversationId: activeConversationId,
            role: msg.role as 'user' | 'assistant',
            content: textContent,
          });
        }
      },
    };
  }, [activeConversationId, storedMessages, addMessage]);

  const runtime = useLocalRuntime(adapter, {
    adapters: historyAdapter ? { history: historyAdapter } : undefined,
  });

  if (!runtime) return null;

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ClaudeCodeThread
        bookKey={bookKey}
        selectionRef={selectionRef}
        statusText={statusText}
        extraActions={extraActions}
        isLoadingHistory={isLoadingHistory}
        hasActiveConversation={!!activeConversationId}
      />
    </AssistantRuntimeProvider>
  );
};

const ClaudeCodeThread = ({
  bookKey,
  selectionRef,
  statusText,
  extraActions,
  isLoadingHistory,
  hasActiveConversation,
}: {
  bookKey: string;
  selectionRef: RefObject<string | undefined>;
  statusText?: string;
  extraActions?: ReactNode;
  isLoadingHistory: boolean;
  hasActiveConversation: boolean;
}) => {
  const assistantRuntime = useAssistantRuntime();
  const { setActiveConversation } = useAIChatStore();
  const pending = useClaudeAskStore((s) => s.pending);
  const containerRef = useRef<HTMLDivElement>(null);

  // Pick up a selection handed over by "Ask Claude" (on mount or later).
  useEffect(() => {
    if (pending?.bookKey !== bookKey) return;
    const taken = useClaudeAskStore.getState().take(bookKey);
    if (!taken) return;
    selectionRef.current = taken.text;
    assistantRuntime.thread.composer.setText(`> ${taken.text}\n\n`);
    requestAnimationFrame(() => {
      const input = containerRef.current?.querySelector<HTMLTextAreaElement>(
        'textarea[data-composer-input]',
      );
      if (!input) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
  }, [pending, bookKey, assistantRuntime, selectionRef]);

  const handleClear = useCallback(() => {
    selectionRef.current = undefined;
    setActiveConversation(null);
    assistantRuntime.switchToNewThread();
  }, [assistantRuntime, setActiveConversation, selectionRef]);

  return (
    <div ref={containerRef} className='h-full'>
      <Thread
        onClear={handleClear}
        isLoadingHistory={isLoadingHistory}
        hasActiveConversation={hasActiveConversation}
        statusText={statusText}
        extraActions={extraActions}
      />
    </div>
  );
};

export default ClaudeCodeAssistant;
