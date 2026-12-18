// Environment for an app server whose command-line AI tools are Plush's fake CLI
// (tests/harness/fake-cli.mjs) where a test says so, and missing everywhere else, whatever is
// installed on the machine running the tests. No test ever reaches a real, signed-in tool.
import { join } from 'node:path';
import { CLI_ADAPTER_IDS, CLI_DEFAULT_COMMANDS, binEnvName } from '../../server/ai/provider/cli/engines';

export const FAKE_CLI = join(process.cwd(), 'tests', 'harness', 'fake-cli.mjs');

/** A folder that doesn't exist: tools "installed" there are never found. */
const NOWHERE = join(process.cwd(), 'tests', 'fixtures', 'no-cli-tools-here');

/**
 * *_BIN for every tool: the fake for the ids given, and for the rest the tool's usual command in
 * a folder that doesn't exist (so the settings row still names the command it looked for).
 */
export function cliToolsEnv(fakeIds: string[]): Record<string, string> {
  const env: Record<string, string> = {};
  for (const id of CLI_ADAPTER_IDS) {
    if (id === 'acp') continue;
    env[binEnvName(id)] = fakeIds.includes(id) ? FAKE_CLI : join(NOWHERE, CLI_DEFAULT_COMMANDS[id] || id);
  }
  return env;
}
