import { pageMarker } from './bookText';
import type { BookPage } from './types';

export const DEFAULT_CONTEXT_MAX_CHARS = 8000;
const SELECTION_PREFIX_CHARS = 60;
const ELLIPSIS = '[...]';

/**
 * Find `needle` in `text` ignoring whitespace differences (runs collapse to a
 * single space on both sides). Returns the raw [start, end) range in `text`.
 */
function locate(text: string, needle: string): { start: number; end: number } | null {
  const target = needle.replace(/\s+/g, ' ').trim();
  if (!target) return null;
  const direct = text.indexOf(target);
  if (direct >= 0) return { start: direct, end: direct + target.length };

  // Build the collapsed text alongside a map from collapsed to raw offsets.
  let collapsed = '';
  const rawAt: number[] = [];
  let inSpace = false;
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i]!)) {
      if (!inSpace) {
        collapsed += ' ';
        rawAt.push(i);
      }
      inSpace = true;
    } else {
      collapsed += text[i];
      rawAt.push(i);
      inSpace = false;
    }
  }
  const at = collapsed.indexOf(target);
  if (at < 0) return null;
  return { start: rawAt[at]!, end: rawAt[at + target.length - 1]! + 1 };
}

/**
 * How far (0..1) through its section's text `range` starts, for mapping the
 * reader's position in a reflowable chapter onto book.txt pages. Undefined
 * when the range or its document has no text to measure.
 */
export function sectionFractionOfRange(range: Range | null | undefined): number | undefined {
  try {
    const body = range?.startContainer.ownerDocument?.body;
    const total = body?.textContent?.length ?? 0;
    if (!range || !body || !total) return undefined;
    const before = body.ownerDocument.createRange();
    before.setStart(body, 0);
    before.setEnd(range.startContainer, range.startOffset);
    return Math.min(1, before.toString().length / total);
  } catch {
    return undefined;
  }
}

/** The section page holding `fraction` of the section's text, weighted by page length. */
function pageAtFraction(inSection: BookPage[], fraction: number): BookPage {
  const total = inSection.reduce((n, p) => n + p.text.length, 0);
  const target = Math.min(1, Math.max(0, fraction)) * total;
  let seen = 0;
  for (const page of inSection) {
    seen += page.text.length;
    if (target < seen) return page;
  }
  return inSection[inSection.length - 1]!;
}

/**
 * Pick the page the reader is on: the page of `sectionIndex` containing the
 * selection (whitespace-insensitive, falling back to the selection's leading
 * text for selections that cross a page split), else the page at
 * `sectionFraction` (the reading position within a reflowable chapter), else
 * the section's first page. Returns the page's `index`, or 0 when the section
 * has no pages. Never throws.
 */
export function findAnchorPage(
  pages: BookPage[],
  sectionIndex: number,
  selectedText?: string,
  sectionFraction?: number,
): number {
  const inSection = pages.filter((p) => p.sectionIndex === sectionIndex);
  if (!inSection.length) return 0;
  const selection = selectedText?.replace(/\s+/g, ' ').trim() ?? '';
  if (selection) {
    const hit = inSection.find((p) => locate(p.text, selection));
    if (hit) return hit.index;
    if (selection.length > SELECTION_PREFIX_CHARS) {
      const prefix = selection.slice(0, SELECTION_PREFIX_CHARS);
      const prefixHit = inSection.find((p) => locate(p.text, prefix));
      if (prefixHit) return prefixHit.index;
    }
  }
  if (sectionFraction !== undefined && Number.isFinite(sectionFraction)) {
    return pageAtFraction(inSection, sectionFraction).index;
  }
  return inSection[0]!.index;
}

/** Cut `text` to about `budget` chars centred on the selection, keeping the selection whole. */
function truncateAround(text: string, budget: number, selectedText?: string): string {
  if (text.length <= budget) return text;
  const range = selectedText ? locate(text, selectedText) : null;
  const room = Math.max(0, budget - 2 * (ELLIPSIS.length + 1));
  let start: number;
  let end: number;
  if (range) {
    const selLen = range.end - range.start;
    const pad = Math.max(0, Math.floor((room - selLen) / 2));
    start = Math.max(0, range.start - pad);
    end = Math.min(text.length, Math.max(range.end, start + Math.max(room, selLen)));
    // Re-centre when the window hit the end of the page.
    start = Math.max(0, Math.min(start, end - Math.max(room, selLen)));
  } else {
    start = 0;
    end = room;
  }
  return `${start > 0 ? `${ELLIPSIS} ` : ''}${text.slice(start, end)}${end < text.length ? ` ${ELLIPSIS}` : ''}`;
}

const renderPage = (page: BookPage, text = page.text): string => `${pageMarker(page)}\n${text}`;

/**
 * Build the context sent with a question: the anchor page plus one page on
 * each side, skipping pages already sent in this session. When the pages
 * exceed `maxChars`, the after page is dropped first, then the before page,
 * then the anchor page is truncated around the selection. Dropped pages are
 * not reported as sent, so they can go out on a later turn.
 */
export function buildContextBlock(args: {
  pages: BookPage[];
  anchor: number;
  sentPages: number[];
  header: string;
  selectedText?: string;
  maxChars?: number;
}): { block: string; newlySent: number[] } {
  const { pages, anchor, sentPages, header, selectedText } = args;
  const maxChars = args.maxChars ?? DEFAULT_CONTEXT_MAX_CHARS;
  const sent = new Set(sentPages);
  const byIndex = new Map(pages.map((p) => [p.index, p]));
  const pick = (i: number) => (sent.has(i) ? undefined : byIndex.get(i));

  let before = pick(anchor - 1);
  const anchorPage = pick(anchor);
  let after = pick(anchor + 1);

  const total = () =>
    [before, anchorPage, after]
      .filter((p): p is BookPage => !!p)
      .reduce((sum, p, _i, arr) => sum + renderPage(p).length + (arr.length > 1 ? 2 : 0), 0);

  if (total() > maxChars) after = undefined;
  if (total() > maxChars) before = undefined;

  const rendered: string[] = [];
  const newlySent: number[] = [];
  if (before) {
    rendered.push(renderPage(before));
    newlySent.push(before.index);
  }
  if (anchorPage) {
    const used = rendered.reduce((sum, r) => sum + r.length + 2, 0);
    const budget = maxChars - used - pageMarker(anchorPage).length - 1;
    rendered.push(renderPage(anchorPage, truncateAround(anchorPage.text, budget, selectedText)));
    newlySent.push(anchorPage.index);
  }
  if (after) {
    rendered.push(renderPage(after));
    newlySent.push(after.index);
  }

  const parts = [header, ...rendered];
  const selection = selectedText?.trim();
  if (selection) parts.push(`<<<SELECTED>>>\n${selection}\n<<<END>>>`);
  return { block: parts.filter(Boolean).join('\n\n'), newlySent };
}
