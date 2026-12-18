// OWNER: Slice E (web connect apps). One shape for every tile: a reviewed catalog entry, an
// owner-added custom server, or a connection whose app is no longer listed.
import {
  inkFor, monogramFor,
  type CatalogEntryView, type ConnectionView, type ConnectorAuth, type ConnectorCategory, type CustomServerView,
} from '../../../shared/connectors';
import type { InkColor } from '../../../shared/types';

export interface AppItem {
  id: string;
  name: string;
  description: string;
  category: ConnectorCategory;
  docsUrl: string | null;
  /** 'custom': an owner-added server; the server finds out how it signs in. */
  auth: ConnectorAuth | 'custom';
  pasteToken: CatalogEntryView['pasteToken'];
  clientRegistration: CatalogEntryView['clientRegistration'];
  clientConfigured: boolean;
  monogram: string;
  ink: InkColor;
  reviewed: boolean;
  /** Present for custom servers (shown so people know where it points). */
  url: string | null;
}

export function catalogItem(e: CatalogEntryView): AppItem {
  return {
    id: e.id, name: e.name, description: e.description, category: e.category, docsUrl: e.docsUrl, auth: e.auth,
    pasteToken: e.pasteToken, clientRegistration: e.clientRegistration, clientConfigured: e.clientConfigured,
    monogram: e.monogram || monogramFor(e.name), ink: e.ink ?? inkFor(e.id), reviewed: true, url: null,
  };
}

export function customItem(s: CustomServerView): AppItem {
  return {
    id: s.id, name: s.name, description: 'Custom server added by the owner.', category: 'custom', docsUrl: null, auth: 'custom',
    pasteToken: { label: 'Access token', hint: 'If the server needs a token, paste it here.', helpUrl: null },
    clientRegistration: null, clientConfigured: true,
    monogram: s.monogram || monogramFor(s.name), ink: s.ink ?? inkFor(s.id), reviewed: false, url: s.url,
  };
}

/** A connection to an app that is no longer listed: it can still be disconnected. */
export function orphanItem(c: ConnectionView): AppItem {
  return {
    id: c.connectorId, name: c.name, description: 'No longer listed here.', category: c.reviewed ? 'work' : 'custom', docsUrl: null,
    auth: c.authKind, pasteToken: null, clientRegistration: null, clientConfigured: true,
    monogram: monogramFor(c.name), ink: inkFor(c.connectorId), reviewed: c.reviewed, url: null,
  };
}

/** What a tile needs from the section around it. */
export interface AppsContext {
  isOwner: boolean;
  redirectUri: string;
  oauthAvailable: boolean;
  refetch(): Promise<void>;
  upsertConnection(c: ConnectionView): void;
  removeConnection(id: string): void;
  notify(text: string): void;
}

export const CATEGORY_ORDER: ConnectorCategory[] = [
  'research', 'docs', 'meetings', 'work', 'code', 'design', 'communication', 'publishing', 'custom',
];

export const CATEGORY_LABEL: Record<ConnectorCategory, string> = {
  research: 'Research',
  docs: 'Docs',
  meetings: 'Meetings',
  work: 'Work',
  code: 'Code',
  design: 'Design',
  communication: 'Communication',
  publishing: 'Publishing',
  custom: 'Custom servers',
};
