/** One page of book text as written to book.txt and sent in the context window. */
export interface BookPage {
  /** 0-based page index across the whole book. */
  index: number;
  /** Index of the foliate section the page came from. */
  sectionIndex: number;
  /** Human page number, `String(index + 1)`. */
  label: string;
  chapter: string;
  text: string;
}

/** Mirror of the Rust `ClaudeEvent` emitted by the claude_code commands. */
export type ClaudeStreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'tool'; name: string }
  | { type: 'done'; sessionId?: string; isError: boolean; result?: string }
  | { type: 'error'; message: string };
