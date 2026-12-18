// Bulk margin actions for one note: Resolve all, Dismiss all, and Clear and go quiet (dismiss
// them all and switch the note to "Only when asked"). Pinned threads always stay. Shown only
// while the note has open notes to clear.
import { useMemo } from 'react';
import { useStore } from '../lib/store';
import { noteSession } from '../state/noteSession';
import { clearMargin, clearableThoughts } from '../threads/actions';
import type { ReadMode } from '../../../shared/types';
import { HDR } from './copy';
import { Menu } from './Menu';
import { Caret, ClearAll } from './icons';

export function MarginMenu(p: { noteId: string; readMode: ReadMode; onReadMode(mode: ReadMode, previous: ReadMode): Promise<unknown> | void }) {
  const thoughts = useStore(noteSession, (s) => s.thoughts);
  const n = useMemo(() => clearableThoughts(thoughts, p.noteId).length, [thoughts, p.noteId]);
  if (n === 0) return null;

  const goQuiet = () => {
    const was = p.readMode;
    void p.onReadMode('ask', was);
    void clearMargin(p.noteId, 'dismissed', {
      message: HDR.wentQuiet(n),
      onUndo: () => void p.onReadMode(was, 'ask'),
    });
  };

  const items: { id: string; title: string; desc: string; run(): void }[] = [
    { id: 'margin-resolve-all', title: HDR.resolveAll, desc: HDR.resolveAllDesc(n), run: () => void clearMargin(p.noteId, 'resolved') },
    { id: 'margin-dismiss-all', title: HDR.dismissAll, desc: HDR.dismissAllDesc(n), run: () => void clearMargin(p.noteId, 'dismissed') },
  ];
  if (p.readMode === 'auto') items.push({ id: 'margin-go-quiet', title: HDR.goQuiet, desc: HDR.goQuietDesc, run: goQuiet });

  return (
    <Menu
      testId="margin-menu"
      label={HDR.marginLabel(n)}
      data={{ open: String(n) }}
      menu={(close) => (
        <div className="hdr-list">
          {items.map((it) => (
            <button
              key={it.id}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="hdr-item hdr-item-rich"
              data-testid={it.id}
              onClick={() => {
                close();
                it.run();
              }}
            >
              <span className="hdr-item-mark" aria-hidden="true" />
              <span className="hdr-item-body">
                <span className="hdr-item-title">{it.title}</span>
                <span className="hdr-item-desc">{it.desc}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    >
      <ClearAll />
      <span className="hdr-btn-text">{HDR.marginButton(n)}</span>
      <Caret />
    </Menu>
  );
}
