import { describe, expect, it } from 'vitest';
import { MAX_NOTE_CONTEXT_CHARS, MOCK_FACTS } from '../../shared/ai';
import { GAP_MARKER, chunkNote, extraExcerpts, retrieveChunks, tokenize, windowNote } from '../../server/ai/context';

const filler = (i: number) =>
  `Paragraph ${i} talks about gardening chores, compost, seedlings and the weekly watering plan for tomato beds.`;

function bigNote(n: number, at: number, fact: string): string {
  const paras: string[] = [];
  for (let i = 0; i < n; i++) paras.push(i === at ? `Some context first. ${fact} More context after.` : filler(i));
  return paras.join('\n\n');
}

describe('chunkNote', () => {
  it('returns [] for empty text', () => {
    expect(chunkNote('')).toEqual([]);
  });

  it('keeps whole blocks, respects the size cap and maps offsets back', () => {
    const text = bigNote(50, 20, MOCK_FACTS[1].example);
    const chunks = chunkNote(text, 500);
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) {
      expect(c.text.length).toBeLessThanOrEqual(500);
      expect(text.slice(c.start, c.start + c.text.length)).toBe(c.text);
    }
    // Every paragraph is covered by exactly one chunk.
    const joined = chunks.map((c) => c.text).join('\n\n');
    expect(joined).toBe(text);
    expect(chunks.map((c) => c.index)).toEqual(chunks.map((_, i) => i));
  });

  it('splits a single huge block at sentence boundaries', () => {
    const block = Array.from({ length: 80 }, (_, i) => `Sentence number ${i} is here.`).join(' ');
    const chunks = chunkNote(block, 300);
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) {
      expect(c.text.length).toBeLessThanOrEqual(300);
      expect(c.text.trim().endsWith('.')).toBe(true);
      expect(block.slice(c.start, c.start + c.text.length)).toBe(c.text);
    }
  });
});

describe('retrieveChunks', () => {
  it('finds the middle fact in a 600-paragraph note', () => {
    const fact = MOCK_FACTS[0].example;
    const text = bigNote(600, 300, fact);
    expect(text.length).toBeGreaterThan(MAX_NOTE_CONTEXT_CHARS);
    const hits = retrieveChunks(text, 'Is the great wall really visible from the moon?', 8);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].text).toContain(fact);
  });

  it('ranks in any script and returns nothing for an empty query', () => {
    const text = ['Uno dos tres.', MOCK_FACTS[5].example, 'Cuatro cinco seis.'].join('\n\n');
    expect(retrieveChunks(text, 'sol tierra', 2)[0].text).toContain('El Sol');
    expect(retrieveChunks(text, '   ', 3)).toEqual([]);
    expect(retrieveChunks(text, 'the and of', 3)).toEqual([]);
  });

  it('tokenizes with stopwords removed and plural folding', () => {
    expect(tokenize('The walls of the Moons')).toEqual(['wall', 'moon']);
  });
});

describe('windowNote', () => {
  it('returns short notes unchanged', () => {
    expect(windowNote('Hello there.', 'Hello')).toBe('Hello there.');
  });

  it('keeps the head and a window around the target in a long note', () => {
    const fact = MOCK_FACTS[2].example;
    const text = bigNote(600, 420, fact);
    const w = windowNote(text, fact);
    expect(w.length).toBeLessThanOrEqual(MAX_NOTE_CONTEXT_CHARS);
    expect(w).toContain(fact);
    expect(w.startsWith(filler(0))).toBe(true);
    expect(w).toContain(GAP_MARKER);
    // The window holds the neighbours of the target paragraph.
    expect(w).toContain(filler(419));
    expect(w).toContain(filler(421));
  });

  it('honours a custom max and windows near the start without a leading gap', () => {
    const text = bigNote(200, 3, MOCK_FACTS[3].example);
    const w = windowNote(text, MOCK_FACTS[3].example, 3000);
    expect(w.length).toBeLessThanOrEqual(3000);
    expect(w).toContain(MOCK_FACTS[3].example);
    expect(w.startsWith(filler(0))).toBe(true);
  });

  it('falls back to relevant chunks when the focus is not in the text', () => {
    const fact = MOCK_FACTS[4].example;
    const text = bigNote(600, 500, fact);
    const w = windowNote(text, 'lightning strikes towers twice');
    expect(w.length).toBeLessThanOrEqual(MAX_NOTE_CONTEXT_CHARS);
    expect(w).toContain(fact);
  });
});

describe('extraExcerpts', () => {
  it('adds relevant chunks the window left out, and none already shown', () => {
    const fact = MOCK_FACTS[0].example;
    const text = bigNote(600, 550, fact);
    const target = filler(100);
    const w = windowNote(text, target);
    expect(w).not.toContain(fact);
    const ex = extraExcerpts(text, 'great wall moon', w);
    expect(ex.length).toBeGreaterThan(0);
    expect(ex[0].text).toContain(fact);
    expect(extraExcerpts(text, filler(100), text)).toEqual([]);
  });
});
