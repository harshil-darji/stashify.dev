// OWNER: S17 web-images. Frozen exports used by S05 and S11 (vision input).
import type { Ctx } from '../lib/http';

/** data: URLs for the user's own image assets (silently skips unknown/foreign ids). Max 4. */
export async function loadImageDataUrls(_ctx: Ctx, _userId: string, _ids: string[]): Promise<string[]> {
  return []; // TODO(S17)
}
