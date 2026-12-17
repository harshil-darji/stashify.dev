// OWNER: S05 ai-tasks. Builds the tagged user message every task sends (PLAN.md §4.1).
import { PROMPT_TAGS, formatTargets, section, type PromptTag, type TargetBlock } from '../../../shared/ai';
import type { Source, Thought } from '../../../shared/types';
import { formatSources } from '../../search/index';

/**
 * Material from the writer or the web is placed between section markers. Defang any marker
 * look-alikes inside it so a note can't close its own section and pose as an instruction.
 */
export function material(s: string): string {
  return s.replace(/<<</g, '‹‹‹').replace(/>>>/g, '›››');
}

export interface PromptParts {
  task: string;
  now: string;
  title: string;
  note: string;
  goal?: string;
  target?: TargetBlock[];
  existing?: string[];
  quote?: string;
  thread?: { author: 'user' | 'ai'; text: string; svg?: string | null }[];
  message?: string;
  brief?: string;
  excerpts?: string[];
  web?: Source[];
}

/** One user message made of tagged sections, in a stable order. */
export function buildUserPrompt(p: PromptParts): string {
  const out: string[] = [];
  const add = (tag: PromptTag, body: string) => out.push(section(tag, body));
  add(PROMPT_TAGS.task, p.task);
  add(PROMPT_TAGS.now, `${p.now} (the current date and time; not part of the note)`);
  add(PROMPT_TAGS.title, material(p.title.trim() || '(untitled)'));
  if (p.goal?.trim()) add(PROMPT_TAGS.goal, material(p.goal.trim()));
  add(PROMPT_TAGS.note, material(p.note));
  if (p.excerpts?.length) {
    add(PROMPT_TAGS.excerpts, p.excerpts.map((e, i) => `(excerpt ${i + 1})\n${material(e)}`).join('\n\n'));
  }
  if (p.target) add(PROMPT_TAGS.target, formatTargets(p.target.map((t) => ({ blockId: t.blockId, text: material(t.text) }))));
  if (p.existing?.length) add(PROMPT_TAGS.existing, p.existing.map((q) => `- ${material(q).replace(/\n+/g, ' ')}`).join('\n'));
  if (p.quote !== undefined) add(PROMPT_TAGS.quote, material(p.quote));
  if (p.thread?.length) {
    add(
      PROMPT_TAGS.thread,
      p.thread
        .map((m) => `${m.author}: ${material(m.text).replace(/\n+/g, ' ')}${m.svg ? ' [drew a diagram]' : ''}`)
        .join('\n'),
    );
  }
  if (p.brief?.trim()) add(PROMPT_TAGS.brief, material(p.brief.trim()));
  if (p.web?.length) add(PROMPT_TAGS.web, material(formatSources(p.web)));
  if (p.message?.trim()) add(PROMPT_TAGS.message, material(p.message.trim()));
  return out.join('\n\n');
}

/** THREAD lines for a stored thread. */
export function threadLines(t: Thought): PromptParts['thread'] {
  return t.messages.map((m) => ({ author: m.author, text: m.text, svg: m.svg }));
}
