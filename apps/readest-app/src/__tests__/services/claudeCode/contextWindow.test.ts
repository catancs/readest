import { describe, expect, it } from 'vitest';
import {
  buildContextBlock,
  findAnchorPage,
  sectionFractionOfRange,
} from '@/services/claudeCode/contextWindow';
import { splitSectionIntoPages } from '@/services/claudeCode/bookText';
import type { BookPage } from '@/services/claudeCode/types';

const mk = (index: number, sectionIndex: number, text: string): BookPage => ({
  index,
  sectionIndex,
  label: String(index + 1),
  chapter: 'Ch',
  text,
});

const filler = (tag: string, chars: number): string => {
  let out = '';
  while (out.length < chars) out += `${tag} `;
  return out.slice(0, chars);
};

describe('findAnchorPage', () => {
  const pages = [
    mk(0, 0, 'intro text'),
    mk(1, 1, 'first page of section one'),
    mk(2, 1, 'here is foo\n  bar in the middle'),
    mk(3, 2, 'other'),
  ];

  it('matches the selection after collapsing whitespace on both sides', () => {
    expect(findAnchorPage(pages, 1, 'foo bar')).toBe(2);
    expect(findAnchorPage(pages, 1, '  foo\n\tbar ')).toBe(2);
  });

  it('falls back to the first page of the section when the selection is not found', () => {
    expect(findAnchorPage(pages, 1, 'not anywhere')).toBe(1);
    expect(findAnchorPage(pages, 1)).toBe(1);
    expect(findAnchorPage(pages, 1, '')).toBe(1);
  });

  it('matches a selection that spans a page split by its leading text', () => {
    const split = [mk(0, 0, 'aaa bbb ccc the selection starts'), mk(1, 0, 'and ends here ddd')];
    expect(findAnchorPage(split, 0, 'the selection starts and ends here')).toBe(0);
  });

  it('matches a selection spanning a wrapped line break in a dense page', () => {
    const [dense] = splitSectionIntoPages(
      `${'word '.repeat(198)}alpha beta gamma ${'word '.repeat(400)}`,
      {
        sectionIndex: 3,
        startIndex: 7,
        chapter: '',
        fixedLayout: true,
      },
    );
    // The wrap lands inside the selection.
    expect(dense!.text).not.toContain('alpha beta gamma');
    const wrapped = [mk(6, 3, 'previous'), dense!];
    wrapped[0]!.sectionIndex = 2;
    expect(findAnchorPage(wrapped, 3, 'alpha beta gamma')).toBe(7);
    const { block } = buildContextBlock({
      pages: wrapped,
      anchor: 7,
      sentPages: [],
      header: 'h',
      selectedText: 'alpha beta gamma',
      maxChars: 600,
    });
    const body = block.slice(block.indexOf('=== Page 8'), block.indexOf('<<<SELECTED>>>'));
    expect(body.replace(/\s+/g, ' ')).toContain('alpha beta gamma');
  });

  it('without a selection match, picks the page at the reading fraction of the section', () => {
    const chapter = [
      mk(0, 0, 'intro'),
      mk(1, 1, filler('a', 1500)),
      mk(2, 1, filler('b', 1500)),
      mk(3, 1, filler('c', 1500)),
      mk(4, 1, filler('d', 500)),
      mk(5, 2, 'next'),
    ];
    expect(findAnchorPage(chapter, 1, undefined, 0)).toBe(1);
    expect(findAnchorPage(chapter, 1, undefined, 0.5)).toBe(2);
    expect(findAnchorPage(chapter, 1, 'not anywhere', 0.8)).toBe(3);
    expect(findAnchorPage(chapter, 1, undefined, 0.99)).toBe(4);
    expect(findAnchorPage(chapter, 1, undefined, 1)).toBe(4);
    expect(findAnchorPage(chapter, 1, undefined, Number.NaN)).toBe(1);
    // A selection match still wins.
    expect(findAnchorPage(chapter, 1, 'c c c', 0)).toBe(3);
  });

  it('returns 0 for an unknown section', () => {
    expect(findAnchorPage(pages, 42, 'foo bar')).toBe(0);
    expect(findAnchorPage([], 0, 'foo')).toBe(0);
  });
});

