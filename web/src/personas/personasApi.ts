// OWNER: S12 personas. Client calls for persona routes, including the S12 additions that are
// not in web/src/lib/api.ts (archived list, unarchive, duplicate, read one version).
import { request, api } from '../lib/api';
import type { PersonaList, PersonaResponse } from '../../../shared/api';
import type { PersonaVersion } from '../../../shared/types';

const enc = encodeURIComponent;

export const personasApi = {
  list: () => api.personas(),
  create: api.createPersona,
  update: api.updatePersona,
  archive: api.deletePersona,
  versions: api.personaVersions,
  restore: api.restorePersona,
  listWithArchived: () => request<PersonaList>('GET', '/api/personas?archived=1'),
  unarchive: (id: string) => request<PersonaResponse>('POST', `/api/personas/${enc(id)}/unarchive`, {}),
  duplicate: (id: string) => request<PersonaResponse>('POST', `/api/personas/${enc(id)}/duplicate`, {}),
  version: (versionId: string) => request<{ version: PersonaVersion }>('GET', `/api/persona-versions/${enc(versionId)}`),
};
