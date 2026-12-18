// A small in-process stand-in for the `emulate` package (Vercel's API emulators) that
// Plush's connector emulators are built on. `emulate` is not installed in this repo, so
// this file gives the same two calls the emulators use, createEmulator and defineEmulator,
// with a tiny router in place of Hono and only the service endpoints the contract tests
// reach (see ./github.ts, ./google.ts, ./linear.ts and ./slack.ts).
//
// If `emulate` is added as a dev dependency later, the *-emulator-mcp.ts files can import
// it again instead of "./emulate" (they were written against it in Plush).
import {
	type Emulator,
	type EmulatorDefinition,
	startEmulator,
} from "./core";
import { githubEmulator, type GitHubSeed } from "./github";
import { googleEmulator } from "./google";
import { linearEmulator } from "./linear";
import { slackEmulator } from "./slack";

export {
	bearer,
	defineEmulator,
	type Emulator,
	type EmulatorApp,
	type EmulatorContext,
	type EmulatorDefinition,
} from "./core";

export interface EmulatorSeed {
	tokens?: Record<string, { login: string; scopes?: string[] }>;
	github?: GitHubSeed;
}

const BUILT_IN = {
	github: githubEmulator,
	google: googleEmulator,
	linear: linearEmulator,
	slack: slackEmulator,
} as const;

type BuiltIn = keyof typeof BUILT_IN;
type StateOf<D> = D extends EmulatorDefinition<infer S, infer _Seed> ? S : never;

export async function createEmulator<N extends BuiltIn>(opts: {
	service: N;
	port?: number;
	seed?: EmulatorSeed;
}): Promise<Emulator<StateOf<(typeof BUILT_IN)[N]>>>;
export async function createEmulator<S>(opts: {
	service: EmulatorDefinition<S>;
	port?: number;
	seed?: unknown;
}): Promise<Emulator<S>>;
export async function createEmulator(opts: {
	service: BuiltIn | EmulatorDefinition<unknown>;
	port?: number;
	seed?: unknown;
}): Promise<Emulator<unknown>> {
	const definition = (
		typeof opts.service === "string" ? BUILT_IN[opts.service] : opts.service
	) as EmulatorDefinition<unknown, unknown>;
	return startEmulator(definition, opts);
}
