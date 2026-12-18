// OWNER: planner contract (S19 app-shell may edit copy, never the export names).
// The ONLY place the product name may appear. Every UI string, prompt and test that
// needs the name imports it from here. Renaming the app = editing this file.

/** Product name shown in the UI. */
export const APP_NAME = 'Stashify';

/** Name the AI answers to inside a note: "Stashify, what am I missing here?" */
export const AI_CALL_NAME = APP_NAME;

/** One-line description used on the sign-in page and share pages. */
export const APP_TAGLINE = 'A quiet notebook that reads along and asks good questions.';

/** localStorage / IndexedDB / BroadcastChannel prefix. */
export const STORAGE_PREFIX = 'stashify';

/** Cookie name for the session. */
export const SESSION_COOKIE = 'stashify_sid';

import { splitSentences } from './anchor';

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** True if a sentence addresses the AI by name: "Stashify, ..." or "stashify: ...". */
export function invocationRegex(): RegExp {
  return new RegExp(`^\\s*${escapeRe(AI_CALL_NAME)}\\s*[,:]\\s+(\\S.*)$`, 'is');
}

/**
 * Every sentence in `text` that addresses the AI by name.
 * `sentence` is the exact original sentence (used as the thread's quote),
 * `request` is what follows the name.
 */
export function findInvocations(text: string): { sentence: string; request: string }[] {
  const re = invocationRegex();
  const out: { sentence: string; request: string }[] = [];
  for (const s of splitSentences(text)) {
    const m = re.exec(s.text);
    if (m) out.push({ sentence: s.text.trim(), request: m[1].trim() });
  }
  return out;
}
