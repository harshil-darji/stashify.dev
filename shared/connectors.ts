// OWNER: Slice 0 (contracts). Frozen; add-only through the coordinator.
import type { ID, Millis, InkColor } from './types';
import { INK_COLORS } from './types';
import { STORAGE_PREFIX } from './brand';

export type ConnectorAuth = 'oauth' | 'token' | 'none';
export type ConnectorCategory =
  | 'research' | 'docs' | 'meetings' | 'work' | 'code' | 'design' | 'communication' | 'publishing' | 'custom';
export type ToolEffect = 'read' | 'write' | 'destructive';
/** off: connected but not offered to the AI; read: read tools only; write: all tools (writes still ask). */
export type ConnectionAccess = 'off' | 'read' | 'write';
export type ConnectionStatus = 'connected' | 'needs_auth' | 'error';

export interface CatalogEntryView {
  id: string;
  name: string;
  description: string;
  category: ConnectorCategory;
  url: string;
  docsUrl: string | null;
  auth: ConnectorAuth;
  /** Present when a pasted token is accepted (alone for auth 'token', as an alternative for 'oauth'). */
  pasteToken: { label: string; hint: string; helpUrl: string | null } | null;
  /** OAuth only: 'manual' needs a client ID/secret saved by the owner first. */
  clientRegistration: 'dynamic' | 'manual' | null;
  clientConfigured: boolean;
  monogram: string;
  ink: InkColor;
  reviewed: true;
}

export interface CustomServerView {
  id: string;            // 'custom-<uuid>', also its connectorId
  name: string;
  url: string;
  createdAt: Millis;
  monogram: string;
  ink: InkColor;
  reviewed: false;
}

export interface ConnectorToolView {
  name: string;
  title: string | null;
  description: string;
  effect: ToolEffect;
  /** Offered to the AI under the connection's current access. */
  exposed: boolean;
  /** Runs without asking (reviewed connector and effect 'read'). */
  autoRun: boolean;
}

export interface ConnectionView {
  id: ID;
  connectorId: string;
  name: string;
  reviewed: boolean;
  status: ConnectionStatus;
  accountLabel: string | null;
  authKind: ConnectorAuth;
  access: ConnectionAccess;
  tools: ConnectorToolView[];
  toolsFetchedAt: Millis | null;
  lastError: string | null;
  createdAt: Millis;
  updatedAt: Millis;
}

export interface ConnectorsResponse {
  catalog: CatalogEntryView[];
  custom: CustomServerView[];
  connections: ConnectionView[];
  /** `${PUBLIC_URL}/api/connectors/oauth/callback`, shown in manual-client forms. */
  redirectUri: string;
  /** false when PUBLIC_URL is plain http on a non-loopback host. */
  oauthAvailable: boolean;
  isOwner: boolean;
}

export type ConnectStartResponse =
  | { status: 'connected'; connection: ConnectionView }
  | { status: 'authorize'; authorizationUrl: string }
  | { status: 'needs_client'; redirectUri: string };

export interface PasteTokenRequest { token: string }
export interface ConnectionResponse { connection: ConnectionView }
export interface ConnectionPatch { access: ConnectionAccess }
export interface ManualClientPut { clientId: string; clientSecret?: string | null }
export interface CustomServerCreate { name: string; url: string }
export interface CustomServerResponse { server: CustomServerView }

export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'expired' | 'done' | 'error';
export interface ToolApproval {
  callId: ID;
  connectionId: ID;
  connectorId: string;
  connectorName: string;
  toolName: string;
  effect: ToolEffect;
  reviewed: boolean;
  /** Canonical JSON of the exact arguments that will run. */
  argsJson: string;
  /** sha256 hex bound to (connectionId, toolName, args); echoed back to approve. */
  argsHash: string;
  status: ApprovalStatus;
  createdAt: Millis;
  expiresAt: Millis;
}
export interface ApprovalDecision { decision: 'approve' | 'deny'; argsHash: string }

export type ConnectorErrorCode =
  | 'unknown_connector' | 'needs_client' | 'https_required' | 'token_rejected' | 'server_unreachable'
  | 'oauth_failed' | 'bad_url' | 'owner_only' | 'args_changed' | 'already_decided' | 'approval_expired';

export const APPROVAL_TTL_MS = 15 * 60_000;
export const OAUTH_FLOW_TTL_MS = 10 * 60_000;
export const MAX_TOOL_ROUNDS = 8;
export const MAX_CALLS_PER_ROUND = 4;
export const MAX_TOOLS_OFFERED = 64;
export const TOOL_RESULT_STORE_CHARS = 20_000;
export const TOOL_RESULT_MODEL_CHARS = 6_000;
/** BroadcastChannel the OAuth popup uses to tell the main tab it finished. */
export const CONNECTORS_CHANNEL = `${STORAGE_PREFIX}:connectors`;
export const CONNECT_POPUP_NAME = `${STORAGE_PREFIX}-connect`;

export type ConnectorsChannelMessage =
  | { type: 'connected'; connectorId: string }
  | { type: 'connect_error'; connectorId: string | null; error: string };

export const CONNECTOR_ROUTES = {
  list: '/api/connectors',
  connect: (connectorId: string) => `/api/connectors/${connectorId}/connect`,
  token: (connectorId: string) => `/api/connectors/${connectorId}/token`,
  client: (connectorId: string) => `/api/connectors/${connectorId}/client`,
  oauthCallback: '/api/connectors/oauth/callback',
  custom: '/api/connectors/custom',
  customItem: (id: string) => `/api/connectors/custom/${id}`,
  connection: (id: ID) => `/api/connections/${id}`,
  refreshTools: (id: ID) => `/api/connections/${id}/refresh-tools`,
  approve: (noteId: ID, callId: ID) => `/api/notes/${noteId}/chat/tool-calls/${callId}`,
} as const;

/** Two-letter monogram for tiles (no vendor logos or artwork). */
export function monogramFor(name: string): string {
  const words = name.replace(/[^\p{L}\p{N} ]+/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  const m = words.length > 1 ? words[0][0] + words[1][0] : words[0].slice(0, 2);
  return m.charAt(0).toUpperCase() + m.slice(1).toLowerCase();
}

/** Stable ink color for a connector id. */
export function inkFor(id: string): InkColor {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return INK_COLORS[h % INK_COLORS.length];
}
