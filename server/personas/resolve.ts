// OWNER: S12 personas. Frozen export used by S05 prompts and S11 chat.
import type { Ctx } from '../lib/http';
import type { PersonaVersion } from '../../shared/types';
import { defaultPersonaVersion, seedBuiltins, usableCurrentVersion } from './repo';

/**
 * The current version of the persona a note uses: the note's persona if the user may use it
 * (built-in or own, not archived), otherwise the default built-in reader. Never null once
 * S12 has seeded built-ins; returns null only before seeding (tests with a bare DB).
 *
 * Callers that persist a thread should store both `personaId` and `id` (the version id) from
 * the result, so the thread keeps pointing at the exact wording it was written under.
 */
export function resolvePersona(ctx: Ctx, userId: string, personaId: string | null): PersonaVersion | null {
  try {
    seedBuiltins(ctx);
  } catch {
    // A bare or read-only DB: fall through and answer with whatever is there.
  }
  return usableCurrentVersion(ctx, userId, personaId) ?? defaultPersonaVersion(ctx);
}

/** Idempotently insert/refresh built-in personas. Called by S12's router factory and lazily by resolvePersona. */
export function seedBuiltinPersonas(ctx: Ctx): void {
  seedBuiltins(ctx, true);
}
