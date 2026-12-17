// OWNER: S13 diagrams. Frozen export. Returns safe SVG markup or null.
// Allow-list: svg, g, path, line, polyline, polygon, rect, circle, ellipse, text, tspan, title,
// desc, defs, marker, use (#local only), linearGradient, stop; presentation attributes;
// data-step, data-caption; style values may only reference var(--…) and plain values.
// Strip: script, foreignObject, on* handlers, external href/xlink:href, url() to non-#ids,
// <style> blocks, animation elements, iframes, images. Enforce MAX_SVG_BYTES.
//
// Two layers: DOMPurify (allow-listed tags and attributes, plus a hook that checks every
// attribute value), then our own walk over the result that re-checks the tags, prefixes ids
// (no DOM clobbering, no clashes between diagrams on one page), rewrites local references,
// limits <use> and forces the root to scale to its container. Raw colours are mapped onto
// the theme variables so a diagram always follows light/dark and the ink colour.
import DOMPurify from 'dompurify';
import { MAX_SVG_BYTES } from '../../../shared/ai';
import { extractSvg } from '../../../shared/diagram';

export interface SanitizeSvgOptions {
  /** Prefix for every id in the diagram (and the references to them). Default `dg-`. */
  idPrefix?: string;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_ELEMENTS = 1500;
const MAX_USES = 40;
const MAX_CAPTION = 200;

const TAGS = [
  'svg', 'g', 'path', 'line', 'polyline', 'polygon', 'rect', 'circle', 'ellipse', 'text', 'tspan',
  'title', 'desc', 'defs', 'marker', 'use', 'linearGradient', 'stop',
];
const TAG_SET = new Set(TAGS.map((t) => t.toLowerCase()));

/** Paint-like properties whose colours are mapped onto theme variables. */
const COLOR_PROPS = new Set(['fill', 'stroke', 'stop-color', 'color']);
/** Properties that may hold url(#id). */
const URL_PROPS = new Set(['fill', 'stroke', 'marker-start', 'marker-mid', 'marker-end']);

const PRESENTATION = [
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap',
  'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-miterlimit', 'opacity',
  'font-family', 'font-size', 'font-weight', 'font-style', 'text-anchor', 'dominant-baseline',
  'alignment-baseline', 'baseline-shift', 'letter-spacing', 'word-spacing', 'text-decoration',
  'color', 'stop-color', 'stop-opacity', 'paint-order', 'vector-effect', 'visibility', 'display',
  'marker-start', 'marker-mid', 'marker-end', 'shape-rendering', 'text-rendering',
];
const CSS_PROPS = new Set([...PRESENTATION, 'transform', 'transform-origin', 'transform-box']);

const ATTRS = [
  ...PRESENTATION,
  'id', 'viewBox', 'preserveAspectRatio', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry',
  'width', 'height', 'd', 'points', 'transform', 'pathLength', 'dx', 'dy', 'rotate', 'textLength',
  'lengthAdjust', 'markerWidth', 'markerHeight', 'markerUnits', 'refX', 'refY', 'orient', 'offset',
  'gradientUnits', 'gradientTransform', 'spreadMethod', 'href', 'xlink:href', 'xml:space', 'style',
  'data-step', 'data-caption',
];

const ID_RE = /^[A-Za-z_][\w.-]{0,63}$/;
const LOCAL_REF_RE = /^#([A-Za-z_][\w.-]{0,63})$/;
const LOCAL_URL_RE = /^url\(\s*(['"]?)#([A-Za-z_][\w.-]{0,63})\1\s*\)$/i;
const VAR_RE = /^var\(\s*(--[A-Za-z0-9_-]{1,40})\s*(?:,[^()]*)?\)$/;
const SAFE_FUNCS = new Set(['var', 'calc', 'rgb', 'rgba', 'hsl', 'hsla', 'url', 'translate', 'translatex',
  'translatey', 'rotate', 'scale', 'scalex', 'scaley', 'skewx', 'skewy', 'matrix']);

let purifier: ReturnType<typeof DOMPurify> | null = null;

function getPurifier(): ReturnType<typeof DOMPurify> | null {
  if (purifier) return purifier;
  if (typeof window === 'undefined' || !window.document) return null;
  // A private instance, so our hooks never touch anyone else's DOMPurify calls.
  const p = DOMPurify(window);
  if (!p.isSupported) return null;
  p.addHook('uponSanitizeAttribute', (node, data) => {
    const tag = (node as Element).localName?.toLowerCase() ?? '';
    const next = checkAttribute(tag, data.attrName, data.attrValue);
    if (next === null) data.keepAttr = false;
    else data.attrValue = next;
  });
  purifier = p;
  return p;
}

/** Collapse a value so `java\tscript:` and friends can't hide. */
function squash(v: string): string {
  return v.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, '').toLowerCase();
}

function looksHostile(v: string): boolean {
  const s = squash(v);
  return (
    s.includes('javascript:') || s.includes('vbscript:') || s.includes('data:') || s.includes('expression(') ||
    s.includes('@import') || s.includes('<') || s.includes('\\') || s.includes('/*') || s.includes('-moz-binding') ||
    s.includes('behavior:')
  );
}

/** Returns the value to keep, or null to drop the attribute. */
function checkAttribute(tag: string, name: string, raw: string): string | null {
  const value = raw.trim();
  if (name.startsWith('on')) return null;
  if (name === 'href' || name === 'xlink:href') {
    if (tag !== 'use' && tag !== 'lineargradient') return null;
    return LOCAL_REF_RE.test(value) ? value : null;
  }
  if (name === 'style') return cleanStyle(value);
  if (name === 'data-step') return /^\d{1,2}$/.test(value) && Number(value) > 0 ? String(Number(value)) : null;
  if (name === 'data-caption') return value.replace(/\s+/g, ' ').slice(0, MAX_CAPTION);
  if (name === 'id') return ID_RE.test(value) ? value : null;
  if (looksHostile(value)) return null;
  return cleanCssValue(name, value);
}

/** Checks one property value. Returns the (possibly re-themed) value or null. */
function cleanCssValue(prop: string, value: string): string | null {
  if (!value) return null;
  if (looksHostile(value)) return null;
  if (/url\(/i.test(value)) {
    if (!URL_PROPS.has(prop)) return null;
    const m = LOCAL_URL_RE.exec(value);
    if (!m) return COLOR_PROPS.has(prop) ? 'none' : null;
    return `url(#${m[2]})`;
  }
  // Only known function names; no strings, no at-rules, no escapes.
  for (const fn of value.toLowerCase().matchAll(/([a-z-]+)\s*\(/g)) {
    if (!SAFE_FUNCS.has(fn[1])) return null;
  }
  if (/[;{}]/.test(value)) return null;
  if (COLOR_PROPS.has(prop)) return themeColor(prop, value);
  return value;
}

function cleanStyle(style: string): string | null {
  if (!style) return null;
  const out: string[] = [];
  for (const decl of style.split(';')) {
    const i = decl.indexOf(':');
    if (i < 0) continue;
    const prop = decl.slice(0, i).trim().toLowerCase();
    const val = decl.slice(i + 1).trim().replace(/\s*!important\s*$/i, '');
    if (!CSS_PROPS.has(prop) || /['"]/.test(val)) continue;
    const clean = cleanCssValue(prop, val);
    if (clean !== null) out.push(`${prop}:${clean}`);
  }
  return out.length ? out.join(';') : null;
}

const NAMED: Record<string, [number, number, number]> = {
  black: [0, 0, 0], white: [255, 255, 255], gray: [128, 128, 128], grey: [128, 128, 128],
  silver: [192, 192, 192], lightgray: [211, 211, 211], lightgrey: [211, 211, 211], gainsboro: [220, 220, 220],
  whitesmoke: [245, 245, 245], darkgray: [169, 169, 169], darkgrey: [169, 169, 169], dimgray: [105, 105, 105],
  dimgrey: [105, 105, 105], ivory: [255, 255, 240], beige: [245, 245, 220], linen: [250, 240, 230],
  navy: [0, 0, 128], darkslategray: [47, 79, 79], darkslategrey: [47, 79, 79],
};

function parseColor(v: string): [number, number, number] | null {
  const s = v.trim().toLowerCase();
  if (NAMED[s]) return NAMED[s];
  let m = /^#([0-9a-f]{3,4})$/.exec(s);
  if (m) return [0, 1, 2].map((i) => parseInt(m![1][i] + m![1][i], 16)) as [number, number, number];
  m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(s);
  if (m) return [0, 2, 4].map((i) => parseInt(m![1].slice(i, i + 2), 16)) as [number, number, number];
  m = /^rgba?\(\s*([\d.]+)%?[\s,]+([\d.]+)%?[\s,]+([\d.]+)%?/.exec(s);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  return null;
}

/**
 * Keeps theme variables, none, currentColor and local paint servers. Any other colour is
 * mapped by lightness onto the theme so dark mode still reads: dark -> ink, light -> raised
 * paper, in between -> the anchor ochre (strokes) or its wash (fills).
 */
function themeColor(prop: string, value: string): string {
  const s = value.trim();
  const lower = s.toLowerCase();
  if (['none', 'transparent', 'currentcolor', 'inherit'].includes(lower)) return s;
  const v = VAR_RE.exec(s);
  if (v) return `var(${v[1]})`;
  const rgb = parseColor(s);
  const lum = rgb ? (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255 : 0.5;
  const isFill = prop === 'fill' || prop === 'stop-color';
  if (lum < 0.3) return 'var(--ink)';
  if (lum > 0.75) return isFill ? 'var(--paper-raised)' : 'var(--faint)';
  return isFill ? 'var(--wash)' : 'var(--anchor)';
}

function byteLength(s: string): number {
  return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(s).length : s.length * 3;
}

/** Points a local url(#id) at the prefixed id; anything else is not kept. */
function rewriteUrl(prop: string, value: string, prefix: string, ids: Set<string>): string | null {
  if (!/url\(/i.test(value)) return value;
  const m = LOCAL_URL_RE.exec(value.trim());
  if (m && ids.has(m[2]) && URL_PROPS.has(prop)) return `url(#${prefix}${m[2]})`;
  return COLOR_PROPS.has(prop) ? 'none' : null;
}

function rewriteStyleUrls(style: string, prefix: string, ids: Set<string>): string | null {
  const out: string[] = [];
  for (const decl of style.split(';')) {
    const i = decl.indexOf(':');
    if (i < 0) continue;
    const prop = decl.slice(0, i).trim().toLowerCase();
    const next = rewriteUrl(prop, decl.slice(i + 1).trim(), prefix, ids);
    if (next !== null) out.push(`${prop}:${next}`);
  }
  return out.length ? out.join(';') : null;
}

/**
 * Returns safe SVG markup for `svg`, or null when nothing safe is left. Accepts a bare
 * <svg>, a ```svg fenced block or svg with prose around it.
 */
export function sanitizeSvg(svg: string, options: SanitizeSvgOptions = {}): string | null {
  if (typeof svg !== 'string' || !svg.trim()) return null;
  if (byteLength(svg) > MAX_SVG_BYTES) return null;
  const source = extractSvg(svg);
  if (!source) return null;
  const p = getPurifier();
  if (!p) return null;
  const prefix = (options.idPrefix ?? 'dg-').replace(/[^\w-]/g, '');

  const frag = p.sanitize(source, {
    ALLOWED_TAGS: TAGS,
    ALLOWED_ATTR: ATTRS,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    KEEP_CONTENT: true,
    ADD_FORBID_CONTENTS: ['foreignObject', 'iframe', 'noscript', 'script', 'style', 'object', 'embed'],
    RETURN_DOM_FRAGMENT: true,
  }) as DocumentFragment;

  const root = Array.from(frag.childNodes).find(
    (n): n is SVGSVGElement => n.nodeType === 1 && (n as Element).localName === 'svg',
  );
  if (!root || root.namespaceURI !== SVG_NS) return null;

  // Second layer: our own walk. Anything not on the list goes, whatever DOMPurify kept.
  const all = [root, ...Array.from(root.querySelectorAll('*'))];
  if (all.length > MAX_ELEMENTS) return null;
  for (const el of all) {
    if (!root.contains(el)) continue; // an ancestor was removed already
    if (el.namespaceURI !== SVG_NS || !TAG_SET.has(el.localName.toLowerCase())) {
      el.remove();
      continue;
    }
    for (const a of Array.from(el.attributes)) {
      if (a.name.startsWith('on') || a.name.startsWith('xmlns')) el.removeAttributeNode(a);
    }
  }

  // Ids: keep valid unique ones, prefixed. References follow; dangling ones are dropped.
  const ids = new Set<string>();
  root.removeAttribute('id');
  for (const el of Array.from(root.querySelectorAll('[id]'))) {
    const id = el.getAttribute('id') ?? '';
    if (!ID_RE.test(id) || ids.has(id)) el.removeAttribute('id');
    else {
      ids.add(id);
      el.setAttribute('id', prefix + id);
    }
  }

  let uses = 0;
  for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
    if (!root.contains(el)) continue;
    // One spelling of the link (SVG 2 href), local targets only.
    const ref = el.getAttribute('href') ?? el.getAttribute('xlink:href');
    el.removeAttribute('xlink:href');
    el.removeAttribute('href');
    if (ref !== null) {
      const m = LOCAL_REF_RE.exec(ref.trim());
      const target = m && ids.has(m[1]) ? root.querySelector(`[id="${prefix}${m[1]}"]`) : null;
      // <use> may only point at plain content: no nested <use>, so no exponential expansion.
      const ok = target && target !== el && !target.contains(el) && target.localName !== 'use' && !target.querySelector('use');
      if (ok) el.setAttribute('href', `#${prefix}${m![1]}`);
    }
    if (el.localName === 'use') {
      uses += 1;
      if (uses > MAX_USES || !el.hasAttribute('href')) {
        el.remove();
        continue;
      }
    }
    for (const a of Array.from(el.attributes)) {
      if (!/url\(/i.test(a.value)) continue;
      const next = a.name === 'style' ? rewriteStyleUrls(a.value, prefix, ids) : rewriteUrl(a.name, a.value, prefix, ids);
      if (next === null) el.removeAttribute(a.name);
      else el.setAttribute(a.name, next);
    }
  }

  // Scale to the container. Keep the drawing's own coordinate system via viewBox.
  const w = parseFloat(root.getAttribute('width') ?? '');
  const h = parseFloat(root.getAttribute('height') ?? '');
  if (!root.hasAttribute('viewBox') && w > 0 && h > 0) root.setAttribute('viewBox', `0 0 ${w} ${h}`);
  root.removeAttribute('width');
  root.removeAttribute('height');
  const rest = (root.getAttribute('style') ?? '').split(';').filter((d) => d && !/^\s*(width|height)\s*:/i.test(d));
  root.setAttribute('style', ['width:100%', 'height:auto', ...rest].join(';'));
  root.setAttribute('xmlns', SVG_NS);

  return root.outerHTML;
}
