// Settings › AI › AI engine. Owner only: run the AI on the server's own connection, the
// owner's own key, or the owner's own subscription through a command-line tool installed on the
// server (Claude Code, Codex, Grok, Gemini CLI and the others the server's harness lists).
// Tools the server finds get a card each; the rest are listed under "Not on this server" with
// how to sign in once installed. Members never see this row (the server refuses them anyway).
import { useEffect, useState, type FormEvent } from 'react';
import { useStore } from '../../lib/store';
import { ApiError, request } from '../../lib/api';
import { sessionStore } from '../../state/session';
import { refreshAiStatus } from '../../state/boot';
import { settingsStore } from '../settingsStore';
import {
  AI_ENGINE_EXPLAINER, AI_ENGINE_MODEL_MAX, AI_ENGINE_ROUTES,
  type AiEngine, type AiEnginePatch, type AiEngineState, type AiEngineTestResponse, type CliEngine, type CliEngineInfo,
} from '../../../../shared/aiEngine';
import { SetRow } from '../controls';
import { SECTION_ITEMS, type SettingItem } from '../items';
import './aiEngine.css';

export const AI_ENGINE_ITEM: SettingItem = SECTION_ITEMS.ai.find((i) => i.id === 'aiEngine')!;

/** What a member sees in place of the choice: the owner picks the engine for the whole site. */
export const AI_ENGINE_MEMBER_NOTE = 'The owner of this site chooses which AI runs here. You can still use your own API key below.';

export const aiEngineApi = {
  get: () => request<AiEngineState>('GET', AI_ENGINE_ROUTES.engine),
  patch: (b: AiEnginePatch) => request<AiEngineState>('PATCH', AI_ENGINE_ROUTES.engine, b),
  test: (engine: CliEngine, model: string | null) => request<AiEngineTestResponse>('POST', AI_ENGINE_ROUTES.test, { engine, model }),
};

const errText = (e: unknown) => (e instanceof ApiError ? e.message : 'That did not save. Check your connection and try again.');

