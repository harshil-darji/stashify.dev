#!/usr/bin/env node
// A stand-in for the Claude Code, Codex and Grok command-line tools, for tests only.
// It works out which tool it is playing from its arguments:
//   --version                 -> prints a version line
//   exec ... -o <file> -      -> Codex: prompt on stdin, final message written to <file>
//   --no-auto-update -p <p>   -> Grok: prompt as an argument, one JSON object on stdout
//   anything else             -> Claude Code: prompt on stdin, one JSON object on stdout
// Behaviour comes from environment variables (Stashify passes its environment minus secrets):
//   FAKE_CLI_BEHAVIOR  ok | auth | fail | sleep | flood | plain | child | jsonerror   (default ok)
//   FAKE_CLI_REPLY     the answer text (default "Fake answer."; a prompt asking to reply with OK always gets OK)
//   FAKE_CLI_VERSION   what --version prints
//   FAKE_CLI_SLEEP_MS  how long "sleep" and "child" wait (default 30000)
//   FAKE_CLI_LOG       append one JSON line per run: argv, cwd, stdin, secrets seen, times, pids
import { appendFileSync, readdirSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';

const argv = process.argv.slice(2);
const env = process.env;
const behavior = env.FAKE_CLI_BEHAVIOR || 'ok';
const sleepMs = Number(env.FAKE_CLI_SLEEP_MS || 30000);
const SECRETS = ['SEALING_KEY', 'SESSION_SECRET', 'OWNER_SETUP_TOKEN', 'OPENAI_API_KEY', 'BRAVE_API_KEY', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_CLIENT_ID', 'SMTP_PASS', 'SMTP_USER'];

if (argv[0] === '--version') {
  process.stdout.write(`${env.FAKE_CLI_VERSION || 'fake-cli 1.2.3 (test double)'}\n`);
  process.exit(0);
}

const tool = argv[0] === 'exec' ? 'codex' : argv.includes('--no-auto-update') ? 'grok' : 'claude';

function readStdin() {
  return new Promise((resolve) => {
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => { buf += c; });
    process.stdin.on('end', () => resolve(buf));
  });
}

function argAfter(flag) {
  const i = argv.indexOf(flag);
  return i === -1 ? null : argv[i + 1];
}

const started = Date.now();
const stdin = tool === 'grok' ? '' : await readStdin();
const prompt = tool === 'grok' ? argAfter('-p') ?? '' : stdin;

function log(extra = {}) {
  if (!env.FAKE_CLI_LOG) return;
  appendFileSync(env.FAKE_CLI_LOG, JSON.stringify({
    tool, argv, cwd: process.cwd(), cwdEntries: readdirSync(process.cwd()), stdin,
    secrets: SECRETS.filter((k) => env[k] !== undefined), pid: process.pid, started, ended: Date.now(), ...extra,
  }) + '\n');
}

// The settings Test always gets OK, so one server can test and then answer real tasks.
const reply = /Reply with OK/.test(prompt) ? 'OK' : env.FAKE_CLI_REPLY ?? 'Fake answer.';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

switch (behavior) {
  case 'auth': {
    log();
    if (tool === 'claude') {
      process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' }) + '\n');
    } else {
      process.stderr.write('Error: not logged in. Please run login first.\n');
    }
    process.exit(1);
    break;
  }
  case 'fail': {
    log();
    process.stdout.write('lots of private stdout that must never be shown\n');
    process.stderr.write(`warning: something\nerror: model "nope" not found in ${env.HOME || '/home/someone'}/.config/tool/settings.json\n`);
    process.exit(3);
    break;
  }
  case 'jsonerror': {
    log();
    process.stdout.write(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Overloaded, try later' }) + '\n');
    process.exit(0);
    break;
  }
  case 'sleep': {
    log();
    await sleep(sleepMs);
    break;
  }
  case 'child': {
    const child = spawn(process.execPath, ['-e', `setTimeout(() => {}, ${sleepMs})`], { stdio: 'ignore' });
    log({ childPid: child.pid });
    await sleep(sleepMs);
    break;
  }
  case 'flood': {
    log();
    const chunk = 'x'.repeat(64 * 1024);
    for (let i = 0; i < 400; i++) {
      if (!process.stdout.write(chunk)) await new Promise((r) => process.stdout.once('drain', r));
    }
    process.exit(0);
    break;
  }
  default:
    break;
}

if (env.FAKE_CLI_DELAY_MS) await sleep(Number(env.FAKE_CLI_DELAY_MS));
log({ ended: Date.now() });

if (tool === 'codex') {
  const out = argAfter('-o');
  if (out) writeFileSync(out, reply + '\n');
  process.stdout.write('codex progress line\n' + reply + '\n');
} else if (tool === 'grok') {
  if (behavior === 'plain') process.stdout.write(reply + '\n');
  else process.stdout.write('{"type":"progress"}\n' + JSON.stringify({ sessionId: 'abc', text: reply, usage: { input_tokens: 11, output_tokens: 2 } }) + '\n');
} else {
  process.stdout.write(JSON.stringify({
    type: 'result', subtype: 'success', is_error: false, result: reply,
    usage: { input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 3 },
    modelUsage: { 'fake-model-1': {} },
  }) + '\n');
}
process.exit(0);
