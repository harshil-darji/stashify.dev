# Features and screenshots

[← Back to the README](../README.md)

## Screenshots

Taken by the e2e smoke run (`npx playwright test e2e/smoke`) against the production build with the mock AI.

| | |
|---|---|
| ![Welcome note with a margin question and diagram](screenshots/welcome-note.png) | ![A margin question and reply](screenshots/note-thread-reply.png) |
| ![Side chat scoped to the note](screenshots/side-chat.png) | ![Dark mode](screenshots/note-dark.png) |
| ![Settings](screenshots/settings.png) | ![Phone: cards under the sentence](screenshots/phone-inline-cards.png) |
| ![Web search with no setup: the side chat cites pages found by the AI tool's own web search](screenshots/web-search.png) | ![The link popover under a link in a note: the address with Open, Copy, Edit and Remove](screenshots/link-popover.png) |

Signing in and connecting apps:

| | |
|---|---|
| ![Owner setup on a fresh install](screenshots/owner-setup.png) | ![Password sign-in](screenshots/signin-password.png) |
| ![Settings: Sign-in & devices, with a pairing code](screenshots/settings-devices.png) | ![Settings: People & access](screenshots/settings-access.png) |
| ![Settings: Connect apps with one app connected](screenshots/settings-apps.png) | ![A connection: access level and tools](screenshots/settings-apps-connection.png) |
| ![The side chat asking before an app call that makes changes](screenshots/chat-approval.png) | ![Sign-in with every method on (development)](screenshots/signin.png) |
| ![Settings: AI engine, using the owner's own command-line tool](screenshots/settings-ai-engine.png) | ![Settings › AI, the first section, with the engine list and your own key](screenshots/settings-ai-section.png) |
| ![Co-writer mode: the side chat drafts an intro on request](screenshots/cowriter.png) | ![The margin menu: Resolve all, Dismiss all, Clear and go quiet](screenshots/margin-menu.png) |
| ![The margin bar: lost and resolved notes in view at the top of the margin, far down a long note](screenshots/margin-bar.png) | ![Desktop: wider margin notes and a wider side chat, dragged from their edges](screenshots/layout-desktop.png) |
| ![Tablet: the note with its margin question beside it](screenshots/layout-tablet.png) | ![Phone: the margin question opens right under its sentence](screenshots/layout-phone.png) |
| ![A failed side chat answer: the friendly line with its Details popover open](screenshots/error-details.png) | ![The same Details popover in dark mode](screenshots/error-details-dark.png) |

## Everything it does

### Writing

- **A calm, paper-like editor.** Sans-serif for your words, serif for the AI's. Almost no chrome; header controls stay faded until you reach for them.
- **Markdown in, structure out.** Paste Markdown and get real headings, nested lists, task lists, quotes, code blocks with highlighting, tables and math (inline `$…$` and block `$$…$$`, rendered with KaTeX).
- **Slash menu** (`/`) for block types, tables, task lists, math, dividers and images.
- **Selection toolbar** for block type, bold/italic/underline/strike/code, links, seven ink colours, and the AI actions below.
- **Links.** Typed or pasted URLs and Markdown `[text](url)` links become links. A click puts the caret in a link and shows a small card with its address and Open, Copy, Edit and Remove; `Mod`-click opens it in a new tab. Only web and email links are ever linked or opened.
- **Images.** Paste or drop images into a note. They are stored per user on your server, and vision-capable models can see them.

### The AI in the margin

- **Reads along.** After you pause, the AI reads the paragraphs you changed and may leave a note on one sentence: a factual slip, a gap in reasoning, an unclear claim, a missed chance tied to your goal. Most reads end in silence, and silent reads don't count toward any limit.
- **Anchored to sentences, not positions.** Each note sticks to the sentence it quotes, through edits, undo and other tabs. If you rewrite the sentence, the note steps aside; undo brings it back.
- **Only when asked.** Switch a note to "Only when asked" and the AI stays quiet until you call it by name at the start of a sentence (for example `Stashify, what am I missing here?`) or use an action.
- **Look at this** (`Mod-Enter` on a selection), **Ask…** (a question about the selection), and **Sketch it** (a small explanatory diagram you can step through).
- **Threads.** Reply to any note. Resolve, dismiss (with undo), or pin it. Replies stream in. A thread resolves itself when you say you've got it. Copy, read aloud, open full screen, or turn a thread into a new note.
- **Clear a noisy margin.** While a note has open margin notes, the header shows a count (**3 open**). Its menu has **Resolve all**, **Dismiss all**, and **Clear and go quiet**, which dismisses them all and switches the note to "Only when asked". Pinned notes always stay, and one Undo brings everything back, the reading mode included.
- **The margin bar.** "1 note lost its sentence" and "Show resolved (2)" stay pinned at the top of the right margin while you scroll, so you never have to go to the end of a long note to find them. On narrow screens they sit in the bottom corner.
- **Steer this note.** Give a note a goal ("quiz me, don't give me answers", "I'm venting, no advice") and the AI follows it.
- **Reviewers.** Pick a reviewer for each note: a close reader, a Socratic questioner, a line editor, a skeptic, a systems thinker, or a listener for journaling. Write your own; every edit is versioned and old versions can be restored.
- **Web lookups** (optional, per note). The AI can check claims against a search engine and cites sources as `[1]`. It works with no setup: Claude Code and Codex search with their own web search, and every other engine falls back to Wikipedia. Add Brave or SearXNG for full web results ([Web search](configuration.md#web-search)).
- **Margin layouts.** Cards in both margins, the right margin only, or small marks that open a card. On phones, notes appear inline under their sentence.

### Side chat

- A note-scoped chat drawer (`Mod-J`) that streams its answers.
- On long notes it pulls in the parts that matter for each question, so nothing in the middle is missed.
- Web answers keep their sources, and later questions about "that source" still know what it was. The **Web** toggle is on offer with no setup.
- Optional workspace search lets it find facts in your other notes.
- With [apps connected](connect-apps.md), it can look things up in them on its own, and asks you before anything that would change something there.
- It only remembers things about you when you ask ("remember that I teach 9th grade"), and shows you what it saved, with undo.
- By default it won't write your essay for you. It will help you write it.
- **Error details.** When the model fails, the short friendly line gets a **Details** link that opens a small popover with the engine and model, the HTTP status, a cleaned-up error message (keys and tokens removed), a one-line fix where the cause is known, and **Copy details**. Margin asks, replies, sketches and read-along failures show the same link on their notice.

### Co-writer mode

- A per-note switch in the note header (pen icon, **Co-writer**). Off by default.
- When it's on, the side chat drafts, rewrites, expands and polishes when you ask, and personas like a blog writer can do their job. Asking in the margin (select text and ask) can get a short rewrite back.
- A chip under the header shows it's on, with **Turn off** beside it. The switch is saved on the note and copied when you duplicate it.
- It changes only that note. Every other note keeps the think-with-you rules.

### Your notebook

- **Resizable panes.** Drag the edge of the sidebar, the side chat or the margin notes to make them wider or narrower; double-click or press `Home` on the edge to reset. Widths are remembered on each device. On phones and touch tablets the panes are drawers and the margin questions open under their sentence.
- **Library and folders**, a sidebar hidden by default, and **quick find** (`Mod-K`) to open, create (`Folder / Name` files a note), or delete notes.
- **About you.** A short, visible, editable list of facts the AI may use. Nothing is added behind your back.
- **Settings** with search: theme (light/dark/system), text size, page width, AI ink colour and lettering, reading pace, margin placement, default mode, voice, your own API key, usage, and help.
- **Share** a read-only link to a note, with or without its margin notes. Links are unlisted (`noindex`) and can be revoked.
- **Export** to Markdown, HTML or PDF (print), with an option for just your words.
- **Voice.** Hold `Alt` to dictate (double-tap for hands-free), and have notes read aloud by the browser or a server voice.

### Accounts

- **The first visitor sets up the owner** with an email and, if they like, a password. Without one, this computer and the home network sign the owner in automatically. The owner decides when to ask for sign-in (always, only away from home, or never) and who else gets an account: invite links (the default) or open sign-ups.
- **Sign in with a password**, an email link or Google, or with a **pairing code**: a short code from a device where you're already signed in, no password needed.
- **Sign-in & devices** lists every signed-in browser and signs any of them out at once.
- Every account's notes are private to it.

### Never lose a word

- Notes are stored locally first (IndexedDB) and synced to the server as CRDT updates (Yjs). Two tabs, offline edits, a server restart or a crash mid-save merge cleanly instead of overwriting each other.
- A visible save status ("Saved on this device" while offline), and a leave-page guard while anything is unsynced.

### Keyboard

| Keys | Action |
|---|---|
| `Mod-K` | Quick find |
| `Mod-J` | Side chat |
| `Mod-\` | Sidebar |
| `Mod-,` | Settings |
| `Mod-Enter` | Look at the selection |
| `Mod`-click a link | Open it in a new tab |
| `Esc` | Close the top overlay |

`Mod` is `Cmd` on macOS and `Ctrl` elsewhere.
