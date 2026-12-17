// OWNER: S13 diagrams. Frozen exports: DIAGRAM_SPEC (pasted into the draw prompt by S05) and
// DIAGRAM_EXAMPLE_SVG (returned by the mock provider, S04; must pass sanitizeSvg).
// Diagrams are model-written SVG, themed only through CSS variables so dark mode and the
// user's ink colour apply automatically. Steps: <g data-step="1" data-caption="…">.
//
// Extra (non-frozen) exports, pure string helpers usable on both sides:
//   extractSvg(text)       -> the single <svg>…</svg> inside a reply, a ```svg fence or prose; or null
//   splitSvgFences(md)     -> Markdown split into text parts and ```svg fenced diagram parts (chat)

/** Rules for the model, in plain words. Kept under ~1200 chars. */
export const DIAGRAM_SPEC = `Diagram rules:
- Draw the writer's own idea so they can see it; never write their text for them.
- Return one <svg> with xmlns and a viewBox around 360x220 (max 640x400). No width or height.
- Elements: g, path, line, polyline, polygon, rect, circle, ellipse, text, tspan, title, desc, defs, marker, linearGradient, stop, use (href="#id" in this svg only). Nothing else: no script, style, foreignObject, image, links, animation, filters, external URLs. url() only as url(#id).
- Colour only with CSS variables: var(--ink) main lines and labels, var(--graphite) secondary, var(--faint) guides, var(--anchor) the one thing to notice, var(--ai-ink) your remarks, var(--paper-raised) fill behind text, fill="none" elsewhere. No hex or named colours.
- stroke-width 1.5, round caps and joins. Slightly uneven hand-drawn paths (Q or C curves) beat perfect boxes.
- Labels: font-family var(--font-sans), size 12 to 14, a few words each. Remarks may use var(--font-voice).
- Start with a <title> that says what it shows.
- Build it in 2 to 5 steps, in order: <g data-step="1" data-caption="…">. Each caption is one short sentence saying what that step adds.
- Keep it small: under 8 KB, under 40 elements.`;

/** A small three-step diagram that satisfies DIAGRAM_SPEC. */
export const DIAGRAM_EXAMPLE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 200" font-family="var(--font-sans)" font-size="13">
<title>A claim, what holds it up, and the question that tests it</title>
<defs><marker id="tip" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1.5 1.5 L8.5 5 L1.5 8.5" fill="none" stroke="var(--graphite)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></marker></defs>
<g data-step="1" data-caption="Start with the claim you are making.">
<path d="M24 32 Q72 28 130 31 Q134 53 130 77 Q77 81 25 78 Q20 55 24 32 Z" fill="var(--paper-raised)" stroke="var(--ink)" stroke-width="1.5" stroke-linejoin="round"/>
<text x="77" y="59" text-anchor="middle" fill="var(--ink)">Claim</text>
</g>
<g data-step="2" data-caption="Under it sits whatever holds it up.">
<path d="M77 82 Q80 104 77 124" fill="none" stroke="var(--graphite)" stroke-width="1.5" stroke-linecap="round" marker-end="url(#tip)"/>
<path d="M22 132 Q77 128 133 131 Q136 152 132 173 Q78 177 23 174 Q18 153 22 132 Z" fill="none" stroke="var(--graphite)" stroke-width="1.5" stroke-dasharray="4 5" stroke-linejoin="round"/>
<text x="77" y="157" text-anchor="middle" fill="var(--graphite)">Evidence</text>
</g>
<g data-step="3" data-caption="Then ask the question that could knock it over.">
<path d="M136 150 Q206 152 240 112" fill="none" stroke="var(--anchor)" stroke-width="1.5" stroke-linecap="round" marker-end="url(#tip)"/>
<path d="M290 30 Q336 31 336 76 Q335 121 289 122 Q244 120 245 75 Q247 32 290 30 Z" fill="none" stroke="var(--anchor)" stroke-width="1.5" stroke-linejoin="round"/>
<text x="290" y="72" text-anchor="middle" font-family="var(--font-voice)" font-style="italic" fill="var(--ai-ink)">Would it</text>
<text x="290" y="90" text-anchor="middle" font-family="var(--font-voice)" font-style="italic" fill="var(--ai-ink)">still hold?</text>
</g>
</svg>`;

const FENCE_RE = /```[ \t]*(svg|xml|html)?[ \t]*\r?\n([\s\S]*?)```/gi;

/**
 * Pull the one <svg>…</svg> out of a model reply: a bare svg, a ```svg fenced block, or svg
 * surrounded by prose. Returns null when there is no svg element. No sanitising happens here.
 */
export function extractSvg(text: string): string | null {
  if (typeof text !== 'string') return null;
  let body = text;
  FENCE_RE.lastIndex = 0;
  const fence = FENCE_RE.exec(text);
  if (fence && /<svg[\s>]/i.test(fence[2])) body = fence[2];
  const start = body.search(/<svg[\s>]/i);
  if (start < 0) return null;
  const end = body.toLowerCase().lastIndexOf('</svg>');
  if (end < start) return null;
  return body.slice(start, end + '</svg>'.length);
}

export type SvgFencePart = { type: 'text'; text: string } | { type: 'svg'; svg: string };

/**
 * Split Markdown into plain text parts and diagram parts. Only fences whose body holds an
 * <svg> become diagrams; any other fenced code stays in the text untouched.
 */
export function splitSvgFences(markdown: string): SvgFencePart[] {
  const parts: SvgFencePart[] = [];
  if (typeof markdown !== 'string' || !markdown) return parts;
  let last = 0;
  const re = new RegExp(FENCE_RE.source, 'gi');
  for (let m = re.exec(markdown); m; m = re.exec(markdown)) {
    const svg = /<svg[\s>]/i.test(m[2]) ? extractSvg(m[2]) : null;
    if (!svg) continue;
    if (m.index > last) parts.push({ type: 'text', text: markdown.slice(last, m.index) });
    parts.push({ type: 'svg', svg });
    last = m.index + m[0].length;
  }
  if (last < markdown.length) parts.push({ type: 'text', text: markdown.slice(last) });
  return parts;
}
