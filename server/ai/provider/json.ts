// OWNER: S04 ai-provider. Frozen exports used by S05 and S11.

/**
 * Parse a model reply that should be one JSON object. Tolerates code fences, leading prose,
 * trailing commas and a truncated tail where possible. Returns null if nothing usable.
 */
export function parseModelJson(text: string): unknown {
  const s = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  const i = s.indexOf('{');
  const j = s.lastIndexOf('}');
  if (i === -1 || j <= i) return null;
  try { return JSON.parse(s.slice(i, j + 1)); } catch { return null; } // TODO(S04): repair
}

/**
 * From a PARTIAL JSON buffer being streamed, return the decoded value of string field
 * `field` so far (e.g. the "text" field of a reply), or null if it hasn't started.
 * Lets ask/answer/reply stream their text while the model writes JSON.
 */
export function extractPartialStringField(_buffer: string, _field: string): string | null {
  return null; // TODO(S04)
}
