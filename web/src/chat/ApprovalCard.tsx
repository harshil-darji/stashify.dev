// OWNER: Slice E (chat approval card). A connector call waiting for the writer: which app, which
// tool, and the exact arguments that will run. Allow once or don't allow.
import { useState } from 'react';
import type { ApprovalStatus, ToolApproval, ToolEffect } from '../../../shared/connectors';

const EFFECT_BADGE: Record<ToolEffect, string> = {
  read: 'Reads',
  write: 'Makes changes',
  destructive: 'Deletes',
};

const STATUS_TEXT: Record<Exclude<ApprovalStatus, 'pending'>, string> = {
  approved: 'Allowed',
  done: 'Allowed',
  denied: 'Not allowed',
  expired: 'Expired',
  error: 'Failed',
};

/** Lines shown before "Show all". */
export const ARGS_PREVIEW_LINES = 12;

/** The arguments, pretty-printed. They are canonical JSON from the server; shown as-is if not. */
export function prettyArgs(argsJson: string): string {
  try {
    return JSON.stringify(JSON.parse(argsJson), null, 2);
  } catch {
    return argsJson;
  }
}

export function ApprovalCard(props: {
  approval: ToolApproval;
  /** Something else is streaming, or this decision is being sent. */
  busy: boolean;
  onDecide(decision: 'approve' | 'deny'): void;
  /** For tests: the current time. */
  now?: number;
}) {
  const a = props.approval;
  const [open, setOpen] = useState(false);
  const pretty = prettyArgs(a.argsJson);
  const lines = pretty.split('\n');
  const long = lines.length > ARGS_PREVIEW_LINES;
  const shown = long && !open ? `${lines.slice(0, ARGS_PREVIEW_LINES).join('\n')}\n…` : pretty;
  const lapsed = a.status === 'pending' && (props.now ?? Date.now()) > a.expiresAt;
  const status: ApprovalStatus = lapsed ? 'expired' : a.status;
  const titleId = `approval-${a.callId}`;

  return (
    <div className={`chat-approval is-${status}`} data-testid="approval-card" data-status={status} role="group" aria-labelledby={titleId}>
      <p className="chat-approval-title" id={titleId}>
        <strong>{a.connectorName}</strong> wants to <code className="chat-approval-tool">{a.toolName}</code>
      </p>
      <div className="chat-approval-badges">
        <span className={`chat-approval-badge is-${a.effect}`} data-testid="approval-effect">{EFFECT_BADGE[a.effect]}</span>
        {!a.reviewed && <span className="chat-approval-badge is-unreviewed" data-testid="approval-unreviewed">Unreviewed app</span>}
      </div>
      <pre className="chat-approval-args" data-testid="approval-args" aria-label="Exactly what it will send">{shown}</pre>
      {long && (
        <button type="button" className="chat-link" data-testid="approval-show-all" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? 'Show less' : 'Show all'}
        </button>
      )}
      {status === 'pending' ? (
        <div className="chat-approval-actions">
          <button
            type="button"
            className="chat-approval-btn is-allow"
            data-testid="approval-allow"
            disabled={props.busy}
            onClick={() => props.onDecide('approve')}
          >
            Allow once
          </button>
          <button
            type="button"
            className="chat-approval-btn"
            data-testid="approval-deny"
            disabled={props.busy}
            onClick={() => props.onDecide('deny')}
          >
            Don't allow
          </button>
        </div>
      ) : (
        <p className="chat-approval-status" data-testid="approval-status" role="status">{STATUS_TEXT[status]}</p>
      )}
    </div>
  );
}
