// OWNER: planner contract. Frozen: builders may ADD optional fields only, and must
// tell the coordinator in their final report when they do.

import type { ToolEffect, ToolApproval } from './connectors';   // type-only; a cycle is fine
import type { CliEngine } from './aiEngine';

export type ID = string;
/** Unix epoch milliseconds. */
export type Millis = number;

// ---------- users, settings ----------
export interface User {
  id: ID;
  email: string;
  displayName: string | null;
  avatarUrl: string | null;
  createdAt: Millis;
}

export type ReadMode = 'auto' | 'ask'; // "Reads along" | "Only when asked"
export type Pace = 'regular' | 'slow';
export type Placement = 'both' | 'right' | 'marks';
export type ThemePref = 'system' | 'light' | 'dark';
export type TextSize = 'small' | 'regular' | 'large';
export type AiLettering = 'serif' | 'sans';
export const INK_COLORS = ['graphite', 'indigo', 'moss', 'rust', 'plum', 'teal', 'ochre'] as const;
export type InkColor = (typeof INK_COLORS)[number];

export interface Prefs {
  defaultMode: ReadMode;
  pace: Pace;
  placement: Placement;
  theme: ThemePref;
  textSize: TextSize;
  /** Column width in px, 560..880. */
  pageWidth: number;
  aiLettering: AiLettering;
  inkColor: InkColor;
  voiceName: string | null;
  /** 0.75..1.5 */
  voiceSpeed: number;
  autoSpeak: boolean;
  /** New notes start with web lookup on. */
  webDefault: boolean;
  /** Side chat may search the user's other notes. */
  workspaceSearch: boolean;
}

export const DEFAULT_PREFS: Prefs = {
  defaultMode: 'auto',
  pace: 'regular',
  placement: 'both',
  theme: 'system',
  textSize: 'regular',
  pageWidth: 680,
  aiLettering: 'serif',
  inkColor: 'graphite',
  voiceName: null,
  voiceSpeed: 1,
  autoSpeak: false,
  webDefault: false,
  workspaceSearch: false,
};

/** Idle wait before a read, per pace. */
export const READ_IDLE_MS: Record<Pace, number> = { regular: 1600, slow: 3200 };

// ---------- library ----------
export interface Folder {
  id: ID;
  name: string;
  sortOrder: number;
  createdAt: Millis;
}

export interface NoteMeta {
  id: ID;
  folderId: ID | null;
  title: string;
  readMode: ReadMode;
  /** Per-note goal, e.g. "Quiz me, don't give me answers." Empty string = none. */
  goal: string;
  personaId: ID | null;
  webEnabled: boolean;
  voiceEnabled: boolean;
  /** Co-writer mode: the AI may draft, rewrite and expand text in this note. Off by default. */
  cowriter: boolean;
  isWelcome: boolean;
  /** Bumped on every server-side merge of a Yjs update. */
  revision: number;
  createdAt: Millis;
  updatedAt: Millis;
}

export interface NoteSummary {
  id: ID;
  title: string;
  folderId: ID | null;
  updatedAt: Millis;
  snippet: string;
  openThoughts: number;
}

/** A top-level block of a note, as plain text, keyed by its stable block id. */
export interface Block {
  blockId: string;
  /** ProseMirror node type name: paragraph, heading, codeBlock, blockquote, bulletList, table, ... */
  type: string;
  text: string;
}

// ---------- threads ("thoughts") ----------
export type ThoughtKind = 'question' | 'remark' | 'answer' | 'sketch';
export type ThoughtStatus = 'open' | 'resolved' | 'dismissed';
export type ThoughtOrigin = 'read' | 'ask' | 'answer' | 'visualize' | 'welcome';

export interface Source {
  /** Stable index within one answer, rendered as [n]. */
  n: number;
  url: string;
  title: string;
  snippet?: string;
}

