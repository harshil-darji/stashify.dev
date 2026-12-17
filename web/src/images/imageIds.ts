// OWNER: S17 web-images. Pure helpers (no DOM, no Tiptap) so the server tests can import them.

/** Same-origin URL of an asset. */
export const assetUrl = (id: string): string => `/api/assets/${id}`;

const ID = '[A-Za-z0-9_-]{8,64}';
const ASSET_ATTR_RE = new RegExp(`data-asset-id\\s*=\\s*["'](${ID})["']`, 'g');
const ASSET_SRC_RE = new RegExp(`\\ssrc\\s*=\\s*["'](?:https?://[^/"']+)?/api/assets/(${ID})(?=["'?#])`, 'g');

/** Asset id from an <img src>, when it points at our own asset route. */
export function assetIdFromSrc(src: string | null | undefined): string | null {
  if (!src) return null;
  const m = new RegExp(`^(?:https?://[^/]+)?/api/assets/(${ID})(?:[?#].*)?$`).exec(src);
  return m ? m[1] : null;
}

/** Asset ids of images inside a chunk of HTML, in document order, without duplicates. */
export function imageIdsNear(html: string): string[] {
  if (!html) return [];
  const found: { at: number; id: string }[] = [];
  for (const re of [ASSET_ATTR_RE, ASSET_SRC_RE]) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html))) found.push({ at: m.index, id: m[1] });
  }
  found.sort((a, b) => a.at - b.at);
  return [...new Set(found.map((f) => f.id))];
}
