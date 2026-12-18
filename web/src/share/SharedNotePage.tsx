// OWNER: S16 share-export. Public read-only page (/s/:token): renders the shared note's
// document read-only (React elements, sanitised), optional margin notes, a quiet link to
// start a notebook of your own, and a noindex robots meta.
import { useEffect, useMemo, useState } from 'react';
import { APP_NAME, APP_TAGLINE, AI_CALL_NAME } from '../../../shared/brand';
import { PAGES, type PublicShare } from '../../../shared/api';
import type { Thought } from '../../../shared/types';
import { api, ApiError } from '../lib/api';
import { AiText } from '../threads/AiText';
import { linkifyPlain } from '../threads/markdown';
import { DiagramView } from '../diagrams/DiagramView';
import { DocView } from './DocView';
import { anchorThoughts, docFromYjsState, exportableThoughts, type Anchor, type Anchoring, type DocNode } from './docModel';
import './sharedPage.css';

type Load =
  | { state: 'loading' }
  | { state: 'gone' }
  | { state: 'error' }
  | { state: 'ready'; share: PublicShare; title: string; doc: DocNode };

/** Adds robots/referrer metas while mounted. */
function useHeadMeta(name: string, content: string): void {
  useEffect(() => {
    const el = document.createElement('meta');
    el.name = name;
    el.content = content;
    el.setAttribute('data-share-meta', '');
    document.head.appendChild(el);
    return () => el.remove();
  }, [name, content]);
}

export function SharedNotePage(props: { token: string }) {
  const { token } = props;
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [active, setActive] = useState<number | null>(null);

  useHeadMeta('robots', 'noindex, nofollow, noarchive');
  useHeadMeta('referrer', 'no-referrer');

  useEffect(() => {
    let live = true;
    setLoad({ state: 'loading' });
    api.publicShare(token).then(
      (share) => {
        if (!live) return;
        try {
          const { title, doc } = docFromYjsState(share.state);
          setLoad({ state: 'ready', share, title: share.title || title, doc });
        } catch {
          setLoad({ state: 'error' });
        }
      },
      (e: unknown) => {
        if (!live) return;
        setLoad(e instanceof ApiError && e.status === 404 ? { state: 'gone' } : { state: 'error' });
      },
    );
    return () => { live = false; };
  }, [token]);

  useEffect(() => {
    if (load.state !== 'ready') return;
    const prev = document.title;
    document.title = `${load.title || 'Untitled'} · ${APP_NAME}`;
    return () => { document.title = prev; };
  }, [load]);

  if (load.state === 'loading') {
    return <main className="shr-page" aria-busy="true"><p className="shr-quiet">Opening…</p></main>;
  }
  if (load.state !== 'ready') {
    return (
      <main className="shr-page shr-empty">
        <Wordmark />
        <h1 className="shr-empty-title">{load.state === 'gone' ? 'This link isn’t active.' : 'This page didn’t load.'}</h1>
        <p className="shr-quiet">
          {load.state === 'gone'
            ? 'The writer may have stopped sharing it.'
            : 'Check your connection and try again in a moment.'}
        </p>
        <MakeYourOwn />
      </main>
    );
  }
  return <SharedNote token={token} share={load.share} title={load.title} doc={load.doc} active={active} setActive={setActive} />;
}

function SharedNote(p: { token: string; share: PublicShare; title: string; doc: DocNode; active: number | null; setActive(n: number | null): void }) {
  const { share, doc } = p;
  const anchoring: Anchoring | null = useMemo(
    () => (share.thoughts ? anchorThoughts(doc, exportableThoughts(share.thoughts)) : null),
    [share.thoughts, doc],
  );
  const imageSrc = (src: string) => `${src}?share=${encodeURIComponent(p.token)}`;
  const updated = new Date(share.updatedAt);
  const focusNote = (n: number) => {
    p.setActive(n);
    document.getElementById(`note-${n}`)?.focus({ preventScroll: false });
  };

  return (
    <div className="shr-page">
      <header className="shr-top">
        <Wordmark />
        <span className="shr-readonly">Read-only</span>
      </header>
      <main className={`shr-main${anchoring && anchoring.ordered.length ? ' with-notes' : ''}`}>
        <article className="shr-article" aria-labelledby="shr-title">
          <h1 id="shr-title" className="shr-title">{p.title || 'Untitled'}</h1>
          <p className="shr-byline">
            {share.authorName ? <>By {share.authorName} · </> : null}
            <time dateTime={updated.toISOString()}>{updated.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}</time>
          </p>
          <DocView
            doc={doc}
            anchoring={anchoring}
            imageSrc={imageSrc}
            activeNote={p.active}
            onAnchorClick={focusNote}
            renderNotes={(anchors) => anchors.map((a) => (
              <NoteCard key={a.n} anchor={a} active={p.active === a.n} onFocus={() => p.setActive(a.n)} />
            ))}
          />
          {anchoring && anchoring.unanchored.length > 0 && (
            <section className="shr-unanchored" aria-label="Notes on text that has since changed">
              <h2 className="shr-small-head">Notes on text that has since changed</h2>
              {anchoring.unanchored.map((t) => <NoteBody key={t.id} thought={t} showQuote />)}
            </section>
          )}
        </article>
      </main>
      <footer className="shr-foot">
        <MakeYourOwn />
      </footer>
    </div>
  );
}

function NoteCard(p: { anchor: Anchor; active: boolean; onFocus(): void }) {
  const { anchor } = p;
  return (
    <div
      id={`note-${anchor.n}`}
      className={`shr-note${p.active ? ' is-active' : ''}${anchor.thought.status === 'resolved' ? ' is-resolved' : ''}`}
      tabIndex={-1}
      onFocus={p.onFocus}
      onClick={p.onFocus}
      data-testid="share-note"
    >
      <a className="shr-note-num" href={`#ref-${anchor.n}`} aria-label={`Back to the text for note ${anchor.n}`}>{anchor.n}</a>
      <NoteBody thought={anchor.thought} />
    </div>
  );
}

function NoteBody(p: { thought: Thought; showQuote?: boolean }) {
  const t = p.thought;
  return (
    <div className="shr-note-body">
      {p.showQuote && <blockquote className="shr-note-quote">{t.quote}</blockquote>}
      {t.messages.map((m) => (
        m.author === 'ai' ? (
          <div key={m.id} className="shr-msg is-ai ai-voice" aria-label={`${AI_CALL_NAME} wrote`}>
            {m.text.trim() ? <AiText text={m.text} sources={m.sources} /> : null}
            {m.svg ? <DiagramView svg={m.svg} /> : null}
          </div>
        ) : (
          <p key={m.id} className="shr-msg is-me">{linkifyPlain(m.text)}</p>
        )
      ))}
      {t.status === 'resolved' && <span className="shr-resolved">Resolved</span>}
    </div>
  );
}

function Wordmark() {
  return (
    <a className="shr-wordmark" href={PAGES.home} aria-label={APP_NAME}>
      <span className="shr-wordmark-name">{APP_NAME}</span>
      <span className="shr-wordmark-dot" aria-hidden="true" />
    </a>
  );
}

function MakeYourOwn() {
  return (
    <p className="shr-own">
      Written in {APP_NAME}. {APP_TAGLINE}{' '}
      <a href={PAGES.home} data-testid="share-make-your-own">Start your own</a>
    </p>
  );
}
