// @vitest-environment jsdom
// OWNER: Slice E (web connect apps). The sign-in popup helper and its completion signals.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONNECTORS_CHANNEL, CONNECT_POPUP_NAME, type ConnectorsChannelMessage } from '../../../../shared/connectors';
import {
  isConnectPopup, listenForConnectorChanges, openConnectPopup, postConnectorMessage, readConnectQuery, startConnectPopup,
  stripConnectQuery, type PopupDeps,
} from '../popup';
import { FakeBroadcastChannel } from './fakeChannel';

function fakeWindow() {
  const store = new Map<string, string>();
  return {
    opener: {} as unknown,
    closed: false,
    location: { href: 'about:blank' },
    close: vi.fn(),
    sessionStorage: { setItem: (k: string, v: string) => store.set(k, v), getItem: (k: string) => store.get(k) ?? null },
    store,
  };
}

beforeEach(() => {
  FakeBroadcastChannel.reset();
  vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.name = '';
  sessionStorage.clear();
});

describe('openConnectPopup', () => {
  it('opens a blank named popup, cuts the opener, then sends it to the sign-in page', () => {
    const w = fakeWindow();
    const deps: PopupDeps = { open: vi.fn(() => w as unknown as WindowProxy), assign: vi.fn() };
    expect(openConnectPopup('https://vendor.example/authorize?x=1', deps)).toBe('popup');
    expect(deps.open).toHaveBeenCalledWith('about:blank', CONNECT_POPUP_NAME, 'popup,width=520,height=720');
    expect(w.opener).toBeNull();
    expect(w.location.href).toBe('https://vendor.example/authorize?x=1');
    expect(deps.assign).not.toHaveBeenCalled();
    expect([...w.store.values()]).toEqual(['1']);
  });

  it('falls back to this tab when the popup is blocked', () => {
    const deps: PopupDeps = { open: vi.fn(() => null), assign: vi.fn() };
    expect(openConnectPopup('https://vendor.example/authorize', deps)).toBe('same_tab');
    expect(deps.assign).toHaveBeenCalledWith('https://vendor.example/authorize');
  });

  it('a started popup can be cancelled when no sign-in is needed', () => {
    const w = fakeWindow();
    const p = startConnectPopup({ open: () => w as unknown as WindowProxy, assign: vi.fn() });
    p.cancel();
    expect(w.close).toHaveBeenCalled();
  });

  it('a popup the user already closed falls back to this tab', () => {
    const w = fakeWindow();
    const assign = vi.fn();
    const p = startConnectPopup({ open: () => w as unknown as WindowProxy, assign });
    w.closed = true;
    expect(p.go('https://vendor.example/a')).toBe('same_tab');
    expect(assign).toHaveBeenCalledWith('https://vendor.example/a');
  });
});

describe('connect query', () => {
  it('reads connected and connect_error, and strips them', () => {
    expect(readConnectQuery('?connected=linear')).toEqual({ type: 'connected', connectorId: 'linear' });
    expect(readConnectQuery('?connect_error=oauth_failed')).toEqual({ type: 'connect_error', connectorId: null, error: 'oauth_failed' });
    expect(readConnectQuery('?from=n1')).toBeNull();
    expect(stripConnectQuery('?from=n1&connected=linear')).toBe('?from=n1');
    expect(stripConnectQuery('?connect_error=x')).toBe('');
  });

  it('knows when it is the popup, by window name or by its own mark', () => {
    expect(isConnectPopup()).toBe(false);
    window.name = CONNECT_POPUP_NAME;
    expect(isConnectPopup()).toBe(true);
  });
});

describe('listenForConnectorChanges', () => {
  it('a channel message from the popup triggers a refetch', () => {
    const refetch = vi.fn();
    const onMessage = vi.fn();
    const stop = listenForConnectorChanges(refetch, onMessage);
    const msg: ConnectorsChannelMessage = { type: 'connected', connectorId: 'linear' };
    postConnectorMessage(msg);
    expect(onMessage).toHaveBeenCalledWith(msg);
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(FakeBroadcastChannel.posted).toEqual([{ name: CONNECTORS_CHANNEL, data: msg }]);
    stop();
    postConnectorMessage(msg);
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('refetches when the tab regains focus, and ignores stray messages', () => {
    const refetch = vi.fn();
    const stop = listenForConnectorChanges(refetch);
    window.dispatchEvent(new Event('focus'));
    expect(refetch).toHaveBeenCalledTimes(1);
    const other = new FakeBroadcastChannel(CONNECTORS_CHANNEL);
    other.postMessage({ type: 'something_else' });
    expect(refetch).toHaveBeenCalledTimes(1);
    stop();
    window.dispatchEvent(new Event('focus'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
