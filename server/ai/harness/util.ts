// Vendored from Plush (packages/harness/src/util.ts), Apache-2.0.
import type { Effort, TurnInput } from "./types";

export const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];

export function asEffort(value: unknown): Effort | null {
	return EFFORTS.includes(value as Effort) ? (value as Effort) : null;
}

/** Known efforts in `values`, deduplicated and ordered low to max whatever order the CLI lists them in. */
export function effortsOf(values: unknown): Effort[] {
	const found = Array.isArray(values) ? values.map(asEffort) : [];
	return EFFORTS.filter((effort) => found.includes(effort));
}

export function rec(value: unknown): Record<string, unknown> | null {
	if (value && typeof value === "object" && !Array.isArray(value)) {
		return value as Record<string, unknown>;
	}
	return null;
}

export function str(value: unknown): string | null {
	return typeof value === "string" && value.length > 0 ? value : null;
}

export function parseJson(line: string): Record<string, unknown> | null {
	try {
		return rec(JSON.parse(line));
	} catch {
		return null;
	}
}

export function lastLine(text: string): string | null {
	const lines = text
		.trim()
		.split(/\r?\n/)
		.filter((line) => line.length > 0);
	return lines.at(-1) ?? null;
}

export function firstLine(text: string): string | null {
	const line = text
		.trim()
		.split(/\r?\n/)
		.find((entry) => entry.length > 0);
	return line ?? null;
}

/** "grok 1.0.89 (28be5bb) [stable]" becomes "1.0.89". */
export function versionOf(text: string): string | null {
	return text.match(/\d+\.\d+\.\d+/)?.[0] ?? firstLine(text);
}

/**
 * Claude's AskUserQuestion and Grok's x.ai/ask_user_question share one input shape:
 * questions: [{ question, options: [{ label, description }], multiSelect }].
 * Asks each question in turn and returns { [question]: answer }, or null when any
 * question got no answer.
 */
export async function askQuestions(
	questions: unknown,
	input: TurnInput,
): Promise<Record<string, string> | null> {
	if (!Array.isArray(questions) || !input.ask) return null;
	const answers: Record<string, string> = {};
	for (const item of questions) {
		const question = str(rec(item)?.question);
		if (!question) continue;
		const raw = rec(item)?.options;
		const options = (Array.isArray(raw) ? raw : [])
			.map((option) => str(rec(option)?.label) ?? str(option))
			.filter((label): label is string => label !== null);
		const answer = await input.ask({ question, options });
		if (answer === null) return null;
		answers[question] = answer;
	}
	return Object.keys(answers).length > 0 ? answers : null;
}