export interface ThoughtMessage {
  id: ID;
  thoughtId: ID;
  author: 'user' | 'ai';
  text: string;
  /** Sanitised-on-render SVG diagram, if this message is a drawing. */
  svg: string | null;
  sources: Source[];
  createdAt: Millis;
}

export interface Thought {
  id: ID;
  noteId: ID;
  kind: ThoughtKind;
  status: ThoughtStatus;
  pinned: boolean;
  origin: ThoughtOrigin;
  /** Exact text the thread is about (one sentence or a selection). */
  quote: string;
  /** Block the quote was found in when created (search hint, not authoritative). */
  blockId: string | null;
  /** Which occurrence of `quote` inside that block (0-based), for repeated phrases. */
  occurrence: number;
  personaId: ID | null;
  personaVersionId: ID | null;
  createdAt: Millis;
  updatedAt: Millis;
  messages: ThoughtMessage[];
}

// ---------- side chat ----------
export type ToolName = 'web_search' | 'note_excerpts' | 'workspace_search' | 'memory_write' | 'connector';

/** A tool/search step kept in chat history so later turns still "know" it (weakness 6). */
export interface ToolResult {
  tool: ToolName;
  input: string;
  /** Exactly what the model was shown (text), so it can be replayed into later prompts. */
  output: string;
  at: Millis;
  /** tool === 'connector' only. */
  connector?: {
    connectorId: string; connectionId: ID; name: string; toolName: string;
    effect: ToolEffect; reviewed: boolean; callId: ID;
    status: 'ok' | 'error' | 'denied' | 'expired';
  };
}

export interface ChatMessage {
  id: ID;
  noteId: ID;
  author: 'user' | 'ai';
  text: string;
  svg: string | null;
  sources: Source[];
  toolResults: ToolResult[];
  createdAt: Millis;
  /** Omitted when empty (keeps existing toEqual tests green). */
  approvals?: ToolApproval[];
}

// ---------- personas ----------
export type Eagerness = 'reserved' | 'balanced' | 'eager';

export interface PersonaVersion {
  id: ID;
  personaId: ID;
  version: number;
  /** <= 60 chars */
  name: string;
  /** <= 140 chars */
  tagline: string;
  /** <= 4000 chars: how this reviewer reads and what it cares about. */
  approach: string;
  eagerness: Eagerness;
  defaultVoice: string | null;
  createdAt: Millis;
}

export interface Persona {
  id: ID;
  /** null for built-in personas. */
  ownerId: ID | null;
  builtin: boolean;
  archived: boolean;
  current: PersonaVersion;
}

export const PERSONA_LIMITS = { name: 60, tagline: 140, approach: 4000 } as const;

// ---------- memory ("about you") ----------
export interface Memory {
  id: ID;
  text: string;
  /** 'user' = typed in settings; 'chat' = saved after an explicit "remember…" in chat. */
  source: 'user' | 'chat';
  createdAt: Millis;
  updatedAt: Millis;
}

// ---------- sharing, assets, usage ----------
export interface Share {
  token: string;
  noteId: ID;
  withThoughts: boolean;
  createdAt: Millis;
}

export interface Asset {
  id: ID;
  noteId: ID | null;
  mime: string;
  bytes: number;
  /** Same-origin URL: /api/assets/:id */
  url: string;
  createdAt: Millis;
}

export interface UsageInfo {
  /** Counted responses this period (silence is never counted). */
  used: number;
  limit: number | null;
  remaining: number | null;
  periodStart: Millis;
}

export interface AiStatus {
  enabled: boolean;
  /** A 'cli:<id>' value means the owner's own command-line tool (shared/aiEngine.ts). */
  provider: 'openai' | 'mock' | 'none' | CliEngine;
  model: string | null;
  vision: boolean;
  webSearch: boolean;
  tts: boolean;
  /** Human-readable reason when disabled or limited. */
  message: string | null;
  usage: UsageInfo;
}
