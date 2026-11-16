import { describe, expect, it } from 'vitest';
import {
  buildCompanionSystemPrompt,
  buildContextHeader,
  buildNotesPrompt,
  formatNotesSection,
  notesFileHeader,
  pageRangeOf,
  sanitizeFileName,
} from '@/services/claudeCode/prompts';

describe('buildCompanionSystemPrompt', () => {
  it('includes title, author, book.txt and no em dash', () => {
    const p = buildCompanionSystemPrompt('Dune', 'Frank Herbert');
    expect(p).toContain('The user is reading "Dune" by Frank Herbert.');
    expect(p).toContain('book.txt');
    expect(p).toContain('=== Page 12 | Chapter ===');
    expect(p).not.toContain('—');
  });

  it('omits the author part when empty', () => {
    const p = buildCompanionSystemPrompt('Dune', '');
    expect(p).toContain('The user is reading "Dune".');
    expect(p).not.toContain(' by ');
  });
});

describe('buildContextHeader', () => {
  it('builds a full header', () => {
    expect(
      buildContextHeader({
        title: 'Dune',
        author: 'Frank Herbert',
        chapter: 'Book One',
        pageLabel: '12',
      }),
    ).toBe('[Reading "Dune" by Frank Herbert, Book One, page 12]');
  });

  it('omits empty author and chapter', () => {
    expect(buildContextHeader({ title: 'Dune', author: '', chapter: '', pageLabel: '3' })).toBe(
      '[Reading "Dune", page 3]',
    );
  });
});

describe('buildNotesPrompt', () => {
  const p = buildNotesPrompt({
    title: 'Dune',
    author: 'Frank Herbert',
    pageRange: 'pp. 5-10',
    transcript: [
      { role: 'user', content: 'What is the spice?' },
      { role: 'assistant', content: 'Melange is a drug.' },
      { role: 'user', content: 'Who controls it?' },
    ],
  });

  it('contains the STE rules and output shape', () => {
    expect(p.startsWith('You turn a reading conversation into concise study notes.')).toBe(true);
    expect(p).toContain('20 words');
    expect(p).toContain('25 words');
    expect(p).toContain('Key concepts');
    expect(p).toContain('Explanations');
    expect(p).toContain('Open questions');
    expect(p).toContain('Do not use em dashes.');
    expect(p).not.toContain('—');
  });

  it('contains metadata and each transcript turn in order', () => {
    expect(p).toContain('Dune');
    expect(p).toContain('pp. 5-10');
    const a = p.indexOf('User: What is the spice?');
    const b = p.indexOf('Claude: Melange is a drug.');
    const c = p.indexOf('User: Who controls it?');
    expect(a).toBeGreaterThan(p.indexOf('Do not use em dashes.'));
    expect(b).toBeGreaterThan(a);
    expect(c).toBeGreaterThan(b);
  });
});

describe('notes file formatting', () => {
  it('builds the file header', () => {
    expect(notesFileHeader({ title: 'Dune', author: 'Frank Herbert', created: '2026-11-16' })).toBe(
      '---\ntitle: "Dune"\nauthor: "Frank Herbert"\ntags: [reading-notes]\ncreated: 2026-11-16\n---\n\n# Dune\n\n',
    );
  });

  it('escapes quotes in frontmatter values', () => {
    expect(notesFileHeader({ title: 'Say "hi"', author: '', created: 'd' })).toContain(
      'title: "Say \\"hi\\""\n',
    );
  });

  it('formats a section', () => {
    expect(formatNotesSection('2026-11-16', 'pp. 5-10', 'x\n')).toBe(
      '## 2026-11-16 (pp. 5-10)\n\nx\n\n',
    );
  });

  it('omits parentheses when page range is empty', () => {
    expect(formatNotesSection('2026-11-16', '', '  x  ')).toBe('## 2026-11-16\n\nx\n\n');
  });
});

describe('sanitizeFileName', () => {
  it('strips forbidden characters and collapses spaces', () => {
    expect(sanitizeFileName('a/b: c?')).toBe('ab c');
  });

  it('drops leading dots so the notes file is never hidden', () => {
    expect(sanitizeFileName('...And Then There Were None')).toBe('And Then There Were None');
    expect(sanitizeFileName('.')).toBe('Untitled');
  });

  it('falls back to Untitled', () => {
    expect(sanitizeFileName(' /:* ')).toBe('Untitled');
  });

  it('caps length at 120', () => {
    expect(sanitizeFileName('x'.repeat(200))).toHaveLength(120);
  });
});

describe('pageRangeOf', () => {
  it('handles empty, single and multiple pages', () => {
    expect(pageRangeOf([])).toBe('');
    expect(pageRangeOf([4])).toBe('p. 5');
    expect(pageRangeOf([4, 5, 9])).toBe('pp. 5-10');
    expect(pageRangeOf([9, 4])).toBe('pp. 5-10');
    expect(pageRangeOf([4, 4])).toBe('p. 5');
  });
});
