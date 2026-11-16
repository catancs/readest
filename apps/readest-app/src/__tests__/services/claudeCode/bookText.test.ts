import { describe, expect, it, vi } from 'vitest';
import type { BookDoc } from '@/libs/document';
import {
  extractBookPages,
  formatBookTxt,
  loadBookPagesOnce,
  MAX_LINE_CHARS,
  splitSectionIntoPages,
} from '@/services/claudeCode/bookText';
import type { BookPage } from '@/services/claudeCode/types';

// 'word ' x 640 is exactly 3200 chars of whole words.
const words = (count: number): string => 'word '.repeat(count);

const page = (index: number, text: string, chapter = 'Ch 1'): BookPage => ({
  index,
  sectionIndex: 0,
  label: String(index + 1),
  chapter,
  text,
});

describe('splitSectionIntoPages', () => {
  it('returns exactly one page for fixed layout regardless of length', () => {
    const pages = splitSectionIntoPages('x'.repeat(5000), {
      sectionIndex: 3,
      startIndex: 3,
      chapter: 'Intro',
      fixedLayout: true,
    });
    expect(pages).toHaveLength(1);
    expect({ ...pages[0], text: pages[0]!.text.replace(/\n/g, '') }).toEqual({
      index: 3,
      sectionIndex: 3,
      label: '4',
      chapter: 'Intro',
      text: 'x'.repeat(5000),
    });
  });

  it('returns one page for an empty fixed-layout section so page numbers stay aligned', () => {
    const pages = splitSectionIntoPages('', {
      sectionIndex: 0,
      startIndex: 0,
      chapter: '',
      fixedLayout: true,
    });
    expect(pages).toHaveLength(1);
    expect(pages[0]!.text).toBe('');
  });

  it('splits reflowable text into pages of at most 1500 chars at whitespace', () => {
    const text = words(640);
    expect(text).toHaveLength(3200);
    const pages = splitSectionIntoPages(text, {
      sectionIndex: 2,
      startIndex: 10,
      chapter: 'Ch 2',
      fixedLayout: false,
    });
    expect(pages).toHaveLength(3);
    expect(pages.map((p) => p.index)).toEqual([10, 11, 12]);
    expect(pages.map((p) => p.label)).toEqual(['11', '12', '13']);
    for (const p of pages) {
      expect(p.sectionIndex).toBe(2);
      expect(p.chapter).toBe('Ch 2');
      expect(p.text.length).toBeLessThanOrEqual(1500);
      // Split at whitespace: every page is made of whole words.
      expect(p.text.split(/\s/).every((w) => w === 'word')).toBe(true);
    }
    expect(pages.map((p) => p.text.replace(/\n/g, ' ')).join(' ')).toBe(text.trim());
  });

  it('returns no pages for an empty reflowable section', () => {
    expect(
      splitSectionIntoPages('   ', {
        sectionIndex: 0,
        startIndex: 0,
        chapter: '',
        fixedLayout: false,
      }),
    ).toEqual([]);
  });
});

describe('formatBookTxt', () => {
  it('keeps every line within the cap for a dense 9000-char fixed-layout page', () => {
    const pages = splitSectionIntoPages('word '.repeat(1800), {
      sectionIndex: 0,
      startIndex: 0,
      chapter: 'Ch 1',
      fixedLayout: true,
    });
    expect(pages).toHaveLength(1);
    const lines = formatBookTxt(pages).split('\n');
    expect(lines.length).toBeGreaterThan(9);
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(MAX_LINE_CHARS);
    expect(pages[0]!.text.replace(/\s+/g, ' ')).toBe('word '.repeat(1800).trim());
  });

  it('hard-wraps a line with no whitespace at the cap', () => {
    const [p] = splitSectionIntoPages('x'.repeat(2500), {
      sectionIndex: 0,
      startIndex: 0,
      chapter: '',
      fixedLayout: true,
    });
    expect(p!.text.split('\n').map((l) => l.length)).toEqual([1000, 1000, 500]);
  });

  it('writes a marker line before each page with a blank line between', () => {
    expect(formatBookTxt([page(0, 'A'), page(1, 'B')])).toBe(
      '=== Page 1 | Ch 1 ===\nA\n\n=== Page 2 | Ch 1 ===\nB',
    );
  });
});

