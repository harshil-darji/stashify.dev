// The owner's own command-line AI tools as an AiProvider, run through the harness adapters
// vendored from Plush (server/ai/harness). See provider.ts.
export { CliProvider, createCliProvider, sanitizeDetail, DEFAULT_CLI_TIMEOUT_MS, CLI_MAX_OUTPUT_BYTES, type CliProviderOptions, type CliProviderSetup } from './provider';
export {
  CLI_ADAPTER_IDS, CLI_DEFAULT_COMMANDS, binEnvName, binsFromEnv, acpEnvFrom, cliEnv, cliEntries, cliEntry, knownCliEngine, cliEngineIds, looksLikeAuthError, type CliSetup,
} from './engines';
export { scrubEnv, isStashifySecret } from './env';
export { RunLimiter, cliLimiter } from './limiter';
export { flattenMessages, CLI_JSON_LINE, CLI_IMAGE_PLACEHOLDER } from './prompt';
export { detectEngines, type DetectedEngine } from './detect';
export { cliWebSearch, decideWebSearchOnly, parseWebSearchAnswer, webSearchPrompt, WEB_SEARCH_TOOL_EVENT, CLI_SEARCH_MAX_OUTPUT_BYTES, type CliWebSearchOptions } from './search';
