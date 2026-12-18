// OWNER: S19 app-shell (planner contract). Typed client for every route in shared/api.ts.
// Frozen: slices may ADD functions (in their own files, using `request`), never change these.
import {
  ROUTES,
  type ChatHistory, type DevLoginRequest, type DevLoginResponse, type FolderCreate, type FolderList,
  type FolderPatch, type MagicRequest, type MagicResponse, type MeResponse, type MemoryList, type NoteCreate,
  type NoteList, type NoteListQuery, type NotePatch, type NoteResponse, type NoteTextResponse, type NoteWithState,
  type PersonaInput, type PersonaList, type PersonaResponse, type PersonaVersions, type PublicShare,
  type SearchResponse, type SettingsPatch, type SettingsResponse, type ShareCreate, type ShareState,
  type SpeakRequest, type SpeakStatus, type SyncRequest, type SyncResponse, type ThoughtBulkStatus, type ThoughtList, type ThoughtPatch,
  type ThoughtResponse, type WelcomeResponse, type AssetResponse,
} from '../../../shared/api';
import type { AiRequest, AiResponse } from '../../../shared/ai';
import type { AiStatus, Folder, Memory } from '../../../shared/types';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public body: unknown) {
    super(message);
  }
}

/** Called on any 401 so the shell can route to sign-in. */
let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorized = fn;
}

export async function request<T>(method: string, path: string, body?: unknown, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    ...init,
  });
  if (res.status === 401 && onUnauthorized) onUnauthorized();
  const text = await res.text();
  const data = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    const d = (data ?? {}) as { error?: string; message?: string };
    throw new ApiError(res.status, d.error ?? 'error', d.message ?? res.statusText, data);
  }
  return data as T;
}

const qs = (o: Record<string, unknown>): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

export const api = {
  // auth
  me: () => request<MeResponse>('GET', ROUTES.auth.me),
  devLogin: (b: DevLoginRequest) => request<DevLoginResponse>('POST', ROUTES.auth.devLogin, b),
  magicRequest: (b: MagicRequest) => request<MagicResponse>('POST', ROUTES.auth.magicRequest, b),
  signout: () => request<{ ok: true }>('POST', ROUTES.auth.signout, {}),
  // settings + memory
  settings: () => request<SettingsResponse>('GET', ROUTES.settings),
  patchSettings: (b: SettingsPatch) => request<SettingsResponse>('PATCH', ROUTES.settings, b),
  memory: () => request<MemoryList>('GET', ROUTES.memory),
  addMemory: (text: string) => request<{ item: Memory }>('POST', ROUTES.memory, { text }),
  patchMemory: (id: string, text: string) => request<{ item: Memory }>('PATCH', ROUTES.memoryItem(id), { text }),
  deleteMemory: (id: string) => request<{ ok: true }>('DELETE', ROUTES.memoryItem(id)),
  // folders
  folders: () => request<FolderList>('GET', ROUTES.folders),
  createFolder: (b: FolderCreate) => request<{ folder: Folder }>('POST', ROUTES.folders, b),
  patchFolder: (id: string, b: FolderPatch) => request<{ folder: Folder }>('PATCH', ROUTES.folder(id), b),
  deleteFolder: (id: string) => request<{ ok: true }>('DELETE', ROUTES.folder(id)),
  // notes
  notes: (q: NoteListQuery = {}) => request<NoteList>('GET', ROUTES.notes + qs({ ...q })),
  createNote: (b: NoteCreate = {}) => request<NoteWithState>('POST', ROUTES.notes, b),
  note: (id: string) => request<NoteWithState>('GET', ROUTES.note(id)),
  patchNote: (id: string, b: NotePatch) => request<NoteResponse>('PATCH', ROUTES.note(id), b),
  deleteNote: (id: string) => request<{ ok: true }>('DELETE', ROUTES.note(id)),
  restoreNote: (id: string) => request<NoteResponse>('POST', ROUTES.noteRestore(id), {}),
  duplicateNote: (id: string) => request<NoteWithState>('POST', ROUTES.noteDuplicate(id), {}),
  sync: (id: string, b: SyncRequest) => request<SyncResponse>('POST', ROUTES.noteSync(id), b),
  noteText: (id: string) => request<NoteTextResponse>('GET', ROUTES.noteText(id)),
  search: (q: string) => request<SearchResponse>('GET', ROUTES.search + qs({ q })),
  // thoughts
  thoughts: (noteId: string) => request<ThoughtList>('GET', ROUTES.noteThoughts(noteId)),
  patchThought: (id: string, b: ThoughtPatch) => request<ThoughtResponse>('PATCH', ROUTES.thought(id), b),
  setThoughtsStatus: (noteId: string, b: ThoughtBulkStatus) => request<ThoughtList>('POST', ROUTES.noteThoughtsStatus(noteId), b),
  deleteThought: (id: string) => request<{ ok: true }>('DELETE', ROUTES.thought(id)),
  thoughtToNote: (id: string) => request<NoteWithState>('POST', ROUTES.thoughtToNote(id), {}),
  // ai (non-streaming; streaming lives in web/src/ai/client.ts)
  ai: (b: AiRequest) => request<AiResponse>('POST', ROUTES.ai, { ...b, stream: false }),
  aiStatus: () => request<AiStatus>('GET', ROUTES.aiStatus),
  // chat (POST is SSE: see web/src/chat)
  chatHistory: (noteId: string) => request<ChatHistory>('GET', ROUTES.noteChat(noteId)),
  clearChat: (noteId: string) => request<{ ok: true }>('DELETE', ROUTES.noteChat(noteId)),
  // personas
  personas: () => request<PersonaList>('GET', ROUTES.personas),
  createPersona: (b: PersonaInput) => request<PersonaResponse>('POST', ROUTES.personas, b),
  updatePersona: (id: string, b: PersonaInput) => request<PersonaResponse>('PUT', ROUTES.persona(id), b),
  deletePersona: (id: string) => request<{ ok: true }>('DELETE', ROUTES.persona(id)),
  personaVersions: (id: string) => request<PersonaVersions>('GET', ROUTES.personaVersions(id)),
  restorePersona: (id: string, versionId: string) => request<PersonaResponse>('POST', ROUTES.personaRestore(id), { versionId }),
  // shares
  share: (noteId: string) => request<ShareState>('GET', ROUTES.noteShare(noteId)),
  createShare: (noteId: string, b: ShareCreate) => request<ShareState>('POST', ROUTES.noteShare(noteId), b),
  revokeShare: (noteId: string) => request<{ ok: true }>('DELETE', ROUTES.noteShare(noteId)),
  publicShare: (token: string) => request<PublicShare>('GET', ROUTES.publicShare(token)),
  // assets
  uploadAsset: async (file: Blob, noteId: string | null): Promise<AssetResponse> =>
    request<AssetResponse>('POST', ROUTES.assets + qs({ noteId }), undefined, {
      body: file,
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
    }),
  // voice
  speakStatus: () => request<SpeakStatus>('GET', ROUTES.speak),
  speak: async (b: SpeakRequest): Promise<Blob> => {
    const res = await fetch(ROUTES.speak, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b),
    });
    if (!res.ok) throw new ApiError(res.status, 'speak_failed', 'Speech is unavailable.', null);
    return res.blob();
  },
  // welcome
  welcome: () => request<WelcomeResponse>('POST', ROUTES.welcome, {}),
};
