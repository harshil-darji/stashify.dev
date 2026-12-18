// OWNER: Slice B (connectors server). The reviewed connector catalog.
//
// Every entry here was checked by hand: it names a vendor-run remote MCP server (streamable
// HTTP) and how it signs people in. Descriptions are our own words about what a writer gets
// from the app. Tiles show a two-letter monogram; no vendor logos or artwork are used.
//
// CONNECTORS_EXTRA_CATALOG may add entries (a JSON array of CatalogEntry) for tests and
// self-hosters. They are validated, treated as reviewed, and logged as a warning at boot.
import { readFileSync, statSync } from 'node:fs';
import { z } from 'zod';
import type { Config } from '../config';
import {
  inkFor, monogramFor,
  type CatalogEntryView, type ConnectionAccess, type ConnectorAuth, type ConnectorCategory, type ToolEffect,
} from '../../shared/connectors';
import { isLoopbackHost } from './urls';

export interface WhoAmI {
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  body?: string;
  /** Default 'Bearer'; '' sends the raw key. */
  tokenScheme?: string;
  /** Dotted paths into the JSON reply; the first non-empty string is the account label. */
  labelPaths: string[];
}

export interface CatalogEntry {
  id: string;
  name: string;
  description: string;
  category: ConnectorCategory;
  url: string;
  docsUrl: string | null;
  auth: ConnectorAuth;
  oauth?: { registration: 'dynamic' | 'manual'; scopes?: string[]; authorizationParams?: Record<string, string> };
  pasteToken?: { label: string; hint: string; helpUrl?: string; whoami?: WhoAmI };
  /** Curated: every tool on this server only reads. */
  readOnlyServer?: boolean;
  /** Curated per-tool effects; they win over the server's annotations. */
  toolEffects?: Record<string, ToolEffect>;
  defaultAccess: ConnectionAccess;
}

export const CATALOG_ID_RE = /^[a-z0-9-]{2,40}$/;

const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/';
const GOOGLE_OFFLINE = { access_type: 'offline', prompt: 'consent' };

