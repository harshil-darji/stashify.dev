// The "Details" behind a model failure (server/ai/errorDetail.ts): each kind of failure is
// classified with a hint, secrets and URL credentials never get through, file paths and stack
// excerpts are for the owner only, and the message is capped.
import { describe, expect, it } from 'vitest';
import {
  classify, describeModelError, engineLabel, redactSecrets, stripPaths, stripUrls, unreadableReplyDetail, chatErrorBody,
  CHAT_INTERNAL_FAILED, CHAT_MODEL_FAILED,
} from '../../server/ai/errorDetail';
import { ProviderError } from '../../server/ai/provider/types';
import { AI_ERROR_MESSAGE_MAX, formatErrorDetail, readErrorDetail, engineLine } from '../../shared/aiError';

const openai = { name: 'openai' as const, model: 'gpt-x' };
const claude = { name: 'cli:claude' as const, model: 'Claude Code', label: 'Claude Code' };
const owner = { provider: openai, owner: true };
const member = { provider: openai, owner: false };

describe('classification', () => {
  const cases: [string, ProviderError, string, typeof openai | typeof claude][] = [
    ['cli missing', new ProviderError('Claude Code is not installed on this server, or not on its PATH.', 503, { code: 'cli_missing' }), 'cli_missing', claude],
    ['cli missing, guessed', new ProviderError('spawn claude ENOENT', 503), 'cli_missing', claude],
    ['cli signed out', new ProviderError('Sign in to Claude Code in a terminal on the server first.', 401), 'cli_signed_out', claude],
    ['connection refused', new ProviderError('Could not reach the AI server (fetch failed: ECONNREFUSED).'), 'unreachable', openai],
    ['bad base URL', new ProviderError('Could not reach the AI server (fetch failed: ENOTFOUND).'), 'bad_url', openai],
    ['invalid URL', new ProviderError('Could not reach the AI server (Failed to parse URL from nope/chat/completions).'), 'bad_url', openai],
    ['401', new ProviderError('The AI service rejected the API key: Incorrect API key provided.', 401), 'auth', openai],
    ['403', new ProviderError('The AI service rejected the API key.', 403), 'auth', openai],
    ['404', new ProviderError("The AI service returned 404: The model 'gpt-x' does not exist.", 404), 'model_not_found', openai],
    ['429', new ProviderError('The AI service is rate limiting requests: slow down.', 429), 'rate_limit', openai],
    ['timeout', new ProviderError('The AI took too long to answer.', 504), 'timeout', openai],
    ['aborted', new ProviderError('The AI request was cancelled.', 499), 'aborted', openai],
    ['too large', new ProviderError('Claude Code wrote more output than this server accepts.', 502, { code: 'too_large' }), 'too_large', claude],
    ['5xx', new ProviderError('The AI service returned 503: overloaded', 503), 'server', openai],
    ['500', new ProviderError('The AI service returned 500.', 500), 'server', openai],
    ['not JSON', new ProviderError('The AI service sent a reply that was not JSON.', 502, { code: 'bad_reply' }), 'bad_reply', openai],
    ['tool use', new ProviderError('Claude Code tried to use a tool.', 502, { code: 'tool_use' }), 'tool_use', claude],
    ['unknown', new ProviderError('Claude Code stopped with an error. It said: boom'), 'unknown', claude],
  ];
  for (const [name, err, code, provider] of cases) {
    it(name, () => {
      const d = describeModelError(err, { provider, owner: true });
      expect(d.code).toBe(code);
      if (code === 'unknown') expect(d.hint).toBeUndefined();
      else expect(d.hint).toBeTruthy();
    });
  }

  it('a 401 from a command-line tool means it is not signed in', () => {
    expect(classify('denied', 401, true)).toBe('cli_signed_out');
    expect(classify('denied', 401, false)).toBe('auth');
  });

  it('quota and rate limits get different hints', () => {
    const q = describeModelError(new ProviderError('The AI service is rate limiting requests: You exceeded your current quota (insufficient_quota).', 429), owner);
    const r = describeModelError(new ProviderError('The AI service is rate limiting requests.', 429), owner);
    expect(q.hint).toMatch(/quota/);
    expect(r.hint).toMatch(/Wait a minute/);
  });

  it('carries engine, model and status', () => {
    const d = describeModelError(new ProviderError('The AI service returned 404: no such model', 404), owner);
    expect(d).toMatchObject({ engine: 'OpenAI-compatible', model: 'gpt-x', status: 404, code: 'model_not_found' });
    expect(engineLine(d)).toBe('OpenAI-compatible · gpt-x');
    const c = describeModelError(new ProviderError('Sign in to Claude Code in a terminal on the server first.', 401), { provider: claude, owner: true });
    expect(c.engine).toBe('Claude Code');
    expect(engineLine(c)).toBe('Claude Code');
  });

  it('labels engines a person knows', () => {
    expect(engineLabel({ name: 'openai', model: 'x' })).toBe('OpenAI-compatible');
    expect(engineLabel({ name: 'mock', model: 'mock' })).toBe('Mock AI');
    expect(engineLabel({ name: 'cli:codex', model: 'x' })).toBe('Codex CLI');
    expect(engineLabel({ name: 'cli:claude', model: 'x', label: 'Claude Code' })).toBe('Claude Code');
    expect(engineLabel(null)).toBe('AI');
  });

  it('drops the cancelled status code (499 is ours, not the provider’s)', () => {
    expect(describeModelError(new ProviderError('The AI request was cancelled.', 499), owner).status).toBeUndefined();
  });

  it('a reply that could not be read twice is bad_reply', () => {
    expect(unreadableReplyDetail(member)).toMatchObject({ code: 'bad_reply', engine: 'OpenAI-compatible', model: 'gpt-x' });
  });
});

