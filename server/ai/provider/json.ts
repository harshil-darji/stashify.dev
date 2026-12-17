// OWNER: S04 ai-provider. Frozen exports used by S05 and S11.
// Defensive JSON handling for model output: models wrap JSON in fences, put prose around it,
// leave trailing commas or raw newlines inside strings, and stop mid-object. We repair what is
// safe to repair and return null for anything we would have to guess at (e.g. a truncated object).

/** Find the end index (exclusive) of the balanced {...} starting at `start`, or -1 if it never closes. */
function balancedEnd(s: string, start: number): number {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 0) return i + 1;
      if (depth < 0) return -1;
    }
  }
  return -1;
}

/**
 * Light, string-aware repair: drops // and /* *\/ comments and trailing commas outside strings,
 * escapes raw control characters inside strings, and maps Python-style True/False/None.
 */
function repair(s: string): string {
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) { esc = false; out += ch; continue; }
      if (ch === '\\') { esc = true; out += ch; continue; }
      if (ch === '"') { inStr = false; out += ch; continue; }
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') { out += '\\r'; continue; }
      if (ch === '\t') { out += '\\t'; continue; }
      const code = ch.charCodeAt(0);
      if (code < 0x20) { out += '\\u' + code.toString(16).padStart(4, '0'); continue; }
      out += ch;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; continue; }
    if (ch === '/' && s[i + 1] === '/') {
      while (i < s.length && s[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (ch === '/' && s[i + 1] === '*') {
      const end = s.indexOf('*/', i + 2);
      i = end === -1 ? s.length : end + 1;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j])) j++;
      if (s[j] === '}' || s[j] === ']') continue; // trailing comma
      out += ch;
      continue;
    }
    if (/[A-Za-z]/.test(ch) && !/[A-Za-z0-9_]/.test(s[i - 1] ?? '')) {
      const m = /^(True|False|None)\b/.exec(s.slice(i));
      if (m) {
        out += m[1] === 'True' ? 'true' : m[1] === 'False' ? 'false' : 'null';
        i += m[1].length - 1;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function tryParseObject(candidate: string): Record<string, unknown> | null {
  for (const attempt of [candidate, repair(candidate)]) {
    try {
      const v = JSON.parse(attempt) as unknown;
      if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
      return null;
    } catch { /* try the next form */ }
  }
  return null;
}

/**
 * Parse a model reply that should be one JSON object. Tolerates code fences, leading prose,
 * trailing commas and a truncated tail where possible. Returns null if nothing usable.
 */
export function parseModelJson(text: string): unknown {
  if (typeof text !== 'string' || !text.trim()) return null;
  // Reasoning models may think aloud (with braces) before answering.
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const sources: string[] = [];
  // Prefer the inside of a fenced block when there is one.
  const fence = /```[a-zA-Z0-9_-]*[ \t]*\r?\n?([\s\S]*?)```/.exec(text);
  if (fence) sources.push(fence[1]);
  sources.push(text);
  for (const src of sources) {
    let from = 0;
    for (let attempts = 0; attempts < 25; attempts++) {
      const i = src.indexOf('{', from);
      if (i === -1) break;
      const end = balancedEnd(src, i);
      // An object that never closes is truncated: don't fish a nested object out of it.
      if (end === -1) break;
      const v = tryParseObject(src.slice(i, end));
      if (v) return v;
      from = i + 1;
    }
  }
  return null;
}

/** Decode a JSON string body starting right after its opening quote. Stops at the closing quote
 *  or, mid-stream, before any incomplete escape. Returns the decoded text so far. */
function decodePartialString(s: string, start: number): string {
  let out = '';
  let i = start;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '"') return out;
    if (ch !== '\\') { out += ch; i++; continue; }
    if (i + 1 >= s.length) break; // escape not complete yet
    const e = s[i + 1];
    const simple: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '"': '"', '\\': '\\', '/': '/' };
    if (e in simple) { out += simple[e]; i += 2; continue; }
    if (e === 'u') {
      const hex = s.slice(i + 2, i + 6);
      if (hex.length < 4) break; // incomplete \uXXXX
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) { i += 2; continue; } // malformed: skip
      const code = parseInt(hex, 16);
      if (code >= 0xd800 && code <= 0xdbff) {
        // High surrogate: wait for its pair so we never emit half a character.
        const rest = s.slice(i + 6, i + 12);
        if (rest.length < 6) break;
        const m = /^\\u([dD][c-fC-F][0-9a-fA-F]{2})$/.exec(rest);
        if (m) { out += String.fromCharCode(code, parseInt(m[1], 16)); i += 12; continue; }
        i += 6; // unpaired: drop it
        continue;
      }
      out += String.fromCharCode(code);
      i += 6;
      continue;
    }
    // Unknown escape: keep the character.
    out += e;
    i += 2;
  }
  // Mid-stream: never end on a lone high surrogate (raw text can split a pair too).
  const last = out.charCodeAt(out.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1);
  return out;
}

/**
 * From a PARTIAL JSON buffer being streamed, return the decoded value of string field
 * `field` so far (e.g. the "text" field of a reply), or null if it hasn't started.
 * Lets ask/answer/reply stream their text while the model writes JSON.
 * Only top-level keys of the first object count.
 */
export function extractPartialStringField(buffer: string, field: string): string | null {
  if (typeof buffer !== 'string') return null;
  const start = buffer.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let i = start;
  // Scan tokens; at depth 1, a string followed by ':' is a key.
  while (i < buffer.length) {
    const ch = buffer[i];
    if (ch === '"') {
      // read a full string token
      let j = i + 1;
      let esc = false;
      for (; j < buffer.length; j++) {
        if (esc) { esc = false; continue; }
        if (buffer[j] === '\\') { esc = true; continue; }
        if (buffer[j] === '"') break;
      }
      if (j >= buffer.length) return null; // string token not finished (a key, or a value of another field)
      const raw = buffer.slice(i, j + 1);
      let k = j + 1;
      while (k < buffer.length && /\s/.test(buffer[k])) k++;
      if (depth === 1 && buffer[k] === ':') {
        let key: string | null = null;
        try { key = JSON.parse(raw) as string; } catch { key = null; }
        k++;
        while (k < buffer.length && /\s/.test(buffer[k])) k++;
        if (key === field) {
          if (k >= buffer.length) return null; // value not started
          if (buffer[k] !== '"') return null; // not a string
          return decodePartialString(buffer, k + 1);
        }
        i = k;
        continue;
      }
      i = j + 1;
      continue;
    }
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') { depth--; if (depth <= 0) return null; }
    i++;
  }
  return null;
}
