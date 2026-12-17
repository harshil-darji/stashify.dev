// OWNER: S11 side-chat. Starter prompts shown in an empty chat. Three at a time, picked per
// note so they don't feel canned. Every one asks for help thinking, never for finished prose.
export const STARTER_POOL: readonly string[] = [
  'What is the weakest claim in this note?',
  'Where would a sharp reader push back first?',
  'What am I assuming without saying so?',
  'Is there a factual slip anywhere? Find the error if there is one.',
  'Quiz me on what I have written so far.',
  'Which part is least clear, and why?',
  'What question should I answer next?',
  'Sum up my main point in one line, so I can check it.',
  'What evidence would change my mind here?',
];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Three distinct starters for this note (stable for the same note and seed). */
export function pickStarters(noteId: string, seed = 0, count = 3): string[] {
  const pool = [...STARTER_POOL];
  const out: string[] = [];
  let h = hash(`${noteId}:${seed}`);
  while (out.length < count && pool.length) {
    const i = h % pool.length;
    out.push(pool.splice(i, 1)[0]);
    h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0;
  }
  return out;
}
