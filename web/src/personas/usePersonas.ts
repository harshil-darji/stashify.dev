// OWNER: S12 personas. Frozen export used by S10 (persona picker).
import type { Persona } from '../../../shared/types';

export function usePersonas(): { personas: Persona[]; loading: boolean; reload(): void } {
  return { personas: [], loading: false, reload: () => {} }; // TODO(S12)
}
