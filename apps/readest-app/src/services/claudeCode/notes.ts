/** "Turn into notes": summarise a conversation with Haiku and append it to the book's notes file. */
import type { AIMessage, AISettings } from '@/services/ai/types';
import { runClaude, writeNotes } from './bridge';
import {
  buildNotesPrompt,
  formatNotesSection,
  notesFileHeader,
  pageRangeOf,
  sanitizeFileName,
} from './prompts';

const DEFAULT_NOTES_FOLDER = '~/Documents/Reading Notes';

/** Generate STE notes for the conversation and append them; returns the written file path. */
export const generateNotes = async (args: {
  bookHash: string;
  title: string;
  author: string;
  sentPages: number[];
  messages: AIMessage[];
  settings: AISettings;
  today: string;
}): Promise<string> => {
  const { bookHash, title, author, sentPages, messages, settings, today } = args;
  const pageRange = pageRangeOf(sentPages);
  // Stored messages hold only the user's visible text; the page context block is never persisted.
  const prompt = buildNotesPrompt({
    title,
    author,
    pageRange,
    transcript: messages.map((m) => ({ role: m.role, content: m.content })),
  });

  let body = '';
  let failure: string | null = null;
  await runClaude(
    {
      requestId: crypto.randomUUID(),
      bookHash,
      prompt,
      systemAppend: '',
      model: 'haiku',
      cliPath: settings.claudeCliPath || undefined,
      ephemeral: true,
    },
    (ev) => {
      if (ev.type === 'delta') body += ev.text;
      else if (ev.type === 'error') failure = ev.message;
      else if (ev.type === 'done' && ev.isError)
        failure = ev.result || 'Claude failed to write notes';
    },
  );
  if (failure) throw new Error(failure);
  if (!body.trim()) throw new Error('Claude returned no notes');

  return writeNotes(
    settings.claudeNotesFolder || DEFAULT_NOTES_FOLDER,
    `${sanitizeFileName(title)}.md`,
    notesFileHeader({ title, author, created: today }),
    formatNotesSection(today, pageRange, body),
  );
};
