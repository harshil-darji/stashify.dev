// OWNER: S07 anchoring-margin. Pure layout: given desired tops and measured heights, return
// non-overlapping tops (active card keeps its desired top; others pushed up/down).
export interface LayoutItem { id: string; top: number; height: number }

export function layoutCards(items: LayoutItem[], _activeId: string | null, _gap = 12): Record<string, number> {
  const out: Record<string, number> = {};
  for (const it of items) out[it.id] = it.top; // TODO(S07)
  return out;
}