describe('redaction', () => {
  it('removes keys, tokens, headers and cookies', () => {
    const raw = [
      'key sk-proj-abcdEFGH1234567890xyz',
      'ant sk-ant-api03-AAAABBBBCCCC',
      'Authorization: Bearer abc.def.ghi',
      'Bearer zzzzzzzzzzzzzz',
      'Cookie: sid=s3cret; other=1',
      'x-api-key: supersecretvalue',
      '{"api_key":"hunter2hunter2"}',
      'token=abcd1234efgh',
      'hex 0123456789abcdef0123456789abcdef01',
      'b64 QWxhZGRpbjpvcGVuIHNlc2FtZQ9xY2VhbGx5TG9uZ1N0cmluZw',
      'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig',
      'google AIzaSyD-abcdefghijklmnopqrstuvwx',
      'gh ghp_abcdefghijklmnopqrstu',
    ].join('\n');
    const out = redactSecrets(raw);
    for (const secret of ['sk-proj-abcd', 'sk-ant-api03', 'abc.def.ghi', 'zzzzzzzzzzzzzz', 's3cret', 'supersecretvalue', 'hunter2', 'abcd1234efgh',
      '0123456789abcdef0123456789abcdef01', 'QWxhZGRpbjpvcGVu', 'eyJhbGciOiJIUzI1NiJ9', 'AIzaSyD', 'ghp_abc']) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain('[redacted]');
  });

  it('cuts the key in use verbatim, whatever its shape', () => {
    expect(redactSecrets('it said key=plainkey99 was bad: plainkey99', ['plainkey99'])).not.toContain('plainkey99');
  });

  it('leaves ordinary words, model names and status codes alone', () => {
    const s = 'The AI service returned 404: model gpt-4o-mini-2024-07-18 not found';
    expect(redactSecrets(s)).toBe(s);
  });

  it('strips user info, query and fragment from URLs', () => {
    const out = stripUrls('POST https://user:pw@api.example.com/v1/chat/completions?key=abc&x=1#frag failed. See http://h:8080/x?y=2.');
    expect(out).toBe('POST https://api.example.com/v1/chat/completions failed. See http://h:8080/x.');
    expect(out).not.toMatch(/user|pw@|key=|frag/);
  });

  it('strips file paths but keeps URLs', () => {
    const out = stripPaths('open /home/someone/.config/claude/settings.json failed; C:\\Users\\x\\app.exe; see https://ex.com/a/b/c');
    expect(out).not.toContain('/home/someone');
    expect(out).not.toContain('C:\\Users');
    expect(out).toContain('https://ex.com/a/b/c');
  });
});

