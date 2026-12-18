// OWNER: planner contract. Every HTTP route, its path and its JSON types.
// Frozen: builders may ADD optional fields or ADD new routes (report them), never rename.
// All routes except /api/auth/*, /api/public/*, /api/health require a session cookie and
// are scoped to the signed-in user: another user's id returns 404 (never 403, never data).

import type {
  AiStatus, Asset, Block, ChatMessage, Folder, ID, Memory, NoteMeta, NoteSummary, Persona,
  PersonaVersion, Prefs, ReadMode, Share, Thought, ThoughtStatus, User, Eagerness,
} from './types';
import type { AuthState } from './auth';

export interface ApiError {
  error: string;
  message: string;
}

// ---------- auth ----------
export interface AuthProviders {
  google: boolean;
  magicLink: boolean;
  dev: boolean;
}
export interface MeResponse {
  user: User | null;
  providers: AuthProviders;
  /** Sign-in facts (owner setup, password, pairing, role). */
  auth?: AuthState;
}
export interface DevLoginRequest { email: string; name?: string }
export interface DevLoginResponse { user: User }
export interface MagicRequest { email: string; redirectTo?: string }
/** devLink present only when dev exposure is enabled (non-production). */
export interface MagicResponse { ok: true; devLink?: string }

// ---------- settings / profile ----------
export interface SettingsResponse {
  profile: { displayName: string | null; email: string; avatarUrl: string | null };
  prefs: Prefs;
  /** First-run name prompt has been answered or skipped. */
  onboarded: boolean;
  /** The user saved their own OpenAI-compatible key (never returned). */
  hasOwnKey: boolean;
}
export interface SettingsPatch {
  displayName?: string | null;
  prefs?: Partial<Prefs>;
  onboarded?: boolean;
  /** Own API key for the configured OpenAI-compatible endpoint; null clears it. */
  openaiKey?: string | null;
}

// ---------- memory ----------
export interface MemoryList { items: Memory[] }
export interface MemoryCreate { text: string }
export interface MemoryPatch { text: string }

// ---------- folders ----------
export interface FolderList { folders: Folder[] }
export interface FolderCreate { name: string }
export interface FolderPatch { name?: string; sortOrder?: number }

// ---------- notes ----------
export interface NoteListQuery {
  folderId?: ID | 'none';
  q?: string;
  sort?: 'edited' | 'title';
  limit?: number;
  cursor?: string;
}
export interface NoteList { notes: NoteSummary[]; nextCursor: string | null; total: number }
export interface NoteCreate {
  /** Client may pick the id (lets a new note be created offline and synced later). */
  id?: ID;
  title?: string;
  folderId?: ID | null;
  /** "Folder / Name" from quick find: creates the folder if missing. Overrides title/folderId. */
  path?: string;
  /** Initial content as Markdown (used by "make a note" and imports). */
  markdown?: string;
}
/** state: base64 Yjs update encoding the full document (Y.encodeStateAsUpdate). */
export interface NoteWithState { note: NoteMeta; state: string }
export interface NotePatch {
  folderId?: ID | null;
  readMode?: ReadMode;
  goal?: string;
  personaId?: ID | null;
  webEnabled?: boolean;
  voiceEnabled?: boolean;
  cowriter?: boolean;
}
export interface NoteResponse { note: NoteMeta }

/**
 * Yjs sync over plain HTTP (one round trip):
 *  client sends its pending update (or null) + its state vector;
 *  server merges, stores, and returns everything the client is missing.
 */
export interface SyncRequest { update: string | null; stateVector: string }
export interface SyncResponse { update: string | null; revision: number; note: NoteMeta }

/** Server-derived plain text of a note (title lives in Y.Text "title", body in XmlFragment "default"). */
export interface NoteTextResponse { title: string; blocks: Block[]; text: string }

export interface SearchResponse { results: { noteId: ID; title: string; snippet: string; folderId: ID | null }[] }

