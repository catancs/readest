/** Prompt and notes-file text for the Claude Code reading companion. */

export interface TranscriptTurn {
  role: 'user' | 'assistant';
  content: string;
}

const byAuthor = (author: string): string => (author.trim() ? ` by ${author.trim()}` : '');

export const buildCompanionSystemPrompt = (title: string, author: string): string =>
  [
    `You are a reading companion inside the Readest e-book reader. The user is reading "${title}"${byAuthor(author)}.`,
    'Explain clearly and accurately. Prefer the provided pages. The full book text is in book.txt with page markers like "=== Page 12 | Chapter ===". When the provided pages do not answer the question, search book.txt with Grep and read the relevant lines before answering.',
    'Quote the book when it helps and cite page numbers. Say so when the book does not cover something; you may add general background if you label it as such.',
    'Do not use em dashes. Use Markdown.',
  ].join('\n');

export const buildContextHeader = (args: {
  title: string;
  author: string;
  chapter: string;
  pageLabel: string;
}): string => {
  const parts = [`Reading "${args.title}"${byAuthor(args.author)}`];
  if (args.chapter.trim()) parts.push(args.chapter.trim());
  parts.push(`page ${args.pageLabel}`);
  return `[${parts.join(', ')}]`;
};

export const buildNotesPrompt = (args: {
  title: string;
  author: string;
  pageRange: string;
  transcript: TranscriptTurn[];
}): string => {
  const meta = [`Book: "${args.title}"${byAuthor(args.author)}`];
  if (args.pageRange) meta.push(`Pages: ${args.pageRange}`);
  const turns = args.transcript.map(
    (t) => `${t.role === 'user' ? 'User' : 'Claude'}: ${t.content.trim()}`,
  );
  return [
    'You turn a reading conversation into concise study notes.',
    'Write in ASD-STE100 style. Sentences max 20 words (procedures) and 25 words (descriptions). One idea per sentence. Active voice. Simple present or past tense. Approved common words; define each technical term once. Use bulleted lists. No filler. Keep page references.',
    'Output Markdown with three ### subsections, in this order: ### Key concepts, ### Explanations, ### Open questions. Omit a subsection when it has no content. Do not add a title, frontmatter, or preamble.',
    'Do not use em dashes.',
    '',
    meta.join('\n'),
    '',
    'Conversation:',
    '',
    turns.join('\n\n'),
  ].join('\n');
};

/** Escape a value for a double-quoted YAML scalar. */
const yamlQuoted = (value: string): string => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

export const notesFileHeader = (args: { title: string; author: string; created: string }): string =>
  `---\ntitle: "${yamlQuoted(args.title)}"\nauthor: "${yamlQuoted(args.author)}"\ntags: [reading-notes]\ncreated: ${args.created}\n---\n\n# ${args.title}\n\n`;

export const formatNotesSection = (date: string, pageRange: string, body: string): string =>
  `## ${date}${pageRange ? ` (${pageRange})` : ''}\n\n${body.trim()}\n\n`;

export const sanitizeFileName = (title: string): string => {
  const name = title
    .replace(/[/\\:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
    .trim()
    .replace(/^[.\s]+/, '');
  return name || 'Untitled';
};

/** Page range label from 0-based page indexes; labels are index + 1. */
export const pageRangeOf = (pages: number[]): string => {
  if (pages.length === 0) return '';
  const first = Math.min(...pages) + 1;
  const last = Math.max(...pages) + 1;
  return first === last ? `p. ${first}` : `pp. ${first}-${last}`;
};
