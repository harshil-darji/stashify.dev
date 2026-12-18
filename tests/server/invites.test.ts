// OWNER: Slice A (auth server). Invites: created by the owner, stored hashed, looked up without
// saying why one is invalid, spent once, and honoured by Google sign-in's create path.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { startTestServer, type TestServer, type TestClient } from '../helpers/server';
import { AUTH_ROUTES, INVITE_TTL_MS } from '../../shared/auth';
import { sha256 } from '../../server/lib/ids';
import { linkGoogleUser, GoogleAuthError } from '../../server/auth/google';
import { hashInviteToken } from '../../server/auth/invites';

const PW = 'correct horse battery';
const PROD = { NODE_ENV: 'production', SESSION_SECRET: 'test-secret' };

describe('invites', () => {
  let t: TestServer;
  let owner: TestClient;
  let member: TestClient;
  beforeAll(async () => {
    // Production with dev login on, so the helper can sign in; sign-ups are then forced open,
    // which is fine for what these tests check (creation, lookup, single use).
    t = await startTestServer({ ...PROD, ENABLE_DEV_LOGIN: '1' });
    owner = await t.login('owner@example.com');
    member = await t.login('member@example.com');
  });
  afterAll(() => t.close());

  const info = (token: string) => t.anon.get(AUTH_ROUTES.invite(token));
  const tokenOf = (url: string) => new URL(url).searchParams.get('invite')!;

  it('the owner creates an invite; only its hash is stored', async () => {
    const r = await owner.post(AUTH_ROUTES.invites, { email: 'Pat@Example.com' });
    expect(r.status).toBe(201);
    expect(r.body.url.startsWith(`${t.config.publicUrl}/signin?invite=`)).toBe(true);
    const token = tokenOf(r.body.url);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.body.invite).toMatchObject({ email: 'pat@example.com', usedAt: null, usedByEmail: null });
    expect(r.body.invite.expiresAt - r.body.invite.createdAt).toBe(INVITE_TTL_MS);
    const row = t.ctx.db.prepare('SELECT * FROM invites WHERE id = ?').get(r.body.invite.id) as Record<string, unknown>;
    expect(row.token_hash).toBe(sha256(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect((await info(token)).body).toEqual({ valid: true, email: 'pat@example.com', expiresAt: r.body.invite.expiresAt });
  });

  it('a member can’t create, list or delete invites', async () => {
    expect((await member.post(AUTH_ROUTES.invites, {})).status).toBe(403);
    expect((await member.get(AUTH_ROUTES.access)).body.error).toBe('owner_only');
    const inv = await owner.post(AUTH_ROUTES.invites, {});
    expect((await member.del(AUTH_ROUTES.inviteItem(inv.body.invite.id))).status).toBe(403);
  });

  it('a bad email is 400', async () => {
    expect((await owner.post(AUTH_ROUTES.invites, { email: 'nope' })).status).toBe(400);
    expect((await owner.post(AUTH_ROUTES.invites, { email: '' })).status).toBe(201);
  });

  it('unknown, used, expired and deleted invites all read the same', async () => {
    const invalid = { valid: false, email: null, expiresAt: null };
    expect((await info('x'.repeat(43))).body).toEqual(invalid);
    expect((await info('short')).body).toEqual(invalid);
    expect((await t.anon.get('/api/auth/invite')).body).toEqual(invalid);

    const used = await owner.post(AUTH_ROUTES.invites, {});
    const usedToken = tokenOf(used.body.url);
    expect((await t.anon.post(AUTH_ROUTES.passwordSignUp, { email: 'joiner@example.com', password: PW, invite: usedToken })).status).toBe(201);
    expect((await info(usedToken)).body).toEqual(invalid);
    const list = (await owner.get(AUTH_ROUTES.access)).body.invites as { id: string; usedAt: number | null; usedByEmail: string | null }[];
    const listed = list.find((i) => i.id === used.body.invite.id)!;
    expect(listed.usedAt).toBeGreaterThan(0);
    expect(listed.usedByEmail).toBe('joiner@example.com');

    const deleted = await owner.post(AUTH_ROUTES.invites, {});
    expect((await owner.del(AUTH_ROUTES.inviteItem(deleted.body.invite.id))).status).toBe(204);
    expect((await owner.del(AUTH_ROUTES.inviteItem(deleted.body.invite.id))).status).toBe(404);
    expect((await info(tokenOf(deleted.body.url))).body).toEqual(invalid);

    const old = await owner.post(AUTH_ROUTES.invites, {});
    const real = t.ctx.now;
    t.ctx.now = () => real() + INVITE_TTL_MS + 1000;
    try {
      expect((await info(tokenOf(old.body.url))).body).toEqual(invalid);
    } finally { t.ctx.now = real; }
  });
});

describe('Google sign-in creates accounts under the policy', () => {
  let t: TestServer;
  beforeAll(async () => {
    t = await startTestServer(PROD); // invite-only, no dev login
    const r = await fetch(t.url + AUTH_ROUTES.setup, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'owner@example.com', password: PW }),
    });
    expect(r.status).toBe(201);
  });
  afterAll(() => t.close());

  const identity = (n: number) => ({ sub: `sub-${n}`, email: `g${n}@example.com`, name: `G ${n}`, picture: null });

  it('refuses a new Google account without an invite', () => {
    expect(() => linkGoogleUser(t.ctx, identity(1))).toThrow(GoogleAuthError);
    try { linkGoogleUser(t.ctx, identity(1)); } catch (e) { expect((e as GoogleAuthError).reason).toBe('closed'); }
    expect(t.ctx.db.prepare('SELECT 1 FROM users WHERE email = ?').get('g1@example.com')).toBeUndefined();
  });

  it('creates it with a valid invite and spends the invite', () => {
    const ownerId = (t.ctx.db.prepare("SELECT id FROM users WHERE role = 'owner'").get() as { id: string }).id;
    const token = 'i'.repeat(43);
    t.ctx.db.prepare('INSERT INTO invites (id, user_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run('invite-g-1', ownerId, hashInviteToken(token), Date.now(), Date.now() + INVITE_TTL_MS);
    const user = linkGoogleUser(t.ctx, identity(2), hashInviteToken(token));
    expect(user.email).toBe('g2@example.com');
    expect(user.google_sub).toBe('sub-2');
    expect(user.role).toBe('member');
    const inv = t.ctx.db.prepare('SELECT used_by FROM invites WHERE id = ?').get('invite-g-1') as { used_by: string };
    expect(inv.used_by).toBe(user.id);
    expect(() => linkGoogleUser(t.ctx, identity(3), hashInviteToken(token))).toThrow(GoogleAuthError);
  });

  it('existing accounts still link and sign in', () => {
    const user = linkGoogleUser(t.ctx, { sub: 'owner-sub', email: 'owner@example.com', name: null, picture: null });
    expect(user.role).toBe('owner');
    expect(user.google_sub).toBe('owner-sub');
    expect(linkGoogleUser(t.ctx, { sub: 'owner-sub', email: 'owner@example.com', name: null, picture: null }).id).toBe(user.id);
  });
});