describe('who sees what', () => {
  const err = new ProviderError('Claude Code stopped with an error. It said: cannot read /srv/stashify/data/x.json', 502, {
    raw: 'Error: EISDIR /srv/stashify/data/x.json\n    at readFile (/srv/stashify/node_modules/x/index.js:10:5)\nAuthorization: Bearer sk-live-1234567890abcdef',
  });

  it('the owner gets paths and the raw output, without secrets', () => {
    const d = describeModelError(err, { provider: claude, owner: true });
    expect(d.message).toContain('/srv/stashify/data/x.json');
    expect(d.debug).toContain('readFile (/srv/stashify/node_modules');
    expect(d.debug).not.toContain('sk-live');
    expect(JSON.stringify(d)).not.toContain('sk-live-1234567890abcdef');
  });

  it('other people get the classified message and hint, no paths, no debug', () => {
    const d = describeModelError(err, { provider: claude, owner: false });
    expect(d.message).not.toContain('/srv/stashify');
    expect(d.debug).toBeUndefined();
    expect(JSON.stringify(d)).not.toMatch(/srv|node_modules|sk-live/);
  });

  it('a bug on our side: the owner sees its message and stack, others a plain line', () => {
    const bug = new TypeError("Cannot read properties of undefined (reading 'x')");
    const o = describeModelError(bug, { provider: openai, owner: true });
    expect(o.message).toContain('Cannot read properties');
    expect(o.debug).toContain('TypeError');
    const m = describeModelError(bug, { provider: openai, owner: false });
    expect(m.message).toBe('Something went wrong on the server while answering.');
    expect(m.debug).toBeUndefined();
    expect(m.code).toBe('unknown');
  });

  it('non-owner hints point to the owner for server settings', () => {
    const d = describeModelError(new ProviderError('The AI service rejected the API key.', 401), member);
    expect(d.hint).toMatch(/owner of this site/);
    expect(describeModelError(new ProviderError('The AI service rejected the API key.', 401), owner).hint).not.toMatch(/owner/);
  });

  it('caps the message', () => {
    const d = describeModelError(new ProviderError(`The AI service returned 500: ${'word '.repeat(400)}`, 500), owner);
    expect(d.message.length).toBeLessThanOrEqual(AI_ERROR_MESSAGE_MAX);
    expect(d.message.endsWith('…')).toBe(true);
  });

  it('the message is one line even when the provider sent several', () => {
    const d = describeModelError(new ProviderError('line one\nline two\x1b[31m red\x1b[0m', 500), owner);
    expect(d.message).toBe('line one line two red');
  });
});

describe('chat error body', () => {
  it('a provider failure keeps the friendly line and carries the detail', () => {
    const b = chatErrorBody(new ProviderError('The AI service is rate limiting requests.', 429), member);
    expect(b).toMatchObject({ error: 'model_error', message: CHAT_MODEL_FAILED, errorDetail: { code: 'rate_limit', status: 429, engine: 'OpenAI-compatible' } });
  });
  it('anything else is "something went wrong", still with a detail', () => {
    const b = chatErrorBody(new Error('boom'), member);
    expect(b.message).toBe(CHAT_INTERNAL_FAILED);
    expect(b.errorDetail?.code).toBe('unknown');
  });
});

describe('shared helpers', () => {
  it('formats a copyable block', () => {
    const text = formatErrorDetail({ engine: 'OpenAI-compatible', model: 'gpt-x', status: 401, code: 'auth', message: 'rejected', hint: 'Check the key.' });
    expect(text).toBe('Error: API key rejected (auth)\nEngine: OpenAI-compatible · gpt-x\nStatus: 401\nMessage: rejected\nFix: Check the key.');
  });
  it('reads a detail from untrusted JSON', () => {
    expect(readErrorDetail(null)).toBeNull();
    expect(readErrorDetail({ engine: 1, message: 'x' })).toBeNull();
    expect(readErrorDetail({ engine: 'E', message: 'm', code: 'nope', status: '5', extra: 1 })).toEqual({ engine: 'E', message: 'm', code: 'unknown' });
    expect(readErrorDetail({ engine: 'E', message: 'm', code: 'timeout', status: 504, hint: 'h' })).toEqual({ engine: 'E', message: 'm', code: 'timeout', status: 504, hint: 'h' });
  });
});
