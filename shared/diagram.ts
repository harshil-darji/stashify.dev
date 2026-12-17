// OWNER: S13 diagrams. Frozen exports: DIAGRAM_SPEC (pasted into the draw prompt by S05) and
// DIAGRAM_EXAMPLE_SVG (returned by the mock provider, S04; must pass sanitizeSvg).
// Diagrams are model-written SVG, themed only through CSS variables so dark mode and the
// user's ink colour apply automatically. Steps: <g data-step="1" data-caption="…">.

/** Rules for the model, in plain words. S13 refines; keep it under ~1200 chars. */
export const DIAGRAM_SPEC = `TODO(S13)`;

/** A small three-step diagram that satisfies DIAGRAM_SPEC. */
export const DIAGRAM_EXAMPLE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 160"><g data-step="1" data-caption="Start here"><rect x="10" y="50" width="80" height="50" rx="8" fill="none" stroke="var(--ink)"/></g></svg>`;
