// OWNER: S07 anchoring-margin (planner seed; extend).
import { describe, it, expect } from 'vitest';
import { findQuote, normalizeQuote, splitSentences, occurrenceAt } from '../../shared/anchor';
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