const BUILTIN: CatalogEntry[] = [
  // research
  {
    id: 'exa', name: 'Exa', category: 'research', auth: 'none', readOnlyServer: true, defaultAccess: 'read',
    description: 'Search the open web and pull clean page text to check a fact or find a source.',
    url: 'https://mcp.exa.ai/mcp', docsUrl: 'https://docs.exa.ai/',
  },
  {
    id: 'tavily', name: 'Tavily', category: 'research', auth: 'oauth', readOnlyServer: true, defaultAccess: 'read',
    oauth: { registration: 'dynamic' },
    description: 'Run focused web searches and read results when a draft needs fresh background.',
    url: 'https://mcp.tavily.com/mcp', docsUrl: 'https://docs.tavily.com/',
  },
  {
    id: 'hugging-face', name: 'Hugging Face', category: 'research', auth: 'none', defaultAccess: 'read',
    description: 'Look up models, datasets and papers when you write about machine learning.',
    url: 'https://huggingface.co/mcp', docsUrl: 'https://huggingface.co/blog/building-hf-mcp',
  },
  // docs
  {
    id: 'context7', name: 'Context7', category: 'docs', auth: 'none', readOnlyServer: true, defaultAccess: 'read',
    description: 'Fetch current library documentation so technical writing matches the real API.',
    url: 'https://mcp.context7.com/mcp', docsUrl: 'https://context7.com/docs/resources/all-clients',
  },
  {
    id: 'deepwiki', name: 'DeepWiki', category: 'docs', auth: 'none', readOnlyServer: true, defaultAccess: 'read',
    description: 'Ask questions about public code repositories and read their generated wiki pages.',
    url: 'https://mcp.deepwiki.com/mcp', docsUrl: 'https://docs.devin.ai/work-with-devin/deepwiki-mcp',
  },
  {
    id: 'microsoft-learn', name: 'Microsoft Learn', category: 'docs', auth: 'none', readOnlyServer: true, defaultAccess: 'read',
    description: 'Search official Microsoft documentation and code samples while you explain a product.',
    url: 'https://learn.microsoft.com/api/mcp', docsUrl: 'https://learn.microsoft.com/',
  },
  {
    id: 'cloudflare-docs', name: 'Cloudflare docs', category: 'docs', auth: 'none', readOnlyServer: true, defaultAccess: 'read',
    description: 'Search Cloudflare developer documentation for accurate details on its platform.',
    url: 'https://docs.mcp.cloudflare.com/mcp',
    docsUrl: 'https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/',
  },
  {
    id: 'aws-knowledge', name: 'AWS Knowledge', category: 'docs', auth: 'none', readOnlyServer: true, defaultAccess: 'read',
    description: 'Read AWS documentation, guidance and regional availability for cloud writing.',
    url: 'https://knowledge-mcp.global.api.aws', docsUrl: 'https://awslabs.github.io/mcp/servers/aws-knowledge-mcp-server',
  },
  // meetings
  {
    id: 'granola', name: 'Granola', category: 'meetings', auth: 'oauth', oauth: { registration: 'dynamic' }, defaultAccess: 'read',
    description: 'Bring your meeting notes into a draft so decisions and quotes are at hand.',
    url: 'https://mcp.granola.ai/mcp', docsUrl: 'https://www.granola.ai/',
  },
  {
    id: 'fireflies', name: 'Fireflies', category: 'meetings', auth: 'oauth', oauth: { registration: 'dynamic' }, defaultAccess: 'read',
    description: 'Search call transcripts and summaries to recall exactly what was said.',
    url: 'https://mcp.fireflies.ai/mcp', docsUrl: 'https://docs.fireflies.ai/',
  },
  {
    id: 'otter', name: 'Otter', category: 'meetings', auth: 'oauth', oauth: { registration: 'dynamic' }, defaultAccess: 'read',
    description: 'Look up recorded conversations and their transcripts while you write them up.',
    url: 'https://mcp.otter.ai/mcp', docsUrl: 'https://otter.ai/developer',
  },
  {
    id: 'tldv', name: 'tl;dv', category: 'meetings', auth: 'oauth', oauth: { registration: 'dynamic' }, defaultAccess: 'read',
    description: 'Find moments from recorded meetings to cite in notes and follow-ups.',
    url: 'https://mcp.tldv.io/mcp', docsUrl: 'https://support.tldv.io/en/articles/15322415-mcp',
  },
  // work
  {
    id: 'linear', name: 'Linear', category: 'work', auth: 'oauth', oauth: { registration: 'dynamic' }, defaultAccess: 'read',
    description: 'Read issues and projects so specs and updates match what the team is building.',
    url: 'https://mcp.linear.app/mcp', docsUrl: 'https://linear.app/docs/mcp',
    pasteToken: {
      label: 'Linear API key',
      hint: 'Create a personal API key under Settings, Security & access in Linear.',
      helpUrl: 'https://linear.app/docs/mcp',
      whoami: {
        method: 'POST', url: 'https://api.linear.app/graphql',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: 'query { viewer { id displayName email } }' }),
        tokenScheme: '',
        labelPaths: ['data.viewer.displayName', 'data.viewer.email'],
      },
    },
  },
  {
    id: 'atlassian', name: 'Atlassian (Jira, Confluence)', category: 'work', auth: 'oauth', oauth: { registration: 'dynamic' }, defaultAccess: 'read',
    description: 'Read Jira tickets and Confluence pages to ground a doc in existing plans.',
    url: 'https://mcp.atlassian.com/v2/mcp',
    docsUrl: 'https://support.atlassian.com/atlassian-ai-gateway/docs/get-started-with-the-atlassian-remote-mcp-server/',
  },
  {
    id: 'asana', name: 'Asana', category: 'work', auth: 'oauth', oauth: { registration: 'manual' }, defaultAccess: 'read',
    description: 'See tasks, owners and due dates when you write a status update or plan.',
    url: 'https://mcp.asana.com/v2/mcp', docsUrl: 'https://developers.asana.com/docs/integrating-with-asanas-mcp-server',
  },
  {
    id: 'todoist', name: 'Todoist', category: 'work', auth: 'oauth', oauth: { registration: 'dynamic' }, defaultAccess: 'read',
    description: 'Check your task lists so a plan you draft lines up with what is already due.',
    url: 'https://ai.todoist.net/mcp', docsUrl: 'https://developer.todoist.com/',
    pasteToken: {
      label: 'Todoist API token',
      hint: 'Copy your API token from Settings, Integrations, Developer in Todoist.',
      helpUrl: 'https://developer.todoist.com/',
      whoami: { method: 'GET', url: 'https://api.todoist.com/api/v1/user', labelPaths: ['full_name', 'email'] },
    },
  },
  {
    id: 'airtable', name: 'Airtable', category: 'work', auth: 'oauth', oauth: { registration: 'dynamic' }, defaultAccess: 'read',
    description: 'Read records from your bases to quote real numbers and lists in a draft.',
    url: 'https://mcp.airtable.com/mcp', docsUrl: 'https://support.airtable.com/articles/9897799762-using-the-airtable-mcp-server',
    pasteToken: {
      label: 'Airtable personal access token',
      hint: 'Create a personal access token in the Airtable builder hub with the scopes you want.',
      helpUrl: 'https://support.airtable.com/articles/9897799762-using-the-airtable-mcp-server',
      whoami: { method: 'GET', url: 'https://api.airtable.com/v0/meta/whoami', labelPaths: ['email', 'id'] },
    },
  },
  {
    id: 'monday', name: 'monday.com', category: 'work', auth: 'oauth', oauth: { registration: 'dynamic' }, defaultAccess: 'read',
    description: 'Look at boards and items to write updates that reflect where work stands.',
    url: 'https://mcp.monday.com/mcp', docsUrl: 'https://developer.monday.com/',
  },
  // code
  {
    id: 'github', name: 'GitHub', category: 'code', auth: 'token', defaultAccess: 'read',
    description: 'Read repositories, issues and pull requests when you write release notes or docs.',
    url: 'https://api.githubcopilot.com/mcp/x/all', docsUrl: 'https://github.com/github/github-mcp-server',
    pasteToken: {
      label: 'GitHub personal access token',
      hint: 'Create a fine-grained token under Settings, Developer settings in GitHub.',
      helpUrl: 'https://github.com/github/github-mcp-server',
      whoami: {
        method: 'GET', url: 'https://api.github.com/user',
        headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
        labelPaths: ['login'],
      },
    },
  },
  {
    id: 'gitlab', name: 'GitLab', category: 'code', auth: 'oauth', oauth: { registration: 'dynamic' }, defaultAccess: 'read',
    description: 'Read projects, issues and merge requests to describe changes accurately.',
    url: 'https://gitlab.com/api/v4/mcp', docsUrl: 'https://docs.gitlab.com/user/model_context_protocol/mcp_server/',
  },
  {
    id: 'sentry', name: 'Sentry', category: 'code', auth: 'oauth', oauth: { registration: 'dynamic' }, defaultAccess: 'read',
    description: 'Pull error details and traces when you write an incident review.',
    url: 'https://mcp.sentry.dev/mcp', docsUrl: 'https://mcp.sentry.dev/',
  },
  // design
  {
    id: 'figma', name: 'Figma', category: 'design', auth: 'oauth', oauth: { registration: 'dynamic' }, defaultAccess: 'read',
    description: 'Read frames and design notes so product copy fits the screens it lives on.',
    url: 'https://mcp.figma.com/mcp', docsUrl: 'https://developers.figma.com/docs/figma-mcp-server/remote-server-installation/',
  },
  {
    id: 'miro', name: 'Miro', category: 'design', auth: 'oauth', oauth: { registration: 'dynamic' }, defaultAccess: 'read',
    description: 'Read sticky notes and boards to turn a workshop into a written summary.',
    url: 'https://mcp.miro.com/', docsUrl: 'https://developers.miro.com/',
  },
  {
    id: 'canva', name: 'Canva', category: 'design', auth: 'oauth', oauth: { registration: 'dynamic' }, defaultAccess: 'read',
    description: 'Find your designs and their text when a piece needs to match its visuals.',
    url: 'https://mcp.canva.com/mcp', docsUrl: 'https://www.canva.dev/docs/',
  },
  // communication
  {
    id: 'slack', name: 'Slack', category: 'communication', auth: 'token', defaultAccess: 'read',
    description: 'Search channels and threads to recall a discussion you are writing about.',
    url: 'https://mcp.slack.com/mcp', docsUrl: 'https://docs.slack.dev/ai/slack-mcp-server/',
    pasteToken: {
      label: 'Slack user token',
      hint: 'Use a user token (xoxp-) from a Slack app installed in your workspace.',
      helpUrl: 'https://docs.slack.dev/ai/slack-mcp-server/',
    },
  },
  {
    id: 'gmail', name: 'Gmail', category: 'communication', auth: 'oauth', defaultAccess: 'read',
    oauth: {
      registration: 'manual',
      scopes: ['gmail.messages.readonly', 'gmail.messages.modify', 'gmail.drafts', 'gmail.labels', 'gmail.settings.filters']
        .map((s) => GOOGLE_SCOPE + s),
      authorizationParams: GOOGLE_OFFLINE,
    },
    description: 'Find emails and threads to quote or answer while you write.',
    url: 'https://gmailmcp.googleapis.com/mcp/v1self',
    docsUrl: 'https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server',
  },
  {
    id: 'google-calendar', name: 'Google Calendar', category: 'communication', auth: 'oauth', defaultAccess: 'read',
    oauth: {
      registration: 'manual',
      scopes: ['calendar.events', 'calendar.events.freebusy', 'calendar.calendarlist.readonly'].map((s) => GOOGLE_SCOPE + s),
      authorizationParams: GOOGLE_OFFLINE,
    },
    description: 'Check your schedule and events when a plan or recap needs real dates.',
    url: 'https://calendarmcp.googleapis.com/mcp/v1self',
    docsUrl: 'https://developers.google.com/workspace/calendar/api/guides/configure-mcp-server',
  },
  // publishing
  {
    id: 'wordpress', name: 'WordPress.com', category: 'publishing', auth: 'oauth', oauth: { registration: 'dynamic' }, defaultAccess: 'read',
    description: 'Read your posts and site stats; any change you ask for waits for your approval.',
    url: 'https://public-api.wordpress.com/wpcom/v2/mcp/v1', docsUrl: 'https://developer.wordpress.com/docs/',
  },
];

