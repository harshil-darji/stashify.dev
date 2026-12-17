// OWNER: S07 anchoring-margin (planner seed; extend).
import { describe, it, expect } from 'vitest';
import { findQuote, findQuoteIn, normalizeQuote, normalizeWithMap, splitSentences, occurrenceAt } from '../../shared/anchor';
import { findInvocations, AI_CALL_NAME } from '../../shared/brand';

describe('anchor', () => {
  it('normalises whitespace and curly quotes', () => {
    expect(normalizeQuote('  It\u2019s   a\u00A0test\n ')).toBe("It's a test");
  });

  it('finds a quote despite whitespace differences and maps to original offsets', () => {
    const blocks = ['First block.', 'The  Great Wall   is here. Another sentence.'];
    const m = findQuote(blocks, 'The Great Wall is here.');
    expect(m).not.toBeNull();
    expect(m!.blockIndex).toBe(1);
    expect(blocks[1].slice(m!.start, m!.end)).toBe('The  Great Wall   is here.');
  });

  it('prefers the hinted block and occurrence', () => {
    const blocks = ['Same thing.', 'Same thing. Same thing.'];
    const m = findQuote(blocks, 'Same thing.', { blockIndex: 1, occurrence: 1 });
    expect(m).toEqual({ blockIndex: 1, start: 12, end: 23, occurrence: 1 });
    expect(occurrenceAt(blocks[1], 'Same thing.', 12)).toBe(1);
  });

  it('returns null when the quote is gone', () => {
    expect(findQuote(['Rewritten entirely.'], 'The original sentence.')).toBeNull();
  });

  it('splits sentences without breaking abbreviations or decimals', () => {
    const s = splitSentences('Pi is 3.14, e.g. roughly. Is it? Yes!');
    expect(s.map((x) => x.text)).toEqual(['Pi is 3.14, e.g. roughly.', 'Is it?', 'Yes!']);
  });

  it('finds invocations of the AI by name', () => {
    const inv = findInvocations(`I am stuck here. ${AI_CALL_NAME}, what am I missing? More text.`);
    expect(inv).toEqual([{ sentence: `${AI_CALL_NAME}, what am I missing?`, request: 'what am I missing?' }]);
  });
});

describe('anchor: ambiguity, nearest match and detach', () => {
  it('normalises dashes, thin spaces and NFC forms', () => {
    expect(normalizeQuote('a\u2014b\u2009c \u201Cq\u201D')).toBe('a-b c "q"');
    // "é" as e + combining acute vs precomposed
    expect(normalizeQuote('caf\u0065\u0301')).toBe(normalizeQuote('caf\u00E9'));
  });

  it('matches across line breaks and NBSP inside the block', () => {
    const blocks = ['Line one\nand\u00A0line two. Tail.'];
    const m = findQuote(blocks, 'Line one and line two.');
    expect(m).not.toBeNull();
    expect(blocks[0].slice(m!.start, m!.end)).toBe('Line one\nand\u00A0line two.');
  });

  it('clamps a stale occurrence to the nearest one still in the hinted block', () => {
    const blocks = ['Echo. Echo.'];
    const m = findQuote(blocks, 'Echo.', { blockIndex: 0, occurrence: 5 });
    expect(m).toEqual({ blockIndex: 0, start: 6, end: 11, occurrence: 1 });
  });

  it('when the hinted block lost the quote, picks the nearest block (earlier on a tie)', () => {
    const blocks = ['Twin.', 'x', 'y', 'changed', 'z', 'Twin.', 'Twin.'];
    // hint 3: distance to 0 is 3, to 5 is 2 -> block 5
    expect(findQuote(blocks, 'Twin.', { blockIndex: 3 })!.blockIndex).toBe(5);
    // hint 2/3 symmetric case: blocks 1 and 5 at distance 2 from 3 -> earlier wins
    const tie = ['a', 'Twin.', 'b', 'gone', 'c', 'Twin.'];
    expect(findQuote(tie, 'Twin.', { blockIndex: 3 })!.blockIndex).toBe(1);
  });

  it('uses the first occurrence in document order without a hint, or with an out-of-range hint', () => {
    const blocks = ['nothing', 'Here. Here.', 'Here.'];
    expect(findQuote(blocks, 'Here.')).toEqual({ blockIndex: 1, start: 0, end: 5, occurrence: 0 });
    expect(findQuote(blocks, 'Here.', { blockIndex: 99, occurrence: 1 })).toEqual({ blockIndex: 1, start: 0, end: 5, occurrence: 0 });
  });

  it('findQuoteIn works on pre-normalised blocks and agrees with findQuote', () => {
    const blocks = ['Alpha beta.', 'Gamma  delta. Gamma delta.'];
    const norms = blocks.map((b) => normalizeWithMap(b));
    for (const [q, hint] of [
      ['Gamma delta.', { blockIndex: 1, occurrence: 1 }],
      ['Alpha beta.', undefined],
      ['missing', undefined],
    ] as const) {
      expect(findQuoteIn(norms, q, hint)).toEqual(findQuote(blocks, q, hint));
    }
  });

  it('detaches when the words go and finds them again when they come back (undo)', () => {
    const quote = 'The bridge opened in 1932.';
    const before = ['Intro.', `History: ${quote} More.`];
    const hit = findQuote(before, quote, { blockIndex: 1 })!;
    expect(hit.blockIndex).toBe(1);
    const rewritten = ['Intro.', 'History: it opened in the thirties. More.'];
    expect(findQuote(rewritten, quote, { blockIndex: 1 })).toBeNull();
    expect(findQuote(before, quote, { blockIndex: 1 })).toEqual(hit);
  });

  it('ignores empty or whitespace-only quotes', () => {
    expect(findQuote(['anything'], '   ')).toBeNull();
    expect(findQuote([], 'x')).toBeNull();
  });

  it('occurrenceAt round-trips with findQuote for repeated phrases', () => {
    const block = 'Same. Other. Same. Same.';
    const starts = [0, 13, 19];
    starts.forEach((s, i) => {
      expect(occurrenceAt(block, 'Same.', s)).toBe(i);
      expect(findQuote([block], 'Same.', { blockIndex: 0, occurrence: i })!.start).toBe(s);
    });
  });
});
