// OWNER: S12 personas. Frozen export used by S05 prompts and S11 chat.
import type { Ctx } from '../lib/http';
import type { PersonaVersion } from '../../shared/types';

/**
 * The current version of the persona a note uses: the note's persona if the user may use it
 * (built-in or own, not archived), otherwise the default built-in reader. Never null once
 * S12 has seeded built-ins; returns null only before seeding (tests with a bare DB).
 */
export function resolvePersona(_ctx: Ctx, _userId: string, _personaId: string | null): PersonaVersion | null {
  return null; // TODO(S12)
}

/** Idempotently insert/refresh built-in personas. Called by S01 at startup? No: by S12's router factory. */
export function seedBuiltinPersonas(_ctx: Ctx): void {
  // TODO(S12)
}
