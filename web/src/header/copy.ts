// OWNER: S10 note-header. All user-facing words of the header row, written fresh.
// Other slices that need to name a mode (welcome note, help) can import MODE_COPY.
import { AI_CALL_NAME } from '../../../shared/brand';
import type { ReadMode } from '../../../shared/types';

export const MODE_COPY: Record<ReadMode, { label: string; description: string }> = {
  auto: {
    label: 'Reads along',
    description: 'Leaves a note in the margin when something is worth a second look.',
  },
  ask: {
    label: 'Only when asked',
    description: `Speaks only when you select text or write “${AI_CALL_NAME}, …”.`,
  },
};

export const MODE_ORDER: ReadMode[] = ['auto', 'ask'];

/** Ways to steer a note. Clicking one fills the goal. */
export const GOAL_EXAMPLES: string[] = [
  "Quiz me, don't give me answers.",
  'Just let me vent. No advice.',
  'Check my facts, ignore the style.',
  'Push on my weakest claim.',
  'I am learning Spanish: point out grammar slips.',
];

export const GOAL_MAX = 500;

export const HDR = {
  personaLabel: 'Reviewer',
  personaFallback: 'Default reader',
  personaManage: 'Manage reviewers…',
  goalLabel: 'Goal for this note',
  goalPlaceholder: 'Steer this note…',
  goalExamplesTitle: 'Some ways to steer',
  goalHint: 'Enter to save · Esc to undo',
  goalClear: 'Clear goal',
  goalSaved: 'Goal saved.',
  modeLabel: 'When the AI speaks',
  voice: 'Voice',
  voiceOnHint: 'New margin notes in this note are read aloud.',
  voiceOffHint: 'Read new margin notes aloud in this note.',
  cowriter: 'Co-writer',
  cowriterOnHint: 'Drafts, rewrites and expands text in this note when you ask.',
  cowriterOffHint: 'Let it draft, rewrite and expand text in this note. Off: it only helps you think.',
  cowriterChip: 'Co-writer is on: ask and it writes with you',
  cowriterOff: 'Turn off',
  marginLabel: (n: number) => `Margin notes: ${n} open`,
  marginButton: (n: number) => `${n} open`,
  resolveAll: 'Resolve all',
  resolveAllDesc: (n: number) => `Mark ${n === 1 ? 'the open note' : `all ${n} open notes`} as settled. Pinned notes stay.`,
  dismissAll: 'Dismiss all',
  dismissAllDesc: (n: number) => `Clear ${n === 1 ? 'the open note' : `all ${n} open notes`} away. Pinned notes stay.`,
  goQuiet: 'Clear and go quiet',
  goQuietDesc: 'Dismiss them all and stay quiet until you ask.',
  wentQuiet: (n: number) => `Dismissed ${n === 1 ? '1 note' : `${n} notes`}. Quiet until you ask.`,
  web: 'Web',
  webOnHint: 'May look things up on the web for this note.',
  webOffHint: 'Let it look things up on the web for this note.',
  webNoServer: 'Web lookup isn’t set up on this server.',
  webAiOff: 'The AI is off on this server, so web lookup is off too.',
  share: 'Share',
  more: 'More actions',
  copy: 'Copy text',
  copied: 'Copied',
  copyFailed: 'Couldn’t copy',
  exportGroup: 'Export',
  exportMd: 'Markdown (.md)',
  exportHtml: 'Web page (.html)',
  exportPdf: 'PDF (print)…',
  wordsOnly: 'Only my words',
  wordsOnlyChip: 'Showing only your words',
  wordsOnlyShow: 'Show notes',
  duplicate: 'Duplicate',
  move: 'Move to folder…',
  moveBack: 'Back',
  moveNone: 'No folder',
  moveLoading: 'Loading folders…',
  moveEmpty: 'No folders yet.',
  delete: 'Delete note',
  deleteConfirm: 'Click again to delete',
  saveFailed: 'That change didn’t save. Try again in a moment.',
  untitled: 'Untitled',
} as const;