const CATEGORIES = ['research', 'docs', 'meetings', 'work', 'code', 'design', 'communication', 'publishing', 'custom'] as const;
const EFFECTS = ['read', 'write', 'destructive'] as const;

const urlString = z.string().min(1).max(2048).refine((s) => URL.canParse(s), 'Not a URL');

const WhoAmISchema = z.object({
  method: z.enum(['GET', 'POST']),
  url: urlString,
  headers: z.record(z.string(), z.string()).optional(),
  body: z.string().max(10_000).optional(),
  tokenScheme: z.string().max(40).optional(),
  labelPaths: z.array(z.string().min(1).max(200)).max(10),
});

export const CatalogEntrySchema = z.object({
  id: z.string().regex(CATALOG_ID_RE),
  name: z.string().min(1).max(80),
  description: z.string().min(1).max(300),
  category: z.enum(CATEGORIES),
  url: urlString,
  docsUrl: urlString.nullable(),
  auth: z.enum(['oauth', 'token', 'none']),
  oauth: z.object({
    registration: z.enum(['dynamic', 'manual']),
    scopes: z.array(z.string().min(1).max(300)).max(50).optional(),
    authorizationParams: z.record(z.string(), z.string()).optional(),
  }).optional(),
  pasteToken: z.object({
    label: z.string().min(1).max(80),
    hint: z.string().min(1).max(300),
    helpUrl: urlString.optional(),
    whoami: WhoAmISchema.optional(),
  }).optional(),
  readOnlyServer: z.boolean().optional(),
  toolEffects: z.record(z.string(), z.enum(EFFECTS)).optional(),
  defaultAccess: z.enum(['off', 'read', 'write']),
}).superRefine((e, ctx) => {
  if (e.auth === 'oauth' && !e.oauth) ctx.addIssue({ code: 'custom', message: 'oauth entries need an oauth block', path: ['oauth'] });
  if (e.auth !== 'oauth' && e.oauth) ctx.addIssue({ code: 'custom', message: 'only oauth entries take an oauth block', path: ['oauth'] });
  if (e.auth === 'token' && !e.pasteToken) ctx.addIssue({ code: 'custom', message: 'token entries need pasteToken', path: ['pasteToken'] });
  if (e.auth === 'none' && e.pasteToken) ctx.addIssue({ code: 'custom', message: 'no-auth entries take no token', path: ['pasteToken'] });
});

