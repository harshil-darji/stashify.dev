// @vitest-environment jsdom
// The "Details" popover next to an AI failure: opens anchored to its link, shows the engine,
// model, status, message and fix, copies a plain-text block, and closes on Escape (focus back
// on the link), on a click outside and on its close button.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ErrorDetails } from '../ErrorDetails';
import { formatErrorDetail, type AiErrorDetail } from '../../../../shared/aiError';

const detail: AiErrorDetail = {
  engine: 'OpenAI-compatible',
  model: 'gpt-x',
  status: 429,
  code: 'rate_limit',
  message: 'The AI service is rate limiting requests.',
  hint: 'The provider is limiting requests. Wait a minute and try again.',
};

afterEach(() => cleanup());

describe('ErrorDetails', () => {
  it('opens a popover with the engine, model, status, message and fix', async () => {
    const user = userEvent.setup();
    render(<p>The model had trouble answering. <ErrorDetails detail={detail} /></p>);
    const link = screen.getByTestId('error-details-link');
    expect(link.textContent).toBe('Details');
    expect(link.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('error-details')).toBeNull();

    await user.click(link);
    const pop = screen.getByRole('dialog', { name: 'Rate limited' });
    expect(link.getAttribute('aria-expanded')).toBe('true');
    expect(link.getAttribute('aria-controls')).toBe(pop.id);
    expect(screen.getByTestId('error-details-engine').textContent).toBe('OpenAI-compatible · gpt-x');
    expect(screen.getByTestId('error-details-status').textContent).toBe('429');
    expect(screen.getByTestId('error-details-message').textContent).toBe('The AI service is rate limiting requests.');
    expect(screen.getByTestId('error-details-hint').textContent).toBe('Fix: The provider is limiting requests. Wait a minute and try again.');
    expect(screen.queryByTestId('error-details-debug')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(pop));
  });

  it('leaves out the status and fix when there are none, and shows owner-only debug text', async () => {
    const user = userEvent.setup();
    render(<ErrorDetails detail={{ engine: 'Claude Code', model: 'Claude Code', code: 'unknown', message: 'It said: boom', debug: 'at x (/srv/app.js:1:1)' }} />);
    await user.click(screen.getByTestId('error-details-link'));
    expect(screen.getByTestId('error-details-engine').textContent).toMatch(/^Claude Code$/);
    expect(screen.queryByTestId('error-details-status')).toBeNull();
    expect(screen.queryByTestId('error-details-hint')).toBeNull();
    expect(screen.getByTestId('error-details-debug').textContent).toContain('/srv/app.js');
  });

  it('Escape closes it and puts focus back on the link', async () => {
    const user = userEvent.setup();
    render(<ErrorDetails detail={detail} />);
    const link = screen.getByTestId('error-details-link');
    await user.click(link);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('error-details')));
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('error-details')).toBeNull();
    expect(document.activeElement).toBe(link);
    expect(link.getAttribute('aria-expanded')).toBe('false');
  });

  it('is reachable from the keyboard alone', async () => {
    const user = userEvent.setup();
    render(<ErrorDetails detail={detail} />);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByTestId('error-details-link'));
    await user.keyboard('{Enter}');
    expect(screen.getByTestId('error-details')).toBeTruthy();
    await user.tab(); // into the popover: its close button
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close details' }));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByTestId('error-details-copy'));
  });

  it('a click outside closes it; so does its close button', async () => {
    const user = userEvent.setup();
    render(<div><button type="button">elsewhere</button><ErrorDetails detail={detail} /></div>);
    await user.click(screen.getByTestId('error-details-link'));
    fireEvent.mouseDown(screen.getByText('elsewhere'));
    expect(screen.queryByTestId('error-details')).toBeNull();
    await user.click(screen.getByTestId('error-details-link'));
    await user.click(screen.getByRole('button', { name: 'Close details' }));
    expect(screen.queryByTestId('error-details')).toBeNull();
  });

  it('Copy details writes a plain-text block to the clipboard', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<ErrorDetails detail={detail} />);
    await user.click(screen.getByTestId('error-details-link'));
    await user.click(screen.getByTestId('error-details-copy'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(formatErrorDetail(detail)));
    expect(writeText.mock.calls[0][0]).toContain('Status: 429');
    expect(await screen.findByText('Copied')).toBeTruthy();
  });
});
