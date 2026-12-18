// OWNER: Slice E (web connect apps). Typed client for the connector routes in shared/connectors.ts.
import {
  CONNECTOR_ROUTES,
  type ConnectStartResponse, type ConnectionAccess, type ConnectionResponse, type ConnectorErrorCode, type ConnectorsResponse,
  type CustomServerCreate, type CustomServerResponse, type ManualClientPut,
} from '../../../shared/connectors';
import { APP_NAME } from '../../../shared/brand';
import { ApiError, request } from './api';

export const connectorsApi = {
  list: () => request<ConnectorsResponse>('GET', CONNECTOR_ROUTES.list),
  connect: (connectorId: string) => request<ConnectStartResponse>('POST', CONNECTOR_ROUTES.connect(connectorId), {}),
  pasteToken: (connectorId: string, token: string) =>
    request<ConnectionResponse>('POST', CONNECTOR_ROUTES.token(connectorId), { token }),
  saveClient: (connectorId: string, b: ManualClientPut) => request<{ ok: true }>('PUT', CONNECTOR_ROUTES.client(connectorId), b),
  removeClient: (connectorId: string) => request<null>('DELETE', CONNECTOR_ROUTES.client(connectorId)),
  addCustom: (b: CustomServerCreate) => request<CustomServerResponse>('POST', CONNECTOR_ROUTES.custom, b),
  removeCustom: (id: string) => request<null>('DELETE', CONNECTOR_ROUTES.customItem(id)),
  setAccess: (connectionId: string, access: ConnectionAccess) =>
    request<ConnectionResponse>('PATCH', CONNECTOR_ROUTES.connection(connectionId), { access }),
  refreshTools: (connectionId: string) => request<ConnectionResponse>('POST', CONNECTOR_ROUTES.refreshTools(connectionId), {}),
  disconnect: (connectionId: string) => request<null>('DELETE', CONNECTOR_ROUTES.connection(connectionId)),
};

const ERROR_COPY: Record<ConnectorErrorCode | 'access_denied' | 'exists', string> = {
  unknown_connector: "That app isn't available here any more.",
  needs_client: 'This app needs a client ID from the owner before anyone can sign in.',
  https_required: `Signing in to apps needs HTTPS. Ask the owner to serve ${APP_NAME} over https.`,
  token_rejected: "The app didn't accept that token. Check it and try again.",
  server_unreachable: "The app's server didn't answer. Try again in a moment.",
  oauth_failed: "Sign-in didn't finish. Try again.",
  bad_url: "That address doesn't look right. Use a full https:// address.",
  owner_only: 'Only the owner can change this.',
  args_changed: 'That request changed before it ran, so nothing happened.',
  already_decided: 'That request was already answered.',
  approval_expired: 'That request expired, so nothing ran.',
  access_denied: 'Sign-in was cancelled.',
  exists: 'That server is already added.',
};

/** Calm copy for a connector error code (from an API error or a `connect_error` redirect). */
export function connectorErrorText(codeOrError: unknown, fallback = 'Something went wrong. Try again.'): string {
  if (typeof codeOrError === 'string') return ERROR_COPY[codeOrError as keyof typeof ERROR_COPY] ?? fallback;
  if (codeOrError instanceof ApiError) {
    const known = ERROR_COPY[codeOrError.code as keyof typeof ERROR_COPY];
    if (known) return known;
    if (codeOrError.status === 409) return ERROR_COPY.exists;
    if (codeOrError.status === 403) return ERROR_COPY.owner_only;
    if (codeOrError.status >= 500 || codeOrError.status === 0) return fallback;
    return codeOrError.message || fallback;
  }
  if (codeOrError instanceof TypeError) return 'You seem to be offline. Try again when you are back.';
  return fallback;
}