/**
 * A catalog URL must be https. Plain http is accepted only for a loopback host when
 * `allowLoopback` (CONNECTORS_ALLOW_LOOPBACK), which only extra entries may rely on.
 */
export function catalogUrlOk(url: string, allowLoopback: boolean): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.username || u.password || u.hash) return false;
  if (u.protocol === 'https:') return true;
  return u.protocol === 'http:' && allowLoopback && isLoopbackHost(u.hostname);
}

export function builtinCatalog(): readonly CatalogEntry[] {
  return BUILTIN;
}

const extraCache = new Map<string, { mtimeMs: number; allowLoopback: boolean; entries: CatalogEntry[] }>();

function loadExtra(path: string, allowLoopback: boolean): CatalogEntry[] {
  let mtimeMs = 0;
  try { mtimeMs = statSync(path).mtimeMs; } catch {
    console.warn(`[connectors] CONNECTORS_EXTRA_CATALOG ${path} could not be read; ignoring it.`);
    return [];
  }
  const hit = extraCache.get(path);
  if (hit && hit.mtimeMs === mtimeMs && hit.allowLoopback === allowLoopback) return hit.entries;
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(path, 'utf8')); } catch (e) {
    console.warn(`[connectors] CONNECTORS_EXTRA_CATALOG ${path} is not valid JSON (${(e as Error).message}); ignoring it.`);
    return [];
  }
  const list = Array.isArray(raw) ? raw : [];
  const entries: CatalogEntry[] = [];
  const seen = new Set(BUILTIN.map((e) => e.id));
  for (const item of list) {
    const r = CatalogEntrySchema.safeParse(item);
    if (!r.success) {
      console.warn(`[connectors] Skipping an extra catalog entry: ${r.error.issues[0]?.message ?? 'invalid'}`);
      continue;
    }
    const e = r.data as CatalogEntry;
    const urls = [e.url, e.pasteToken?.whoami?.url].filter((x): x is string => !!x);
    if (!urls.every((u) => catalogUrlOk(u, allowLoopback))) {
      console.warn(`[connectors] Skipping extra catalog entry "${e.id}": URLs must be https (or loopback http with CONNECTORS_ALLOW_LOOPBACK=1).`);
      continue;
    }
    if (seen.has(e.id)) {
      console.warn(`[connectors] Skipping extra catalog entry "${e.id}": that id is already used.`);
      continue;
    }
    seen.add(e.id);
    entries.push(e);
  }
  if (entries.length) {
    console.warn(`[connectors] CONNECTORS_EXTRA_CATALOG added ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'} (${entries.map((e) => e.id).join(', ')}); they are treated as reviewed.`);
  }
  extraCache.set(path, { mtimeMs, allowLoopback, entries });
  return entries;
}