describe('buildContextBlock', () => {
  const header = 'Book: Test | Author: Someone';
  const selectedText = 'the chosen words';
  const pages = Array.from({ length: 10 }, (_, i) =>
    mk(i, i, `${filler(`p${i}`, 980)} ${i === 5 ? selectedText : 'tail'}`.slice(0, 1000)),
  );

  it('sends the anchor page and its neighbours on the first turn', () => {
    const { block, newlySent } = buildContextBlock({
      pages,
      anchor: 5,
      sentPages: [],
      header,
      selectedText,
    });
    expect(block.startsWith(header)).toBe(true);
    for (const i of [4, 5, 6]) {
      expect(block).toContain(`=== Page ${i + 1} | Ch ===\n${pages[i]!.text}`);
    }
    expect(block).not.toContain('=== Page 4 |');
    expect(block).not.toContain('=== Page 8 |');
    expect(block).toContain(`<<<SELECTED>>>\n${selectedText}\n<<<END>>>`);
    expect(newlySent).toEqual([4, 5, 6]);
  });

  it('sends only the header and selection when the pages were already sent', () => {
    const { block, newlySent } = buildContextBlock({
      pages,
      anchor: 5,
      sentPages: [4, 5, 6],
      header,
      selectedText,
    });
    expect(block).toBe(`${header}\n\n<<<SELECTED>>>\n${selectedText}\n<<<END>>>`);
    expect(newlySent).toEqual([]);
  });

  it('adds only unsent pages when the reader moved on', () => {
    const { block, newlySent } = buildContextBlock({
      pages,
      anchor: 7,
      sentPages: [4, 5, 6],
      header,
    });
    expect(block).not.toContain('=== Page 7 |');
    expect(block).toContain('=== Page 8 | Ch ===');
    expect(block).toContain('=== Page 9 | Ch ===');
    expect(newlySent).toEqual([7, 8]);
  });

  it('caps a very long anchor page, dropping neighbours and keeping the selection', () => {
    const long = `${filler('a', 5000)} ${selectedText} ${filler('b', 4000)}`.slice(0, 9000);
    expect(long).toContain(selectedText);
    const capPages = [mk(0, 0, filler('x', 1000)), mk(1, 1, long), mk(2, 2, filler('y', 1000))];
    const { block, newlySent } = buildContextBlock({
      pages: capPages,
      anchor: 1,
      sentPages: [],
      header,
      selectedText,
    });
    expect(block.length).toBeLessThanOrEqual(8000 + header.length + 200);
    expect(block).not.toContain('=== Page 1 |');
    expect(block).not.toContain('=== Page 3 |');
    expect(block).toContain('=== Page 2 | Ch ===');
    const pageBody = block.slice(block.indexOf('=== Page 2'), block.indexOf('<<<SELECTED>>>'));
    expect(pageBody).toContain(selectedText);
    expect(block).toContain(`<<<SELECTED>>>\n${selectedText}\n<<<END>>>`);
    expect(newlySent).toEqual([1]);
  });

  it('drops the after neighbour before the before neighbour when over the cap', () => {
    const capPages = [
      mk(0, 0, filler('x', 3000)),
      mk(1, 1, filler('m', 3000)),
      mk(2, 2, filler('y', 3000)),
    ];
    const { block, newlySent } = buildContextBlock({
      pages: capPages,
      anchor: 1,
      sentPages: [],
      header,
    });
    expect(newlySent).toEqual([0, 1]);
    expect(block).toContain('=== Page 1 | Ch ===');
    expect(block).not.toContain('=== Page 3 |');
  });
});

describe('sectionFractionOfRange', () => {
  it('measures how far through the section text a range starts', () => {
    const doc = document.implementation.createHTMLDocument('t');
    doc.body.innerHTML = '<p>aaaaaaaaaa</p><p id="x">bbbbbbbbbb</p>';
    const range = doc.createRange();
    range.setStart(doc.getElementById('x')!.firstChild!, 5);
    expect(sectionFractionOfRange(range)).toBeCloseTo(0.75);
  });

  it('is undefined without a usable range', () => {
    expect(sectionFractionOfRange(undefined)).toBeUndefined();
    const doc = document.implementation.createHTMLDocument('t');
    expect(sectionFractionOfRange(doc.createRange())).toBeUndefined();
  });
});