// ---------- thoughts ----------
export interface ThoughtList { thoughts: Thought[] }
export interface ThoughtPatch { status?: ThoughtStatus; pinned?: boolean }
export interface ThoughtResponse { thought: Thought }
/** Change many of one note's threads at once (Resolve all, Dismiss all, and their Undo). */
export interface ThoughtBulkStatus { ids: ID[]; status: ThoughtStatus }

// ---------- chat ----------
export interface ChatHistory { messages: ChatMessage[] }

// ---------- personas ----------
export interface PersonaList { personas: Persona[] }
export interface PersonaInput {
  name: string;
  tagline: string;
  approach: string;
  eagerness: Eagerness;
  defaultVoice?: string | null;
}
export interface PersonaResponse { persona: Persona }
export interface PersonaVersions { versions: PersonaVersion[] }
export interface PersonaRestore { versionId: ID }

// ---------- shares ----------
export interface ShareState { share: Share | null; url: string | null }
export interface ShareCreate { withThoughts: boolean }
export interface PublicShare {
  title: string;
  state: string; // base64 Yjs update
  thoughts: Thought[] | null; // only open+resolved, only when withThoughts
  authorName: string | null;
  updatedAt: number;
}

// ---------- assets ----------
export interface AssetResponse { asset: Asset }

// ---------- voice ----------
export interface SpeakStatus { available: boolean; voices: string[] }
export interface SpeakRequest { text: string; voice?: string | null; speed?: number }

// ---------- welcome ----------
export interface WelcomeResponse { note: NoteMeta; created: boolean }

export type { AiStatus };

/** Route paths. Use these everywhere (server routers and client). */
export const ROUTES = {
  health: '/api/health',
  auth: {
    me: '/api/auth/me',
    devLogin: '/api/auth/dev-login',
    magicRequest: '/api/auth/magic/request',
    magicVerify: '/api/auth/magic/verify', // GET ?token=  -> 302
    googleStart: '/api/auth/google/start', // GET ?redirectTo= -> 302
    googleCallback: '/api/auth/google/callback', // GET ?code&state -> 302
    signout: '/api/auth/signout',
  },
  settings: '/api/settings',
  memory: '/api/memory',
  memoryItem: (id: ID) => `/api/memory/${id}`,
  folders: '/api/folders',
  folder: (id: ID) => `/api/folders/${id}`,
  notes: '/api/notes',
  note: (id: ID) => `/api/notes/${id}`,
  noteSync: (id: ID) => `/api/notes/${id}/sync`,
  noteText: (id: ID) => `/api/notes/${id}/text`,
  noteDuplicate: (id: ID) => `/api/notes/${id}/duplicate`,
  noteRestore: (id: ID) => `/api/notes/${id}/restore`, // undo a delete (POST)
  noteThoughts: (id: ID) => `/api/notes/${id}/thoughts`,
  noteThoughtsStatus: (id: ID) => `/api/notes/${id}/thoughts/status`, // POST ThoughtBulkStatus -> ThoughtList (the changed ones)
  noteChat: (id: ID) => `/api/notes/${id}/chat`,
  noteShare: (id: ID) => `/api/notes/${id}/share`,
  search: '/api/search', // GET ?q=
  thought: (id: ID) => `/api/thoughts/${id}`,
  thoughtToNote: (id: ID) => `/api/thoughts/${id}/to-note`,
  ai: '/api/ai',
  aiStatus: '/api/ai/status',
  personas: '/api/personas',
  persona: (id: ID) => `/api/personas/${id}`,
  personaVersions: (id: ID) => `/api/personas/${id}/versions`,
  personaRestore: (id: ID) => `/api/personas/${id}/restore`,
  publicShare: (token: string) => `/api/public/shares/${token}`,
  assets: '/api/assets', // POST raw image body, ?noteId=
  asset: (id: ID) => `/api/assets/${id}`, // GET (owner, or ?share=<token> if note shared)
  speak: '/api/speak',
  welcome: '/api/welcome',
} as const;

/** Client-side page paths. */
export const PAGES = {
  home: '/',
  signin: '/signin',
  note: (id: ID) => `/n/${id}`,
  library: '/library',
  settings: (section?: string) => (section ? `/settings/${section}` : '/settings'),
  share: (token: string) => `/s/${token}`,
} as const;
