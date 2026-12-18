// @vitest-environment jsdom
// Resizable panes: widths are clamped, remembered per device, applied as CSS variables and
// followed across tabs; the grip works by pointer and by keyboard.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { STORAGE_PREFIX } from '../../shared/brand';
import { PANES, KEEP_FOR_TEXT, clampPane, installPaneWidths, paneStore, readPaneWidths, setPaneWidth } from '../../web/src/panes/paneWidths';
import { ResizeHandle } from '../../web/src/panes/ResizeHandle';

afterEach(cleanup);

const css = (v: string) => document.documentElement.style.getPropertyValue(v);

beforeEach(() => {
  localStorage.clear();
  for (const p of ['sidebar', 'chat', 'margin'] as const) setPaneWidth(p, PANES[p].def);
});

describe('pane widths', () => {
  it('starts at the defaults and leaves the CSS tokens alone', () => {
    expect(readPaneWidths()).toEqual({ sidebar: 264, chat: 400, margin: 264 });
    expect(css('--sidebar-w')).toBe('');
    expect(css('--chat-w')).toBe('');
  });

  it('applies a width as a CSS variable and remembers it', () => {
    setPaneWidth('chat', 520);
    expect(css('--chat-w')).toBe('520px');
    expect(localStorage.getItem(`${STORAGE_PREFIX}:pane:chat`)).toBe('520');
    expect(paneStore.get().chat).toBe(520);
    setPaneWidth('chat', PANES.chat.def);
    expect(css('--chat-w')).toBe('');
    expect(localStorage.getItem(`${STORAGE_PREFIX}:pane:chat`)).toBeNull();
  });

  it('keeps widths inside their limits and leaves room for the text', () => {
    expect(setPaneWidth('sidebar', 10)).toBe(PANES.sidebar.min);
    expect(setPaneWidth('sidebar', 9999)).toBe(PANES.sidebar.max);
    expect(clampPane('chat', 900, 1000)).toBe(1000 - KEEP_FOR_TEXT);
    expect(clampPane('chat', 900, 500)).toBe(PANES.chat.min);
  });

  it('ignores junk in storage and follows another tab', () => {
    localStorage.setItem(`${STORAGE_PREFIX}:pane:margin`, 'wide');
    expect(readPaneWidths().margin).toBe(264);
    const stop = installPaneWidths();
    localStorage.setItem(`${STORAGE_PREFIX}:pane:margin`, '340');
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: `${STORAGE_PREFIX}:pane:margin` }));
    });
    expect(paneStore.get().margin).toBe(340);
    expect(css('--card-w')).toBe('340px');
    stop();
  });

  it('a saved width is applied at start-up', () => {
    localStorage.setItem(`${STORAGE_PREFIX}:pane:sidebar`, '320');
    const stop = installPaneWidths();
    expect(css('--sidebar-w')).toBe('320px');
    stop();
  });
});

describe('ResizeHandle', () => {
  it('is a labelled separator with its current width', () => {
    render(<ResizeHandle pane="sidebar" grows="right" />);
    const h = screen.getByRole('separator', { name: 'Resize the sidebar' });
    expect(h.getAttribute('aria-valuenow')).toBe('264');
    expect(h.getAttribute('aria-orientation')).toBe('vertical');
  });

  it('steps with the arrow keys the way the pane grows, and Home resets', () => {
    render(<ResizeHandle pane="chat" grows="left" />);
    const h = screen.getByTestId('resize-chat');
    fireEvent.keyDown(h, { key: 'ArrowLeft' });
    expect(paneStore.get().chat).toBe(416);
    fireEvent.keyDown(h, { key: 'ArrowRight', shiftKey: true });
    expect(paneStore.get().chat).toBe(352);
    fireEvent.keyDown(h, { key: 'Home' });
    expect(paneStore.get().chat).toBe(400);
  });

  it('drags, saves on release, and resets on double-click', () => {
    render(<ResizeHandle pane="sidebar" grows="right" />);
    const h = screen.getByTestId('resize-sidebar');
    fireEvent.pointerDown(h, { button: 0, clientX: 264, pointerId: 1 });
    fireEvent.pointerMove(h, { clientX: 330, pointerId: 1 });
    expect(paneStore.get().sidebar).toBe(330);
    expect(localStorage.getItem(`${STORAGE_PREFIX}:pane:sidebar`)).toBeNull();
    fireEvent.pointerUp(h, { pointerId: 1 });
    expect(localStorage.getItem(`${STORAGE_PREFIX}:pane:sidebar`)).toBe('330');
    expect(document.documentElement.classList.contains('is-resizing-pane')).toBe(false);
    fireEvent.doubleClick(h);
    expect(paneStore.get().sidebar).toBe(264);
  });
});
