import type { BookDoc, TOCItem } from '@/libs/document';
import { extractTextFromDocument } from '@/services/ai/utils/chunker';
import type { BookPage } from './types';

export const DEFAULT_PAGE_CHARS = 1500;

/** book.txt is read with line-oriented tools (Grep, Read), so no line may exceed this. */
export const MAX_LINE_CHARS = 1000;

/** Collapse horizontal whitespace, trim each line and keep at most one blank line. */
export function normalizeText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Hard-wrap lines longer than `max` at whitespace (PDF text layers may have no newlines). */
export function wrapLongLines(text: string, max = MAX_LINE_CHARS): string {
  return text
    .split('\n')
    .map((line) => {
      const out: string[] = [];
      let rest = line;
      while (rest.length > max) {
        let cut = rest.lastIndexOf(' ', max);
        // No space in the window: hard cut a single giant token.
        if (cut <= 0) cut = max;
        out.push(rest.slice(0, cut).trimEnd());
        rest = rest.slice(cut).trimStart();
      }
      out.push(rest);
      return out.join('\n');
    })
    .join('\n');
}

export function splitSectionIntoPages(
  text: string,
  opts: {
    sectionIndex: number;
    startIndex: number;
    chapter: string;
    fixedLayout: boolean;
    pageChars?: number;
  },
): BookPage[] {
  const { sectionIndex, startIndex, chapter, fixedLayout } = opts;
  const pageChars = opts.pageChars ?? DEFAULT_PAGE_CHARS;
  const makePage = (offset: number, pageText: string): BookPage => ({
    index: startIndex + offset,
    sectionIndex,
    label: String(startIndex + offset + 1),
    chapter,
    text: pageText,
  });

  // Fixed layout (PDF): one section is one page, even when it has no text,
  // so page numbers stay aligned with the reader's page numbers.
  if (fixedLayout) return [makePage(0, wrapLongLines(text.trim()))];

  const chunks: string[] = [];
  let rest = text.trim();
  while (rest.length > pageChars) {
    let cut = -1;
    for (let i = pageChars; i > 0; i--) {
      if (/\s/.test(rest[i]!)) {
        cut = i;
        break;
      }
    }
    // No whitespace in the window: hard cut a single giant token.
    if (cut <= 0) cut = pageChars;
    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks.map((chunk, i) => makePage(i, wrapLongLines(chunk)));
}

const baseHref = (href: string): string => href.split('#')[0] ?? href;

function flattenToc(items: TOCItem[] | undefined, out: TOCItem[] = []): TOCItem[] {
  for (const item of items ?? []) {
    out.push(item);
    if (item.subitems?.length) flattenToc(item.subitems, out);
  }
  return out;
}

/** Map section index to chapter label for sections a TOC entry points at. */
function chapterStarts(bookDoc: BookDoc, fixedLayout: boolean): Map<number, string> {
  const starts = new Map<number, string>();
  const toc = flattenToc(bookDoc.toc);
  if (!toc.length) return starts;
  const byHref = new Map<string, number>();
  bookDoc.sections.forEach((section, i) => {
    if (section.id !== undefined && section.id !== null) byHref.set(String(section.id), i);
    if (section.href) byHref.set(baseHref(section.href), i);
  });
  for (const item of toc) {
    let sectionIndex = item.href ? byHref.get(baseHref(item.href)) : undefined;
    if (sectionIndex === undefined && fixedLayout && typeof item.index === 'number') {
      sectionIndex = item.index;
    }
    // First TOC entry for a section wins (the chapter, not its sub-headings).
    if (sectionIndex !== undefined && !starts.has(sectionIndex)) {
      starts.set(sectionIndex, item.label);
    }
  }
  return starts;
}

/**
 * Extract the book's text as pages. Sections marked `linear="no"` are skipped.
 * A section without its own TOC entry inherits the chapter of the closest
 * preceding section that has one; before any TOC entry the chapter is ''.
 */
export async function extractBookPages(
  bookDoc: BookDoc,
  fixedLayout: boolean,
): Promise<BookPage[]> {
  const sections = bookDoc.sections || [];
  const starts = chapterStarts(bookDoc, fixedLayout);
  const pages: BookPage[] = [];
  let chapter = '';

  for (let i = 0; i < sections.length; i++) {
    const section = sections[i]!;
    if (section.linear === 'no') continue;
    chapter = starts.get(i) ?? chapter;
    let text = '';
    try {
      const doc = await section.createDocument();
      text = normalizeText(extractTextFromDocument(doc));
    } catch (e) {
      console.warn(`claudeCode: failed to extract section ${i}`, e);
    }
    pages.push(
      ...splitSectionIntoPages(text, {
        sectionIndex: i,
        startIndex: pages.length,
        chapter,
        fixedLayout,
      }),
    );
  }
  return pages;
}

export const pageMarker = (page: BookPage): string =>
  `=== Page ${page.label} | ${page.chapter} ===`;

export function formatBookTxt(pages: BookPage[]): string {
  return pages.map((page) => `${pageMarker(page)}\n${page.text}`).join('\n\n');
}

/** Books whose pages stay cached; the panel remounts often, books change rarely. */
const MAX_CACHED_BOOKS = 3;
const pagesCache = new Map<string, Promise<BookPage[]>>();
const preparedBooks = new Map<string, Promise<void>>();

/**
 * Extract a book's pages and write its book.txt once per app session. The
 * notebook unmounts the panel whenever it is hidden or the tab changes, so
 * this keeps that from re-reading the whole book. A failed extraction or
 * prepare is forgotten and retried on the next call; a failed prepare is only
 * logged, since the pages still serve the context window.
 */
export function loadBookPagesOnce(
  bookHash: string,
  extract: () => Promise<BookPage[]>,
  prepare: (pages: BookPage[]) => Promise<void>,
): Promise<BookPage[]> {
  let pages = pagesCache.get(bookHash);
  if (!pages) {
    pages = extract().catch((e) => {
      pagesCache.delete(bookHash);
      throw e;
    });
    pagesCache.set(bookHash, pages);
    while (pagesCache.size > MAX_CACHED_BOOKS) {
      pagesCache.delete(pagesCache.keys().next().value!);
    }
  }
  return pages.then(async (result) => {
    let prepared = preparedBooks.get(bookHash);
    if (!prepared) {
      prepared = prepare(result).catch((e) => {
        preparedBooks.delete(bookHash);
        throw e;
      });
      preparedBooks.set(bookHash, prepared);
    }
    try {
      await prepared;
    } catch (e) {
      console.warn('claudeCode: failed to prepare book', e);
    }
    return result;
  });
}
