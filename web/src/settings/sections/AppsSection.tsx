// OWNER: Slice E (web connect apps). Settings › Connect apps: the reviewed catalog as monogram
// tiles (no vendor logos or artwork), search, status, sign-in through a popup, pasted tokens,
// owner-only client and custom server forms, per-connection access, disconnect.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ConnectionView, ConnectorsChannelMessage, ConnectorsResponse } from '../../../../shared/connectors';
import { AI_CALL_NAME, APP_NAME } from '../../../../shared/brand';
import { connectorsApi, connectorErrorText } from '../../lib/connectorsApi';
import { navigate } from '../../lib/router';
import { AppTile } from '../../connectors/AppTile';
import { CustomServerForm } from '../../connectors/CustomServerForm';
import {
  clearConnectPopupMark, isConnectPopup, listenForConnectorChanges, postConnectorMessage, readConnectQuery, stripConnectQuery,
} from '../../connectors/popup';
import {
  CATEGORY_LABEL, CATEGORY_ORDER, catalogItem, customItem, orphanItem, type AppItem, type AppsContext,
} from '../../connectors/types';
import { SectionIntro, findItem } from '../controls';
import { matchesQuery, useSettingsSearch } from '../search';
import '../../connectors/apps.css';

const S = 'apps';

function useGate(itemId: string): boolean {
  const { query, sectionHit } = useSettingsSearch();
  if (!query || sectionHit) return true;
  const item = findItem(S, itemId);
  return matchesQuery(query, item.label, item.keywords);
}

function itemsOf(data: ConnectorsResponse): AppItem[] {
  return [...data.catalog.map(catalogItem), ...data.custom.map(customItem)];
}

function messageText(msg: ConnectorsChannelMessage, data: ConnectorsResponse | null): string {
  if (msg.type === 'connected') {
    const name = data ? itemsOf(data).find((i) => i.id === msg.connectorId)?.name : undefined;
    return `${name ?? 'The app'} is connected.`;
  }
  return connectorErrorText(msg.error, "Sign-in didn't finish. Try again.");
}

/** Shown inside the sign-in popup when the browser won't let it close itself. */
function PopupDone({ msg }: { msg: ConnectorsChannelMessage }) {
  return (
    <p className={msg.type === 'connected' ? 'set-status' : 'set-error'} role="status" data-testid="apps-popup-done">
      {msg.type === 'connected' ? 'Connected.' : connectorErrorText(msg.error, "Sign-in didn't finish.")} You can close this window.
    </p>
  );
}