describe('extractBookPages', () => {
  const makeDoc = (html: string) => async () =>
    new DOMParser().parseFromString(`<html><body>${html}</body></html>`, 'text/html');

  it('extracts normalised text per section with chapter titles from the toc', async () => {
    const bookDoc = {
      sections: [
        {
          id: 'ch1.xhtml',
          linear: 'yes',
          createDocument: makeDoc('<p>Hello   \t big  \n\n\n\n  world</p>'),
        },
        { id: 'cover.xhtml', linear: 'no', createDocument: makeDoc('<p>Cover</p>') },
        { id: 'ch1b.xhtml', linear: 'yes', createDocument: makeDoc('<p>More of one</p>') },
        { id: 'ch2.xhtml', linear: 'yes', createDocument: makeDoc('<p>Second</p>') },
      ],
      toc: [
        { id: 0, label: 'One', href: 'ch1.xhtml#start', index: 0 },
        { id: 1, label: 'Two', href: 'ch2.xhtml', index: 0 },
      ],
    } as unknown as BookDoc;

    const pages = await extractBookPages(bookDoc, false);
    expect(pages).toEqual([
      { index: 0, sectionIndex: 0, label: '1', chapter: 'One', text: 'Hello big\n\nworld' },
      { index: 1, sectionIndex: 2, label: '2', chapter: 'One', text: 'More of one' },
      { index: 2, sectionIndex: 3, label: '3', chapter: 'Two', text: 'Second' },
    ]);
  });

  it('keeps one page per section for fixed layout even when a section fails', async () => {
    const bookDoc = {
      sections: [
        { id: 0, linear: '', createDocument: makeDoc('<span>Page one</span>') },
        {
          id: 1,
          linear: '',
          createDocument: async () => {
            throw new Error('boom');
          },
        },
        { id: 2, linear: '', createDocument: makeDoc('<span>Page three</span>') },
      ],
    } as unknown as BookDoc;

    const pages = await extractBookPages(bookDoc, true);
    expect(pages.map((p) => [p.index, p.sectionIndex, p.chapter, p.text])).toEqual([
      [0, 0, '', 'Page one'],
      [1, 1, '', ''],
      [2, 2, '', 'Page three'],
    ]);
  });
});

describe('loadBookPagesOnce', () => {
  const page: BookPage = { index: 0, sectionIndex: 0, label: '1', chapter: 'C', text: 't' };

  it('extracts and prepares a book once across mounts', async () => {
    const extract = vi.fn(async () => [page]);
    const prepare = vi.fn(async () => {});
    const first = await loadBookPagesOnce('cache-a', extract, prepare);
    const second = await loadBookPagesOnce('cache-a', extract, prepare);
    expect(first).toEqual([page]);
    expect(second).toBe(first);
    expect(extract).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledWith([page]);
  });

  it('keeps books apart', async () => {
    const extract = vi.fn(async () => [page]);
    await loadBookPagesOnce('cache-b', extract, async () => {});
    await loadBookPagesOnce('cache-c', extract, async () => {});
    expect(extract).toHaveBeenCalledTimes(2);
  });

  it('retries a failed extraction on the next call', async () => {
    const extract = vi
      .fn<() => Promise<BookPage[]>>()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce([page]);
    await expect(loadBookPagesOnce('cache-d', extract, async () => {})).rejects.toThrow('boom');
    expect(await loadBookPagesOnce('cache-d', extract, async () => {})).toEqual([page]);
    expect(extract).toHaveBeenCalledTimes(2);
  });

  it('still returns pages when prepare fails, and retries prepare next time', async () => {
    const extract = vi.fn(async () => [page]);
    const prepare = vi
      .fn<(pages: BookPage[]) => Promise<void>>()
      .mockRejectedValueOnce(new Error('disk'))
      .mockResolvedValueOnce(undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await loadBookPagesOnce('cache-e', extract, prepare)).toEqual([page]);
    expect(await loadBookPagesOnce('cache-e', extract, prepare)).toEqual([page]);
    await loadBookPagesOnce('cache-e', extract, prepare);
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(extract).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
