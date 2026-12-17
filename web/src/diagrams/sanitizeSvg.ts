// OWNER: S13 diagrams. Frozen export. Returns safe SVG markup or null.
// Allow-list: svg, g, path, line, polyline, polygon, rect, circle, ellipse, text, tspan, title,
// desc, defs, marker, use (#local only), linearGradient, stop; presentation attributes;
// data-step, data-caption; style values may only reference var(--…) and plain values.
// Strip: script, foreignObject, on* handlers, external href/xlink:href, url() to non-#ids,
// <style> blocks, animation elements, iframes, images. Enforce MAX_SVG_BYTES.
export function sanitizeSvg(_svg: string): string | null {
  return null; // TODO(S13)
}
