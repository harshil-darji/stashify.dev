// OWNER: S06 editor. Markdown helpers for paste: detection and light normalisation before the
// text goes through the editor's markdown manager (@tiptap/markdown, which uses `marked`).

/** Block-level signals: one of these on any line is enough. */
const BLOCK_SIGNALS: RegExp[] = [
  /^ {0,3}#{1,6}\s+\S/, // heading
  /^ {0,3}>\s?/, // blockquote
  /^ {0,3}(```|~~~)/, // fence
  /^\s*[-*+]\s+\[[ xX]\]\s/, // task item
  /^\s*[-*+]\s+\S/, // bullet
  /^\s*\d{1,9}[.)]\s+\S/, // ordered
  /^ {0,3}\|.*\|\s*$/, // table row
  /^ {0,3}(-{3,}|\*{3,}|_{3,})\s*$/, // divider
  /^\s*\$\$/, // block math
  /^\s*\\\[\s*$/, // \[ block math
];

/** Inline signals: need at least two (or one plus a line break) to avoid hijacking plain prose. */
const INLINE_SIGNALS: RegExp[] = [
  /\*\*[^*\n]+\*\*/, // bold
  /__[^_\n]+__/, // bold
  /(^|[^*\w])\*[^*\s][^*\n]*\*(?!\*)/, // italic
  /\[[^\]\n]+\]\([^)\s]+\)/, // link
  /`[^`\n]+`/, // inline code
  /~~[^~\n]+~~/, // strike
  /(^|[^\\$\w])\$(?!\s)[^$\n]+(?<!\s)\$(?!\d)/, // inline math
  /!\[[^\]\n]*\]\([^)\s]+\)/, // image
];

/**
 * True when pasted plain text is worth parsing as Markdown. Plain prose (no markers) returns false
 * so the browser's normal paste keeps working for it.
 */
export function looksLikeMarkdown(text: string): boolean {
  if (!text || !text.trim()) return false;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Setext heading: a text line underlined with ===.
    if (i > 0 && /^ {0,3}=+\s*$/.test(line) && lines[i - 1].trim()) return true;
    if (BLOCK_SIGNALS.some((re) => re.test(line))) {
      // A lone "- " line inside prose is rare; a lone "1. " is common ("1. I agree").
      // Treat a single ordered-list line with nothing else as prose.
      if (lines.length === 1 && /^\s*\d{1,9}[.)]\s/.test(line)) continue;
      return true;
    }
  }
  const inlineHits = INLINE_SIGNALS.filter((re) => re.test(text)).length;
  return inlineHits >= 1;
}

/**
 * Normalise Markdown variants the parser doesn't know natively:
 * - line endings to \n, tabs in list indentation to 4 spaces (marked understands spaces best)
 * - `\[ … \]` and `\( … \)` LaTeX delimiters to `$$ … $$` and `$ … $`
 * - `$$` blocks written over several lines are kept intact (tokenizer accepts newlines)
 * Fenced code is left untouched.
 */
export function normalizeMarkdown(text: string): string {
  const src = text.replace(/\r\n?/g, '\n');
  const out: string[] = [];
  let fence: string | null = null;
  for (const line of src.split('\n')) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (m) {
      if (fence === null) fence = m[1][0];
      else if (m[1][0] === fence) fence = null;
      out.push(line);
      continue;
    }
    if (fence !== null) {
      out.push(line);
      continue;
    }
    let l = line.replace(/^\t+/, (tabs) => '    '.repeat(tabs.length));
    l = l.replace(/^(\s*)\\\[\s*$/, '$1$$$$').replace(/^(\s*)\\\]\s*$/, '$1$$$$');
    l = l.replace(/\\\[(.+?)\\\]/g, (_m, tex: string) => `$$${tex.trim()}$$`);
    l = l.replace(/\\\((.+?)\\\)/g, (_m, tex: string) => `$${tex.trim()}$`);
    out.push(l);
  }
  return out.join('\n');
}

/** Pandoc-style inline math: `$x$` with no space just inside the dollars and no digit after. */
export const INLINE_MATH_RE = /^\$(?!\s)((?:\\\$|[^$\n])+?)(?<!\s|\\)\$(?!\d)/;

/** Block math: `$$ … $$`, may span lines. */
export const BLOCK_MATH_RE = /^\$\$\s*([\s\S]+?)\s*\$\$/;

/** True when the HTML on the clipboard carries real structure (prefer it over the Markdown source). */
export function htmlHasStructure(html: string): boolean {
  if (!html) return false;
  return /<(h[1-6]|ul|ol|li|table|blockquote|pre|img)\b/i.test(html);
}
