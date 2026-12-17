// OWNER: S12 personas. Frozen export used by S10 (persona picker).
// One shared store, so a reviewer created or edited in Settings shows up in every picker at once.
import { useEffect } from 'react';
import { createStore, useStore } from '../lib/store';
import type { Persona } from '../../../shared/types';
import { personasApi } from './personasApi';

export interface PersonasState {
  /** Every persona the user can see, archived included (built-ins first). */
  all: Persona[];
  /** The usable ones: not archived. What pickers show. */
  active: Persona[];
  loading: boolean;
  loaded: boolean;
  error: string | null;
}

export const personasStore = createStore<PersonasState>({ all: [], active: [], loading: false, loaded: false, error: null });

let inflight: Promise<void> | null = null;

/** Put a known list into the store (keeps `active` in step with `all`). */
export function setPersonas(all: Persona[]): void {
  personasStore.patch({ all, active: all.filter((p) => !p.archived), loaded: true, loading: false, error: null });
}

/** Replace or add one persona after a write, without a round trip. */
export function upsertPersona(p: Persona): void {
  const all = personasStore.get().all;
  const i = all.findIndex((x) => x.id === p.id);
  setPersonas(i === -1 ? [...all, p] : all.map((x) => (x.id === p.id ? p : x)));
}

/** Fetch the list again. Concurrent calls share one request. */
export function reloadPersonas(): Promise<void> {
  if (inflight) return inflight;
  personasStore.patch({ loading: true });
  inflight = personasApi
    .listWithArchived()
    .then((r) => setPersonas(r.personas))
    .catch((e: unknown) => {
      personasStore.patch({ loading: false, error: e instanceof Error ? e.message : 'Could not load reviewers.' });
    })
    .finally(() => { inflight = null; });
  return inflight;
}

/** For tests: forget everything. */
export function resetPersonasStore(): void {
  inflight = null;
  personasStore.set({ all: [], active: [], loading: false, loaded: false, error: null });
}

/** Full store state (archived included). Loads on first use. */
export function usePersonasState(): PersonasState {
  const state = useStore(personasStore, (s) => s);
  useEffect(() => {
    const s = personasStore.get();
    if (!s.loaded && !s.loading) void reloadPersonas();
  }, []);
  return state;
}

export function usePersonas(): { personas: Persona[]; loading: boolean; reload(): void } {
  const s = usePersonasState();
  return { personas: s.active, loading: s.loading || (!s.loaded && !s.error), reload: () => { void reloadPersonas(); } };
}