/** The built-in catalog plus CONNECTORS_EXTRA_CATALOG entries. */
export function loadCatalog(cfg: Pick<Config, 'connectors'>): CatalogEntry[] {
  const path = cfg.connectors?.extraCatalogPath;
  if (!path) return BUILTIN.slice();
  return [...BUILTIN, ...loadExtra(path, !!cfg.connectors?.allowLoopback)];
}

export function findCatalogEntry(cfg: Pick<Config, 'connectors'>, id: string): CatalogEntry | null {
  if (!CATALOG_ID_RE.test(id)) return null;
  return loadCatalog(cfg).find((e) => e.id === id) ?? null;
}

export function catalogView(e: CatalogEntry, clientConfigured: boolean): CatalogEntryView {
  return {
    id: e.id,
    name: e.name,
    description: e.description,
    category: e.category,
    url: e.url,
    docsUrl: e.docsUrl,
    auth: e.auth,
    pasteToken: e.pasteToken
      ? { label: e.pasteToken.label, hint: e.pasteToken.hint, helpUrl: e.pasteToken.helpUrl ?? null }
      : null,
    clientRegistration: e.auth === 'oauth' ? e.oauth?.registration ?? 'dynamic' : null,
    clientConfigured,
    monogram: monogramFor(e.name),
    ink: inkFor(e.id),
    reviewed: true,
  };
}