function seconds(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** "Installed · 2.1.0 · Signed in", as far as the tool says. */
function foundLine(info: CliEngineInfo): string {
  if (!info.installed) return 'Not found on this server';
  const parts = ['Installed'];
  if (info.version) parts.push(info.version);
  if (info.signedIn === true) parts.push('Signed in');
  if (info.signedIn === false) parts.push('Not signed in');
  return parts.join(' · ');
}

function CliCard(props: {
  info: CliEngineInfo;
  selected: boolean;
  busy: boolean;
  onPick: () => void;
  onModel: (model: string | null) => Promise<void>;
}) {
  const { info } = props;
  const [model, setModel] = useState(info.model ?? '');
  const [test, setTest] = useState<{ state: 'idle' | 'running' } | { state: 'done'; res: AiEngineTestResponse }>({ state: 'idle' });
  useEffect(() => { setModel(info.model ?? ''); }, [info.model]);

  const saveModel = async () => {
    const next = model.trim() || null;
    if (next === (info.model ?? null)) return;
    await props.onModel(next);
  };

  const runTest = async () => {
    setTest({ state: 'running' });
    try {
      await saveModel();
      const res = await aiEngineApi.test(info.id, model.trim() || null);
      setTest({ state: 'done', res });
    } catch (e) {
      setTest({ state: 'done', res: { ok: false, reply: null, message: errText(e), ms: 0 } });
    }
  };

  const id = `ai-engine-${info.id}`;
  return (
    <div className={`aie-card${props.selected ? ' is-on' : ''}`} data-testid={`ai-engine-card-${info.id}`}>
      <label className="aie-pick" htmlFor={id}>
        <input
          id={id}
          type="radio"
          name="ai-engine"
          value={info.id}
          checked={props.selected}
          disabled={!info.installed || props.busy}
          onChange={props.onPick}
          data-testid={`ai-engine-${info.id}`}
        />
        <span className="aie-name">{info.label}</span>
        <span className="aie-found" data-testid={`ai-engine-found-${info.id}`}>{foundLine(info)}</span>
      </label>
      {info.problem && info.signedIn !== false && <p className="aie-signin" data-testid={`ai-engine-problem-${info.id}`}>{info.problem}</p>}
      <p className="aie-signin">Sign in: {info.signIn}</p>
      <form className="aie-model" onSubmit={(e: FormEvent) => { e.preventDefault(); void saveModel(); }}>
        <label className="set-field">
          <span>Model <span className="set-muted">(optional)</span></span>
          <input
            className="set-input"
            placeholder="The tool's default"
            spellCheck={false}
            maxLength={AI_ENGINE_MODEL_MAX}
            value={model}
            list={info.models.length ? `${id}-models` : undefined}
            data-testid={`ai-engine-model-${info.id}`}
            onChange={(e) => setModel(e.currentTarget.value)}
            onBlur={() => { void saveModel(); }}
          />
        </label>
        {info.models.length > 0 && (
          <datalist id={`${id}-models`}>
            {info.models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </datalist>
        )}
        <button
          type="button"
          className="set-btn"
          disabled={!info.installed || test.state === 'running'}
          onClick={runTest}
          data-testid={`ai-engine-test-${info.id}`}
        >
          {test.state === 'running' ? 'Testing…' : 'Test'}
        </button>
      </form>
      {test.state === 'done' && (
        test.res.ok ? (
          <p className="set-status" role="status" data-testid={`ai-engine-result-${info.id}`}>
            OK. It answered “{test.res.reply}” in {seconds(test.res.ms)}.
          </p>
        ) : (
          <p className="set-error" role="alert" data-testid={`ai-engine-result-${info.id}`}>{test.res.message}</p>
        )
      )}
    </div>
  );
}

/** A tool the server didn't find: its name and how to sign in once it is installed. */
function MissingTool({ info }: { info: CliEngineInfo }) {
  // No command at all: a tool that is set up by name (the custom ACP agent).
  const found = info.command ? `Not found on this server (looked for ${info.command})` : (info.problem ?? 'Not set up on this server');
  return (
    <li className="aie-missing-item" data-testid={`ai-engine-card-${info.id}`}>
      <span className="aie-name">{info.label}</span>
      <span className="aie-found" data-testid={`ai-engine-found-${info.id}`}>{found}</span>
      <span className="aie-signin">{info.command ? 'Once installed' : 'Once set up'}: {info.signIn}</span>
    </li>
  );
}

export function AiEngineRow() {
  const member = useStore(sessionStore, (s) => s.auth?.role === 'member');
  // Saving or removing the own key below changes which choices make sense: ask again.
  const hasKey = useStore(settingsStore, (s) => s.data?.ownAi.hasKey ?? false);
  const [data, setData] = useState<AiEngineState | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'hidden' | 'error'>(member ? 'hidden' : 'loading');
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);

  useEffect(() => {
    if (member) { setState('hidden'); return undefined; }
    let live = true;
    aiEngineApi.get().then(
      (d) => { if (live) { setData(d); setState('ready'); } },
      (e: unknown) => {
        if (!live) return;
        // 403: not the owner. Show nothing new.
        setState(e instanceof ApiError && (e.status === 403 || e.code === 'owner_only') ? 'hidden' : 'error');
      },
    );
    return () => { live = false; };
  }, [member, attempt, hasKey]);

  if (state === 'loading') return null;
  if (state === 'hidden') {
    return (
      <SetRow item={AI_ENGINE_ITEM}>
        {() => <p className="set-muted" data-testid="ai-engine-member">{AI_ENGINE_MEMBER_NOTE}</p>}
      </SetRow>
    );
  }
  if (state === 'error' || !data) {
    return (
      <p className="set-error" role="alert">
        The AI engine choice didn’t load. <button type="button" className="set-link" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
      </p>
    );
  }

  const save = async (patch: AiEnginePatch, done?: string) => {
    setBusy(true); setMsg(null);
    try {
      setData(await aiEngineApi.patch(patch));
      if (done) setMsg({ text: done, error: false });
      if (patch.engine) void refreshAiStatus();
    } catch (e) {
      setMsg({ text: errText(e), error: true });
    } finally {
      setBusy(false);
    }
  };

  const installed = data.engines.filter((e) => e.installed);
  // A saved choice whose tool has gone missing keeps a card, so it can be seen and changed.
  const missing = data.engines.filter((e) => !e.installed && e.id !== data.engine);
  const gone = data.engines.find((e) => !e.installed && e.id === data.engine);
  if (gone) installed.push(gone);

  const pick = (engine: AiEngine, label: string) => save({ engine }, `Saved. Your AI now runs on ${label}.`);

  return (
    <SetRow item={AI_ENGINE_ITEM} stacked hint={AI_ENGINE_EXPLAINER}>
      {(ids) => (
        <div className="aie" role="radiogroup" aria-labelledby={ids.labelId} aria-describedby={ids.hintId} data-testid="ai-engine">
          <label className={`aie-card aie-pick${data.engine === 'server' ? ' is-on' : ''}`}>
            <input type="radio" name="ai-engine" value="server" checked={data.engine === 'server'} disabled={busy}
              onChange={() => pick('server', 'this server’s own connection')} data-testid="ai-engine-server" />
            <span className="aie-name">This server’s connection</span>
            <span className="aie-found">The default for everyone here</span>
          </label>
          <label className={`aie-card aie-pick${data.engine === 'own_key' ? ' is-on' : ''}`}>
            <input type="radio" name="ai-engine" value="own_key" checked={data.engine === 'own_key'} disabled={busy || !data.hasOwnKey}
              onChange={() => pick('own_key', 'your own key')} data-testid="ai-engine-own_key" />
            <span className="aie-name">Your own key</span>
            <span className="aie-found">{data.hasOwnKey ? 'Saved below' : 'Add a key below first'}</span>
          </label>
          {data.cliPaused && (
            <p className="set-error" role="note" data-testid="ai-engine-paused">
              Sign-in is set to never, so anyone with the address acts as you. Your subscription tools stay off until you change that in People &amp; access.
            </p>
          )}
          {installed.map((info) => (
            <CliCard
              key={info.id}
              info={info}
              selected={data.engine === info.id}
              busy={busy}
              onPick={() => { void pick(info.id, info.label); }}
              onModel={(model) => save({ models: { [info.id]: model } })}
            />
          ))}
          {missing.length > 0 && (
            <details className="aie-missing" open={installed.length === 0} data-testid="ai-engine-missing">
              <summary>Not on this server ({missing.length})</summary>
              <ul>
                {missing.map((info) => <MissingTool key={info.id} info={info} />)}
              </ul>
            </details>
          )}
          {msg && <p className={msg.error ? 'set-error' : 'set-status'} role={msg.error ? 'alert' : 'status'} data-testid="ai-engine-msg">{msg.text}</p>}
        </div>
      )}
    </SetRow>
  );
}
