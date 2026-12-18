// OWNER: Slice E (web connect apps). The OAuth sign-in popup and how it tells the main tab it
// finished: a BroadcastChannel message, plus a refetch whenever the main tab regains focus.
import {
  CONNECTORS_CHANNEL, CONNECT_POPUP_NAME, type ConnectorsChannelMessage,
} from '../../../shared/connectors';
import { STORAGE_PREFIX } from '../../../shared/brand';

/** Set inside the popup's own sessionStorage, which survives the trip to the app's sign-in page and back. */
const POPUP_MARK = `${STORAGE_PREFIX}:connect-popup`;

export interface PopupDeps {
  open(url: string, target: string, features: string): WindowProxy | null;
  assign(url: string): void;
}

const browserDeps = (): PopupDeps => ({
  open: (url, target, features) => window.open(url, target, features),
  assign: (url) => window.location.assign(url),
});

export interface ConnectPopup {
  /** Send the window to the app's sign-in page (or this tab, when popups are blocked). */
  go(url: string): 'popup' | 'same_tab';
  /** Close the blank window when no sign-in is needed after all. */
  cancel(): void;
}

/**
 * Open a blank window on our own origin right away, inside the click, so popup blockers let it
 * through. `opener` is cut before it leaves for the vendor.
 */
export function startConnectPopup(deps: PopupDeps = browserDeps()): ConnectPopup {
  const w = deps.open('about:blank', CONNECT_POPUP_NAME, 'popup,width=520,height=720');
  if (w) {
    try {
      w.sessionStorage?.setItem(POPUP_MARK, '1');
    } catch {
      /* not reachable: the window name still marks it */
    }
    try {
      w.opener = null;
    } catch {
      /* some browsers make it read-only once set */
    }
  }
  return {
    go(url) {
      if (!w || w.closed) {
        deps.assign(url);
        return 'same_tab';
      }
      w.location.href = url;
      return 'popup';
    },
    cancel() {
      try {
        w?.close();
      } catch {
        /* already gone */
      }
    },
  };
}

/** Open the app's sign-in page in a small window; if popups are blocked, go there in this tab. */
export function openConnectPopup(url: string, deps: PopupDeps = browserDeps()): 'popup' | 'same_tab' {
  return startConnectPopup(deps).go(url);
}

/** True inside the sign-in popup after it comes back from the app. */
export function isConnectPopup(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.name === CONNECT_POPUP_NAME) return true;
  try {
    return window.sessionStorage.getItem(POPUP_MARK) === '1';
  } catch {
    return false;
  }
}

/** Forget that this window was a sign-in popup (it is done). */
export function clearConnectPopupMark(): void {
  try {
    window.sessionStorage.removeItem(POPUP_MARK);
  } catch {
    /* nothing to clean */
  }
}

/** Read `?connected=` / `?connect_error=` from the OAuth callback redirect. */
export function readConnectQuery(search: string): ConnectorsChannelMessage | null {
  const q = new URLSearchParams(search);
  const ok = q.get('connected');
  if (ok) return { type: 'connected', connectorId: ok };
  const err = q.get('connect_error');
  if (err !== null) return { type: 'connect_error', connectorId: q.get('connector'), error: err || 'oauth_failed' };
  return null;
}

/** The same search string without the connect-result keys. */
export function stripConnectQuery(search: string): string {
  const q = new URLSearchParams(search);
  q.delete('connected');
  q.delete('connect_error');
  q.delete('connector');
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** Tell every tab of this app that a connection changed. */
export function postConnectorMessage(msg: ConnectorsChannelMessage): void {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const ch = new BroadcastChannel(CONNECTORS_CHANNEL);
    ch.postMessage(msg);
    ch.close();
  } catch {
    /* the main tab still refetches when it regains focus */
  }
}

/**
 * Refetch when a popup reports back, or when this tab regains focus (the popup closed).
 * Returns a cleanup function.
 */
export function listenForConnectorChanges(
  refetch: () => void,
  onMessage?: (msg: ConnectorsChannelMessage) => void,
): () => void {
  let ch: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      ch = new BroadcastChannel(CONNECTORS_CHANNEL);
      ch.onmessage = (e: MessageEvent) => {
        const msg = e.data as ConnectorsChannelMessage | null;
        if (!msg || (msg.type !== 'connected' && msg.type !== 'connect_error')) return;
        onMessage?.(msg);
        refetch();
      };
    } catch {
      ch = null;
    }
  }
  const onFocus = () => refetch();
  window.addEventListener('focus', onFocus);
  return () => {
    window.removeEventListener('focus', onFocus);
    ch?.close();
  };
}
