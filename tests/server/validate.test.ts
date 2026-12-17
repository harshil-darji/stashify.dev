import { describe, expect, it } from 'vitest';
import { MAX_NOTES_PER_READ, MAX_SVG_BYTES, MOCK_FACTS, type TargetBlock } from '../../shared/ai';
import { DIAGRAM_EXAMPLE_SVG } from '../../shared/diagram';
import {
  MAX_READ_NOTE_CHARS, cleanSvg, locateQuote, normalizeDrawOutput, normalizeReadOutput, normalizeReplyOutput,
  normalizeThreadOutput, trimText, validateReadNotes,
} from '../../server/ai/validate';

const fact = MOCK_FACTS[0].example;
const targets: TargetBlock[] = [
  { blockId: 'b1', text: `I wrote this on a train.  ${fact} It took a while.` },
  { blockId: 'b2', text: 'Binary search runs in O(n) time because it looks at every element once. That is fine.' },
];

describe('normalizeReadOutput', () => {
  it('accepts the contract shape and silence', () => {
    expect(normalizeReadOutput({ say: false })).toEqual({ say: false, notes: [] });
    expect(normalizeReadOutput({ say: true, notes: [] })).toEqual({ say: false, notes: [] });
    const v = normalizeReadOutput({ say: true, notes: [{ quote: 'a', kind: 'question', text: 'b' }] });
    expect(v?.notes).toHaveLength(1);
  });

  it('accepts a flat note and an `also` array of further notes', () => {
    const v = normalizeReadOutput({
      say: true, quote: 'q1', kind: 'question', text: 't1',
      also: [{ quote: 'q2', kind: 'remark', text: 't2' }, 'junk'],
    });
    expect(v?.say).toBe(true);
    expect(v?.notes.map((n) => n.quote)).toEqual(['q1', 'q2']);
    const w = normalizeReadOutput({ say: true, notes: [{ quote: 'a', text: 'b' }], also: [{ quote: 'c', text: 'd' }] });
    expect(w?.notes.map((n) => n.quote)).toEqual(['a', 'c']);
  });

  it('returns null for things that are not a read answer (so the caller retries)', () => {
    expect(normalizeReadOutput(null)).toBeNull();
    expect(normalizeReadOutput('hello')).toBeNull();
    expect(normalizeReadOutput({ hello: 1 })).toBeNull();
  });
});

describe('locateQuote', () => {
  it('finds a verbatim quote and returns the exact target text', () => {
    const hit = locateQuote(targets, fact);
    expect(hit).toMatchObject({ quote: fact, blockId: 'b1', snapped: false, occurrence: 0 });
  });

  it('is whitespace- and quote-mark-normalised and maps back to the original characters', () => {
    const t: TargetBlock[] = [{ blockId: 'x', text: 'He said \u201Cno\u201D  twice.\nThen   left.' }];
    const hit = locateQuote(t, 'He said "no" twice.');
    expect(hit?.quote).toBe('He said \u201Cno\u201D  twice.');
    expect(locateQuote(t, 'Then left.')?.quote).toBe('Then   left.');
  });

  it('repairs wrapping quote marks, ellipses and block labels', () => {
    expect(locateQuote(targets, `"${fact}"`)?.quote).toBe(fact);
    expect(locateQuote(targets, `\u201C${fact.slice(0, 40)}\u2026\u201D`)?.quote).toBe(fact.slice(0, 40));
    expect(locateQuote(targets, `[block b1] ${fact}`)?.quote).toBe(fact);
  });

  it('snaps a near-verbatim quote to the best target sentence', () => {
    const hit = locateQuote(targets, 'The Great Wall of China is the only structure visible from the moon with naked eyes');
    expect(hit).toMatchObject({ quote: fact, blockId: 'b1', snapped: true });
  });

  it('drops quotes that are not in the target', () => {
    expect(locateQuote(targets, 'Penguins live at the North Pole in large colonies.')).toBeNull();
    expect(locateQuote(targets, 'the Moon')).not.toBeNull(); // verbatim fragment is fine
    expect(locateQuote(targets, 'moon wall')).toBeNull(); // too short to snap
  });

  it('computes the occurrence for repeated sentences', () => {
    const t: TargetBlock[] = [{ blockId: 'r', text: 'Same line. Other. Same line.' }];
    expect(locateQuote(t, 'Same line.')?.occurrence).toBe(0);
  });

  it('works across a block split into several targets', () => {
    const t: TargetBlock[] = [
      { blockId: 'long', text: 'Echo here. Alpha.' },
      { blockId: 'long', text: 'Echo here. Beta.' },
    ];
    const hit = locateQuote(t, 'Echo here. Beta.');
    expect(hit).toMatchObject({ blockId: 'long', targetIndex: 1 });
  });
});

