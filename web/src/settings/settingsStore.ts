// OWNER: S14 settings-memory. Client state for the settings dialog, plus the one place that
// writes prefs: optimistic, applied live, saved in the background, reverted calmly on failure.
import { createStore } from '../lib/store';
import { request, api } from '../lib/api';
import { ROUTES } from '../../../shared/api';
import type { Memory, Prefs } from '../../../shared/types';
import { sessionStore } from '../state/session';
import { applyPrefs } from './applyPrefs';
import {
  DELETE_ACCOUNT_PATH, type SettingsPatchExt, type SettingsResponseExt,
} from '../../../server/settings/contract';

export interface SettingsState {
  data: SettingsResponseExt | null;
  loadError: string | null;
  /** One calm line shown at the bottom of the dialog; null when all is well. */
  notice: string | null;
  memories: Memory[] | null;
}

export const settingsStore = createStore<SettingsState>({ data: null, loadError: null, notice: null, memories: null });

export const settingsApi = {
  get: () => request<SettingsResponseExt>('GET', ROUTES.settings),
  patch: (b: SettingsPatchExt) => request<SettingsResponseExt>('PATCH', ROUTES.settings, b),
  deleteAccount: (email: string) => request<{ ok: true }>('POST', DELETE_ACCOUNT_PATH, { email }),
};

function adopt(data: SettingsResponseExt, opts: { keepLocalPrefs?: boolean } = {}): void {
  const prefs = opts.keepLocalPrefs ? { ...data.prefs, ...pending } : data.prefs;
  const merged = { ...data, prefs };
  settingsStore.patch({ data: merged, loadError: null });
  sessionStore.patch({ prefs, displayName: data.profile.displayName, onboarded: data.onboarded });
  applyPrefs(prefs);
}

export async function loadSettings(): Promise<void> {
  try {
    adopt(await settingsApi.get(), { keepLocalPrefs: true });
  } catch (e) {
    settingsStore.patch({ loadError: (e as Error).message || 'Settings could not load.' });
  }
}

export function setNotice(notice: string | null): void {
  settingsStore.patch({ notice });
}

// ---------- prefs ----------
let pending: Partial<Prefs> = {};
let timer: ReturnType<typeof setTimeout> | null = null;
let inflight: Promise<void> | null = null;
/** Last prefs the server confirmed; the fallback when a save fails. */
let confirmed: Prefs | null = null;

export const PREF_SAVE_DELAY_MS = 350;

/** Change one pref: applied to the page at once, saved shortly after. */
export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): void {
  const current = sessionStore.get().prefs;
  if (!confirmed) confirmed = settingsStore.get().data?.prefs ?? current;
  const next = { ...current, [key]: value } as Prefs;
  sessionStore.patch({ prefs: next });
  const data = settingsStore.get().data;
  if (data) settingsStore.patch({ data: { ...data, prefs: next } });
  applyPrefs(next);
  pending = { ...pending, [key]: value };
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { void flushPrefs(); }, PREF_SAVE_DELAY_MS);
}

/** Save queued pref changes now (also called when the dialog closes). */
export async function flushPrefs(): Promise<void> {
  if (timer) { clearTimeout(timer); timer = null; }
  if (inflight) await inflight;
  if (Object.keys(pending).length === 0) return;
  const batch = pending;
  pending = {};
  inflight = (async () => {
    try {
      const res = await settingsApi.patch({ prefs: batch });
      confirmed = res.prefs;
      adopt(res, { keepLocalPrefs: true });
      if (settingsStore.get().notice?.startsWith('That change')) setNotice(null);
    } catch {
      // Put the page back the way the server has it; writing is unaffected.
      const back = { ...(confirmed ?? sessionStore.get().prefs), ...pending };
      sessionStore.patch({ prefs: back });
      const data = settingsStore.get().data;
      if (data) settingsStore.patch({ data: { ...data, prefs: back } });
      applyPrefs(back);
      setNotice('That change did not save. Check your connection and try again.');
    } finally {
      inflight = null;
    }
  })();
  await inflight;
}

/** Patch profile / own-AI fields (not prefs). Throws so the form can show the message. */
export async function patchSettings(b: SettingsPatchExt): Promise<SettingsResponseExt> {
  const res = await settingsApi.patch(b);
  adopt(res, { keepLocalPrefs: true });
  return res;
}

// ---------- memory ----------
export async function loadMemories(): Promise<void> {
  const r = await api.memory();
  settingsStore.patch({ memories: r.items });
}

/** Called by chat (S11) after it saves a memory, so an open dialog shows it at once. */
export function noteMemoryAdded(item: Memory): void {
  const list = settingsStore.get().memories;
  if (!list || list.some((m) => m.id === item.id)) return;
  settingsStore.patch({ memories: [...list, item] });
}

/** Test hook. */
export function resetSettingsState(): void {
  if (timer) clearTimeout(timer);
  timer = null; pending = {}; inflight = null; confirmed = null;
  settingsStore.set({ data: null, loadError: null, notice: null, memories: null });
}
