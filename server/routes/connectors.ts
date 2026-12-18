// OWNER: Slice B (connectors server). connectorsRouter is mounted after requireUser;
// connectorsPublicRouter carries only the OAuth callback (it reads the session itself).
import { Router, type Request } from 'express';
import { z } from 'zod';
import { currentUser, h, HttpError, notFound, parseWith, type Ctx } from '../lib/http';
import { tx } from '../db/index';
import { isOwner, requireOwner } from '../auth/roles';
import { userFromRequest } from '../auth/session';
import {
  CONNECTOR_ROUTES,
  type ConnectionResponse, type ConnectorsResponse, type ConnectStartResponse, type CustomServerResponse,
} from '../../shared/connectors';
import { catalogView, loadCatalog } from '../connectors/catalog';
import {
  configuredClientIds, createCustomServer, customServerByUrl, customView, deleteConnection, deleteCustomServer,
  deleteManualClient, getConnection, getCustomServer, listConnectionRows, listCustomServers, loadCredentials,
  requireConnection, resolveTarget, saveManualClient, toView, updateConnection,
  type Target,
} from '../connectors/store';
import { beginConnect, ConnectFailed, finishConnect, redirectUri } from '../connectors/oauth';
import { connectWithoutAuth, connectWithToken, runWhoami } from '../connectors/tokens';
import { NeedsSignInError, refreshConnectionTools, TOOLS_REFETCH_TIMEOUT_MS } from '../connectors/runtime';
import { assertCustomServerUrl, oauthAvailable } from '../connectors/urls';

const CONNECTOR_PARAM_RE = /^(?:custom-[0-9a-f-]{36}|[a-z0-9-]{2,40})$/;

function requireTarget(ctx: Ctx, connectorId: unknown): Target {
  const id = typeof connectorId === 'string' ? connectorId : '';
  const target = CONNECTOR_PARAM_RE.test(id) ? resolveTarget(ctx, id) : null;
  if (!target) throw new HttpError(404, 'unknown_connector', 'There is no such app.');
  return target;
}

const TokenBody = z.object({ token: z.string().trim().min(1).max(4096) });
const ClientBody = z.object({
  clientId: z.string().trim().min(1).max(512),
  clientSecret: z.string().trim().max(1024).nullable().optional(),
});
const CustomBody = z.object({
  name: z.string().trim().min(1).max(80),
  url: z.string().trim().min(1).max(2048),
});
const AccessBody = z.object({ access: z.enum(['off', 'read', 'write']) });

const paramId = (req: Request, key: string): string => String((req.params as Record<string, string>)[key] ?? '');

/** After a fresh OAuth connect: account label and tools, best effort. */
async function settleNewConnection(ctx: Ctx, userId: string, connectionId: string, target: Target): Promise<void> {
  const row = getConnection(ctx, userId, connectionId);
  if (!row) return;
  const whoami = target.entry?.pasteToken?.whoami;
  const creds = loadCredentials(ctx, row);
  if (whoami && creds?.kind === 'oauth') {
    try {
      const r = await runWhoami(ctx, whoami, creds.tokens.access_token, 'Bearer');
      if (r.status === 'ok' && r.label) updateConnection(ctx, row.id, { account_label: r.label });
    } catch { /* label stays empty */ }
  }
  try {
    await refreshConnectionTools(ctx, row, target, { signal: AbortSignal.timeout(TOOLS_REFETCH_TIMEOUT_MS), timeoutMs: TOOLS_REFETCH_TIMEOUT_MS });
  } catch { /* noted on the connection */ }
}

