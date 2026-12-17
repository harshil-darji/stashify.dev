// OWNER: S12 personas. Versioned reviewer personas.
//
//   GET    /api/personas[?archived=1]          PersonaList (built-ins + own; archived only when asked)
//   POST   /api/personas                       PersonaInput -> PersonaResponse (201, v1)
//   GET    /api/personas/:id                   PersonaResponse
//   PUT    /api/personas/:id                   PersonaInput -> PersonaResponse (new version)
//   DELETE /api/personas/:id                   {ok} (archive; versions and threads are kept)
//   POST   /api/personas/:id/unarchive         PersonaResponse            (S12 addition)
//   POST   /api/personas/:id/duplicate         PersonaResponse (201)      (S12 addition)
//   GET    /api/personas/:id/versions          PersonaVersions (newest first)
//   POST   /api/personas/:id/restore           PersonaRestore -> PersonaResponse (new version)
//   GET    /api/persona-versions/:versionId    { version: PersonaVersion } (S12 addition)
//
// Built-ins are readable and duplicable but never writable: writes to them are 404, like any
// persona the user does not own (404, never 403).
import { Router } from 'express';
import type { Ctx } from '../lib/http';
import { currentUser, h, notFound } from '../lib/http';
import type { PersonaList, PersonaResponse, PersonaVersions } from '../../shared/api';
import type { PersonaVersion } from '../../shared/types';
import { seedBuiltinPersonas } from '../personas/resolve';
import {
  createPersona, duplicatePersona, getPersona, getPersonaVersion, listPersonas, listVersions,
  parsePersonaInput, restoreVersion, setArchived, updatePersona,
} from '../personas/repo';

/** Extra route paths added by S12 (not in shared/api.ts ROUTES). */
export const PERSONA_EXTRA_ROUTES = {
  unarchive: (id: string) => `/api/personas/${id}/unarchive`,
  duplicate: (id: string) => `/api/personas/${id}/duplicate`,
  version: (versionId: string) => `/api/persona-versions/${versionId}`,
} as const;

export function personasRouter(ctx: Ctx): Router {
  seedBuiltinPersonas(ctx);
  const r = Router();
  const p = (req: { params: Record<string, string | string[] | undefined> }, key: string): string => {
    const v = req.params[key];
    return typeof v === 'string' ? v : '';
  };

  r.get('/api/personas', h((req, res) => {
    const user = currentUser(res);
    const flag = String(req.query.archived ?? '');
    const body: PersonaList = { personas: listPersonas(ctx, user.id, { includeArchived: flag === '1' || flag === 'true' }) };
    res.json(body);
  }));

  r.post('/api/personas', h((req, res) => {
    const user = currentUser(res);
    const body: PersonaResponse = { persona: createPersona(ctx, user.id, parsePersonaInput(req.body)) };
    res.status(201).json(body);
  }));

  r.get('/api/personas/:id', h((req, res) => {
    const user = currentUser(res);
    const body: PersonaResponse = { persona: getPersona(ctx, user.id, p(req, 'id')) };
    res.json(body);
  }));

  r.put('/api/personas/:id', h((req, res) => {
    const user = currentUser(res);
    // Ownership is checked before validation so a foreign id never leaks via a 400.
    const id = p(req, 'id');
    getOwnedOr404(ctx, user.id, id);
    const body: PersonaResponse = { persona: updatePersona(ctx, user.id, id, parsePersonaInput(req.body)) };
    res.json(body);
  }));

  r.delete('/api/personas/:id', h((req, res) => {
    const user = currentUser(res);
    setArchived(ctx, user.id, p(req, 'id'), true);
    res.json({ ok: true });
  }));

  r.post('/api/personas/:id/unarchive', h((req, res) => {
    const user = currentUser(res);
    const body: PersonaResponse = { persona: setArchived(ctx, user.id, p(req, 'id'), false) };
    res.json(body);
  }));

  r.post('/api/personas/:id/duplicate', h((req, res) => {
    const user = currentUser(res);
    const body: PersonaResponse = { persona: duplicatePersona(ctx, user.id, p(req, 'id')) };
    res.status(201).json(body);
  }));

  r.get('/api/personas/:id/versions', h((req, res) => {
    const user = currentUser(res);
    const body: PersonaVersions = { versions: listVersions(ctx, user.id, p(req, 'id')) };
    res.json(body);
  }));

  r.post('/api/personas/:id/restore', h((req, res) => {
    const user = currentUser(res);
    const versionId = (req.body as { versionId?: unknown } | undefined)?.versionId;
    const body: PersonaResponse = { persona: restoreVersion(ctx, user.id, p(req, 'id'), versionId) };
    res.json(body);
  }));

  r.get('/api/persona-versions/:versionId', h((req, res) => {
    const user = currentUser(res);
    const version = getPersonaVersion(ctx, user.id, p(req, 'versionId'));
    if (!version) throw notFound('That version was not found.');
    const body: { version: PersonaVersion } = { version };
    res.json(body);
  }));

  return r;
}

function getOwnedOr404(ctx: Ctx, userId: string, id: string): void {
  const persona = getPersona(ctx, userId, id);
  if (persona.builtin || persona.ownerId !== userId) throw notFound('That reviewer was not found.');
}