export function AppsSection() {
  const [data, setData] = useState<ConnectorsResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [popupMsg, setPopupMsg] = useState<ConnectorsChannelMessage | null>(null);
  const dataRef = useRef<ConnectorsResponse | null>(null);
  const seq = useRef(0);
  /** A sign-in result from the URL, named once the list (and so the app's name) has loaded. */
  const fromUrl = useRef<ConnectorsChannelMessage | null>(null);
  const gateCatalog = useGate('appsCatalog');
  const gateAccess = useGate('appsAccess');
  const showList = gateCatalog || gateAccess;
  const showCustom = useGate('appsCustom');

  const put = (d: ConnectorsResponse | null) => {
    dataRef.current = d;
    setData(d);
  };

  const refetch = useCallback(async () => {
    const n = ++seq.current;
    try {
      const d = await connectorsApi.list();
      if (n !== seq.current) return;
      put(d);
      setLoadError(null);
      if (fromUrl.current) {
        setNotice(messageText(fromUrl.current, d));
        fromUrl.current = null;
      }
    } catch (e) {
      if (n !== seq.current) return;
      if (!dataRef.current) setLoadError(connectorErrorText(e, 'Apps could not load.'));
    }
  }, []);

  useEffect(() => {
    const msg = readConnectQuery(window.location.search);
    if (msg) {
      postConnectorMessage(msg);
      if (isConnectPopup()) {
        // The sign-in popup came back: the main tab hears about it on the channel.
        setPopupMsg(msg);
        clearConnectPopupMark();
        window.close();
        return;
      }
      fromUrl.current = msg;
      setNotice(messageText(msg, null));
      navigate(window.location.pathname + stripConnectQuery(window.location.search), { replace: true });
    }
    void refetch();
    return listenForConnectorChanges(
      () => void refetch(),
      (m) => setNotice(messageText(m, dataRef.current)),
    );
  }, [refetch]);

  const ctx: AppsContext = useMemo(() => ({
    isOwner: !!data?.isOwner,
    redirectUri: data?.redirectUri ?? '',
    oauthAvailable: data?.oauthAvailable ?? true,
    refetch,
    upsertConnection(c: ConnectionView) {
      const d = dataRef.current;
      if (!d) return;
      const has = d.connections.some((x) => x.id === c.id);
      put({
        ...d,
        connections: has
          ? d.connections.map((x) => (x.id === c.id ? c : x))
          : [...d.connections.filter((x) => x.connectorId !== c.connectorId), c],
      });
    },
    removeConnection(id: string) {
      const d = dataRef.current;
      if (d) put({ ...d, connections: d.connections.filter((x) => x.id !== id) });
    },
    notify: (text: string) => setNotice(text),
  }), [data?.isOwner, data?.redirectUri, data?.oauthAvailable, refetch]);

  const view = useMemo(() => {
    if (!data) return null;
    const items = itemsOf(data);
    const byId = new Map(items.map((i) => [i.id, i]));
    const byConnector = new Map(data.connections.map((c) => [c.connectorId, c]));
    const q = query.trim();
    const hit = (i: AppItem) => !q || matchesQuery(q, i.name, i.description, CATEGORY_LABEL[i.category]);
    const connected = data.connections
      .map((c) => ({ item: byId.get(c.connectorId) ?? orphanItem(c), connection: c }))
      .filter((x) => hit(x.item))
      .sort((a, b) => a.item.name.localeCompare(b.item.name));
    const groups = CATEGORY_ORDER.map((cat) => ({
      cat,
      items: items.filter((i) => i.category === cat && !byConnector.has(i.id) && hit(i)),
    })).filter((g) => g.items.length > 0);
    return { connected, groups, empty: connected.length === 0 && groups.length === 0, q };
  }, [data, query]);

  if (popupMsg) return <PopupDone msg={popupMsg} />;

  return (
    <div className="apps" data-testid="apps-section">
      <SectionIntro>
        Let {AI_CALL_NAME} look things up in apps you use. Reading runs on its own; anything that changes something asks you
        first, right in the chat. Everyone connects their own accounts.
      </SectionIntro>

      {notice && (
        <p className="apps-notice" role="status" data-testid="apps-notice">
          <span>{notice}</span>
          <button type="button" className="apps-notice-x" aria-label="Dismiss" onClick={() => setNotice(null)}>
            <span aria-hidden="true">×</span>
          </button>
        </p>
      )}

      {!data && !loadError && <p className="set-muted">Loading apps…</p>}
      {loadError && (
        <p className="set-error" role="alert" data-testid="apps-load-error">
          {loadError}{' '}
          <button type="button" className="set-link" onClick={() => void refetch()}>Try again</button>
        </p>
      )}

      {data && view && showList && (
        <>
          {!data.oauthAvailable && (
            <p className="apps-hint apps-https" data-testid="apps-https">
              Signing in to apps needs HTTPS.{' '}
              {data.isOwner ? `Serve ${APP_NAME} over https to turn it on.` : 'Ask the owner to turn it on.'} Apps that take a token
              still work.
            </p>
          )}

          <div className="apps-search">
            <input
              type="search"
              className="set-input"
              placeholder="Search apps"
              aria-label="Search apps"
              value={query}
              data-testid="apps-search"
              onChange={(e) => setQuery(e.currentTarget.value)}
            />
          </div>

          {view.connected.length > 0 && (
            <div className="apps-group" data-testid="apps-group-connected">
              <h3 className="apps-group-h">Connected</h3>
              <ul className="apps-list">
                {view.connected.map(({ item, connection }) => (
                  <AppTile key={connection.id} item={item} connection={connection} ctx={ctx} />
                ))}
              </ul>
            </div>
          )}

          {view.groups.map((g) => (
            <div key={g.cat} className="apps-group" data-testid={`apps-group-${g.cat}`}>
              <h3 className="apps-group-h">{CATEGORY_LABEL[g.cat]}</h3>
              <ul className="apps-list">
                {g.items.map((item) => (
                  <AppTile key={item.id} item={item} connection={null} ctx={ctx} />
                ))}
              </ul>
            </div>
          ))}

          {view.empty && view.q && (
            <p className="set-muted" data-testid="apps-no-match">Nothing matches “{view.q}”.</p>
          )}
        </>
      )}

      {data && showCustom && (
        <div className="apps-group apps-custom" data-testid="apps-custom">
          <h3 className="apps-group-h">Add a custom server</h3>
          {data.isOwner ? (
            <CustomServerForm
              onAdded={(server) => {
                setNotice(`Added ${server.name}. Anyone here can connect it.`);
                void refetch();
              }}
            />
          ) : (
            <p className="apps-hint" data-testid="apps-custom-owner-only">Only the owner can add custom servers.</p>
          )}
        </div>
      )}
    </div>
  );
}