export function connectorsRouter(ctx: Ctx): Router {
  const r = Router();
  loadCatalog(ctx.config); // validate and log CONNECTORS_EXTRA_CATALOG at boot
  const owner = requireOwner(ctx);

  r.get(CONNECTOR_ROUTES.list, (_req, res) => {
    const user = currentUser(res);
    const configured = configuredClientIds(ctx);
    const body: ConnectorsResponse = {
      catalog: loadCatalog(ctx.config).map((e) => catalogView(e, configured.has(e.id))),
      custom: listCustomServers(ctx).map(customView),
      connections: listConnectionRows(ctx, user.id).map((row) => toView(ctx, row)),
      redirectUri: redirectUri(ctx),
      oauthAvailable: oauthAvailable(ctx.config),
      isOwner: isOwner(ctx.db, user.id),
    };
    res.json(body);
  });

  r.post('/api/connectors/custom', owner, h(async (req, res) => {
    const user = currentUser(res);
    const body = parseWith(CustomBody, req.body);
    const u = await assertCustomServerUrl(body.url, { allowLoopback: !!ctx.config.connectors?.allowLoopback });
    const url = u.href;
    if (customServerByUrl(ctx, url)) throw new HttpError(409, 'bad_url', 'That server is already added.');
    const row = createCustomServer(ctx, user.id, body.name, url);
    const out: CustomServerResponse = { server: customView(row) };
    res.status(201).json(out);
  }));

  r.delete('/api/connectors/custom/:id', owner, (req, res) => {
    const id = paramId(req, 'id');
    if (!getCustomServer(ctx, id)) throw notFound('No such server.');
    tx(ctx.db, () => deleteCustomServer(ctx, id));
    res.status(204).end();
  });

  r.post('/api/connectors/:connectorId/connect', h(async (req, res) => {
    const user = currentUser(res);
    const target = requireTarget(ctx, req.params.connectorId);
    let out: ConnectStartResponse;
    const auth = target.custom ? 'custom' : target.entry!.auth;
    if (auth === 'token') {
      throw new HttpError(400, 'bad_request', `Paste a token to connect ${target.name}.`);
    }
    if (auth === 'none' || auth === 'custom') {
      const probe = await connectWithoutAuth(ctx, user.id, target);
      if (probe.status === 'connected') {
        out = { status: 'connected', connection: toView(ctx, probe.connection, target) };
        res.json(out);
        return;
      }
      if (auth === 'none') {
        throw new HttpError(502, 'server_unreachable', `${target.name} asked for a sign-in this app doesn't support.`);
      }
    }
    out = await beginConnect(ctx, user.id, target);
    res.json(out);
  }));

  r.post('/api/connectors/:connectorId/token', h(async (req, res) => {
    const user = currentUser(res);
    const target = requireTarget(ctx, req.params.connectorId);
    if (!target.custom && !target.entry?.pasteToken) {
      throw new HttpError(400, 'bad_request', `${target.name} does not take a pasted token.`);
    }
    const { token } = parseWith(TokenBody, req.body);
    const row = await connectWithToken(ctx, user.id, target, token);
    const out: ConnectionResponse = { connection: toView(ctx, row, target) };
    res.json(out);
  }));

  r.put('/api/connectors/:connectorId/client', owner, (req, res) => {
    const user = currentUser(res);
    const target = requireTarget(ctx, req.params.connectorId);
    if (target.entry?.oauth?.registration !== 'manual') {
      throw new HttpError(400, 'bad_request', `${target.name} does not need a client.`);
    }
    const body = parseWith(ClientBody, req.body);
    saveManualClient(ctx, user.id, target.id, { clientId: body.clientId, clientSecret: body.clientSecret || null });
    res.json({ ok: true });
  });

  r.delete('/api/connectors/:connectorId/client', owner, (req, res) => {
    const target = requireTarget(ctx, req.params.connectorId);
    if (target.entry?.oauth?.registration !== 'manual') {
      throw new HttpError(400, 'bad_request', `${target.name} does not need a client.`);
    }
    deleteManualClient(ctx, target.id);
    res.status(204).end();
  });

  r.patch('/api/connections/:id', (req, res) => {
    const user = currentUser(res);
    const row = requireConnection(ctx, user.id, paramId(req, 'id'));
    const { access } = parseWith(AccessBody, req.body);
    updateConnection(ctx, row.id, { access });
    const out: ConnectionResponse = { connection: toView(ctx, getConnection(ctx, user.id, row.id)!) };
    res.json(out);
  });

  r.post('/api/connections/:id/refresh-tools', h(async (req, res) => {
    const user = currentUser(res);
    const row = requireConnection(ctx, user.id, paramId(req, 'id'));
    const target = resolveTarget(ctx, row.connector_id);
    if (!target) throw new HttpError(404, 'unknown_connector', 'That app is no longer available.');
    if (row.status === 'connected') {
      try {
        await refreshConnectionTools(ctx, row, target);
      } catch (e) {
        if (!(e instanceof NeedsSignInError)) {
          throw new HttpError(502, 'server_unreachable', `Could not load ${target.name}'s tools. Try again in a moment.`);
        }
      }
    }
    const out: ConnectionResponse = { connection: toView(ctx, getConnection(ctx, user.id, row.id)!, target) };
    res.json(out);
  }));

  r.delete('/api/connections/:id', (req, res) => {
    const user = currentUser(res);
    const row = requireConnection(ctx, user.id, paramId(req, 'id'));
    // Pending OAuth flows go with it (ON DELETE CASCADE).
    deleteConnection(ctx, user.id, row.id);
    res.status(204).end();
  });

  return r;
}

export function connectorsPublicRouter(ctx: Ctx): Router {
  const r = Router();
  r.get(CONNECTOR_ROUTES.oauthCallback, h(async (req, res) => {
    const user = userFromRequest(ctx, req);
    if (!user) { res.redirect(302, '/signin'); return; }
    const q = req.query as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
    try {
      const { connection, target } = await finishConnect(ctx, user.id, {
        state: str(q.state), code: str(q.code), error: str(q.error),
      });
      await settleNewConnection(ctx, user.id, connection.id, target);
      res.redirect(302, `/settings/apps?connected=${encodeURIComponent(target.id)}`);
    } catch (e) {
      const code = e instanceof ConnectFailed ? e.code : 'oauth_failed';
      if (!(e instanceof ConnectFailed)) console.error('[connectors] OAuth callback failed:', e);
      res.redirect(302, `/settings/apps?connect_error=${code}`);
    }
  }));
  return r;
}
