// Is each command-line tool installed, which version, is it signed in, which models does it
// list? Each adapter's detect() from Plush answers by asking the tool itself (its --version,
// its own status command or a short protocol probe): never a login, never a look at credential
// files. Runs with Stashify's secrets removed from the environment.
import type { Harness } from '../../harness';
import { cliEngineId, type CliEngine, type CliEngineModel } from '../../../../shared/aiEngine';
import { cliEntries, type CliSetup } from './engines';
import { sanitizeDetail } from './provider';

export interface DetectedEngine {
  id: CliEngine;
  label: string;
  /** Just the command's name: a full path from CLAUDE_BIN etc. may hold the home directory. */
  command: string;
  signIn: string;
  installed: boolean;
  version: string | null;
  signedIn: boolean | null;
  problem: string | null;
  models: CliEngineModel[];
}

const MAX_MODELS = 50;

function clean(s: string | null | undefined, max: number): string | null {
  if (!s) return null;
  // eslint-disable-next-line no-control-regex
  const t = s.replace(/[\x00-\x1f\x7f]/g, ' ').trim();
  return t ? t.slice(0, max) : null;
}

function describe(found: Harness | null, configured: boolean): Omit<DetectedEngine, 'id' | 'label' | 'command' | 'signIn'> {
  if (!found) return { installed: false, version: null, signedIn: null, problem: null, models: [] };
  return {
    installed: found.installed,
    version: clean(found.version, 80),
    signedIn: found.installed ? found.signedIn : null,
    // A missing tool needs no "is not installed" line; one with no command set (the custom ACP
    // agent) says how to set it up.
    problem: (found.installed || !configured) && found.problem ? sanitizeDetail(found.problem) : null,
    models: found.installed
      ? found.models.slice(0, MAX_MODELS).map((m) => ({ id: clean(m.id, 120) ?? '', label: clean(m.label, 120) ?? m.id })).filter((m) => m.id)
      : [],
  };
}

/** Every adapter, detected in parallel. */
export async function detectEngines(setup: CliSetup = {}): Promise<DetectedEngine[]> {
  return Promise.all(
    cliEntries(setup).map(async (entry) => {
      let found: Harness | null = null;
      try {
        found = await entry.adapter.detect();
      } catch {
        found = null;
      }
      return {
        id: cliEngineId(entry.id),
        label: entry.name,
        command: entry.bin.split(/[\\/]/).pop() || entry.bin,
        signIn: entry.signIn,
        ...describe(found, Boolean(entry.bin)),
      };
    }),
  );
}