describe('validateReadNotes', () => {
  it('keeps valid notes, drops invented quotes and counts them', () => {
    const v = validateReadNotes(
      [
        { quote: fact, kind: 'question', text: 'How wide is it?' },
        { quote: 'Totally invented sentence about llamas and hats.', kind: 'question', text: 'Hm?' },
      ],
      targets, [],
    );
    expect(v.notes).toHaveLength(1);
    expect(v.notes[0]).toMatchObject({ quote: fact, blockId: 'b1', kind: 'question' });
    expect(v.dropped).toBe(1);
  });

  it('drops repeats of existing threads and of each other', () => {
    const v = validateReadNotes(
      [
        { quote: fact, text: 'One?' },
        { quote: `  ${fact} `, text: 'Two?' },
        { quote: targets[1].text.split('. ')[0] + '.', text: 'Three?' },
      ],
      targets, [targets[1].text.split('. ')[0] + '.'],
    );
    expect(v.notes.map((n) => n.text)).toEqual(['One?']);
    expect(v.dropped).toBe(2);
  });

  it('defaults kind, trims long text and caps the count', () => {
    const many = Array.from({ length: 5 }, (_, i) => ({ quote: `Sentence ${i} is here.`, text: 'x '.repeat(400) + 'end.' }));
    const t: TargetBlock[] = [{ blockId: 'm', text: many.map((m) => m.quote).join(' ') }];
    const v = validateReadNotes(many as never, t, []);
    expect(v.notes).toHaveLength(MAX_NOTES_PER_READ);
    expect(v.dropped).toBe(5 - MAX_NOTES_PER_READ);
    for (const n of v.notes) {
      expect(n.kind).toBe('question');
      expect(n.text.length).toBeLessThanOrEqual(MAX_READ_NOTE_CHARS);
    }
  });

  it('drops notes with empty text', () => {
    expect(validateReadNotes([{ quote: fact, text: '  ' }], targets, []).notes).toHaveLength(0);
  });
});

describe('trimText', () => {
  it('cuts at a sentence boundary', () => {
    const s = 'First sentence is short. ' + 'Second one is much longer than the limit allows for here.';
    expect(trimText(s, 40)).toBe('First sentence is short.');
    expect(trimText('short', 40)).toBe('short');
    expect(trimText('a'.repeat(100), 20).length).toBeLessThanOrEqual(20);
  });
});

describe('thread and reply outputs', () => {
  it('normalises thread output', () => {
    expect(normalizeThreadOutput({ quote: 'q', kind: 'question', text: ' Why? ' })).toMatchObject({ text: 'Why?', kind: 'question', draw: false });
    expect(normalizeThreadOutput({ text: '' })).toBeNull();
    expect(normalizeThreadOutput({ kind: 'weird', text: 'ok', draw: true, drawBrief: 'b' })).toMatchObject({ kind: undefined, draw: true, drawBrief: 'b' });
  });

  it('normalises reply output flags', () => {
    expect(normalizeReplyOutput({ text: 'Glad.', resolved: true })).toMatchObject({ resolved: true, draw: false, redraw: false });
    expect(normalizeReplyOutput({ text: 'Sure.', draw: true, redraw: true, drawBrief: 'x' })).toMatchObject({ draw: true, redraw: true, drawBrief: 'x' });
    expect(normalizeReplyOutput({ resolved: true })).toBeNull();
  });
});

describe('cleanSvg', () => {
  it('keeps the example diagram intact', () => {
    expect(cleanSvg(DIAGRAM_EXAMPLE_SVG)).toBe(DIAGRAM_EXAMPLE_SVG);
    expect(normalizeDrawOutput({ caption: 'A sketch', svg: DIAGRAM_EXAMPLE_SVG })).toEqual({ caption: 'A sketch', svg: DIAGRAM_EXAMPLE_SVG });
  });

  it('extracts the svg from prose or fences', () => {
    expect(cleanSvg('Here you go:\n```svg\n<svg viewBox="0 0 1 1"></svg>\n```')).toBe('<svg viewBox="0 0 1 1"></svg>');
  });

  it('strips scripts, event handlers, foreignObject and javascript: links', () => {
    const bad = '<svg onload="x()"><script>alert(1)</script><foreignObject><div>hi</div></foreignObject>' +
      '<a href="javascript:alert(1)"><rect onclick=\'y()\' width="1"/></a></svg>';
    const out = cleanSvg(bad)!;
    expect(out).not.toMatch(/script|onload|onclick|foreignObject|javascript:/i);
    expect(out).toContain('<rect');
  });

  it('rejects non-svg, nested svg and oversize input', () => {
    expect(cleanSvg('<div>no</div>')).toBeNull();
    expect(cleanSvg(42)).toBeNull();
    expect(cleanSvg('<svg><svg></svg></svg>')).toBeNull();
    expect(cleanSvg(`<svg>${'<g/>'.repeat(MAX_SVG_BYTES / 4 + 10)}</svg>`)).toBeNull();
    expect(normalizeDrawOutput({ caption: 'x', svg: '<p/>' })).toBeNull();
  });
});
