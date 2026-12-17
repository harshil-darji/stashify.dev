// OWNER: S19 app-shell. Copy for the one-time welcome note. Fresh copy, written for this app.
// The deliberate error is MOCK_FACTS[0].example (the "visible from the Moon" myth), so the
// mock provider and a real model agree on what is wrong with it.
import { AI_CALL_NAME, APP_NAME } from '../../shared/brand';
import { MOCK_FACTS } from '../../shared/ai';

const fact = MOCK_FACTS[0];

/** The planted sentence. The seeded thread quotes exactly this. */
export const WELCOME_ERROR_SENTENCE = fact.example;

export const WELCOME_TITLE = `Welcome to ${APP_NAME}`;

export const WELCOME_MARKDOWN = [
  `This page is yours to write on. ${AI_CALL_NAME} reads along while you work and, once in a while, leaves a short note in the margin next to the sentence it is about. Most of the time it stays quiet. That is on purpose: a margin full of comments is a margin nobody reads.`,
  '',
  '## Try it on this',
  '',
  `Some facts get repeated so often that nobody stops to check them. ${WELCOME_ERROR_SENTENCE} You will find it in quiz books, travel guides and school projects.`,
  '',
  'See the dotted line under that sentence? A note is attached to it. Click the line to open the thread, reply in your own words, and resolve it when you are satisfied.',
  '',
  '## How to work with it',
  '',
  `- **Reads along** is the default. ${AI_CALL_NAME} takes a look after you pause, and only says something when a sentence deserves a second look.`,
  '- **Only when asked** keeps the margin empty until you ask. Switch between the two in the row above the title.',
  '- Select a few words and press `Cmd/Ctrl + Enter` to get a note on just that part.',
  `- Begin a new line with \`${AI_CALL_NAME},\` and a question, and the answer lands in the margin.`,
  '- Press `Cmd/Ctrl + J` to talk about the whole note in a side chat, `Cmd/Ctrl + K` to find or start a note, and `Cmd/Ctrl + \\` to show your notes.',
  '',
  '## One promise',
  '',
  `${AI_CALL_NAME} will not write your piece for you. It asks questions, points at gaps and checks claims, so the thinking stays yours.`,
  '',
  'Delete this note whenever you like. The next one starts blank.',
].join('\n');

/** First AI message of the seeded thread (the same question the mock asks about this fact). */
export const WELCOME_QUESTION = fact.question;

/** The writer's reply in the seeded thread, so the thread shows a full exchange. */
export const WELCOME_USER_REPLY = 'I have heard that one for years. How small would it actually look?';

/** The follow-up answer that carries the diagram. */
export const WELCOME_FOLLOW_UP =
  'About as small as a single hair seen from five kilometres away. The naked eye needs something closer to a hundred kilometres wide at that distance. Given that, what is the sentence really resting on?';

/**
 * A scale comparison drawn to the diagram rules: CSS variables only, stroke 1.5, round caps,
 * three steps with captions. 6 m at 384,000 km is about 1.6e-8 rad; the eye resolves about
 * 1 arcminute (2.9e-4 rad), i.e. ~110 km at that range.
 */
export const WELCOME_DIAGRAM_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 200" role="img" aria-label="Scale comparison: the wall's width versus what the eye can resolve from the Moon">
<g data-step="1" data-caption="The wall is a few metres wide">
<line x1="24" y1="150" x2="336" y2="150" stroke="var(--rule)" stroke-width="1.5" stroke-linecap="round"/>
<rect x="40" y="141" width="6" height="9" rx="1" fill="var(--ink)"/>
<text x="43" y="172" text-anchor="middle" font-family="var(--font-sans)" font-size="11" fill="var(--graphite)">wall · ~6 m</text>
</g>
<g data-step="2" data-caption="From the Moon, that is a hair seen from 5 km">
<path d="M43 136 C 120 70, 230 60, 312 54" fill="none" stroke="var(--faint)" stroke-width="1.5" stroke-linecap="round" stroke-dasharray="3 5"/>
<circle cx="318" cy="52" r="11" fill="none" stroke="var(--ink)" stroke-width="1.5"/>
<text x="318" y="30" text-anchor="middle" font-family="var(--font-sans)" font-size="11" fill="var(--graphite)">Moon · 384,000 km</text>
<text x="170" y="98" text-anchor="middle" font-family="var(--font-voice)" font-style="italic" font-size="12" fill="var(--ai-ink)">≈ a hair at 5 km</text>
</g>
<g data-step="3" data-caption="The eye needs something about 100 km wide">
<rect x="60" y="141" width="250" height="9" rx="2" fill="none" stroke="var(--anchor)" stroke-width="1.5"/>
<text x="185" y="132" text-anchor="middle" font-family="var(--font-sans)" font-size="11" fill="var(--anchor)">smallest visible width · ~110 km</text>
</g>
</svg>`;

export const WELCOME_DIAGRAM_CAPTION = 'Six metres against a hundred kilometres';
