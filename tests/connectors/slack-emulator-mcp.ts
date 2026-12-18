// Ported from Plush (packages/server/test/slack-emulator-mcp.ts), Apache-2.0.
// Changes for Stashify: the backing service comes from ./emulate, a small stand-in for the
// `emulate` package, which is not installed here; read tools carry readOnlyHint, as the
// vendors' own MCP servers mark them, because Stashify sorts tools into reads and writes
// by their annotations.
import { once } from "node:events";
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createEmulator } from "./emulate";
import { z } from "zod";

export const SLACK_TOKEN = "xoxp-test-admin";
export const SLACK_READ_CHANNEL = "slack_read_channel";
export const SLACK_SEND_MESSAGE = "slack_send_message";
export const SLACK_GENERAL_CHANNEL = "C000000001";

interface SlackResult {
	ok: boolean;
	error?: string;
}

/**
 * A small connector-specific MCP facade over Vercel's Slack backing emulator.
 * It intentionally implements only the tools covered by this contract test.
 */
export async function startSlackEmulatorMcp() {
	const emulator = await createEmulator({ service: "slack", port: 0 });
	const reads: unknown[] = [];
	const writes: unknown[] = [];
	const http = createServer((req, res) => {
		void handle(req, res).catch((error: unknown) => {
			if (!res.headersSent) res.writeHead(500);
			res.end();
			console.error(error);
		});
	});
	http.listen(0, "127.0.0.1");
	await once(http, "listening");
	const { port } = http.address() as AddressInfo;
	const url = `http://127.0.0.1:${port}/mcp`;

	async function handle(
		req: IncomingMessage,
		res: ServerResponse,
	): Promise<void> {
		if (
			new URL(req.url ?? "/", url).pathname !== "/mcp" ||
			req.method !== "POST"
		) {
			res.writeHead(404).end();
			return;
		}
		const auth = req.headers.authorization;
		if (auth !== `Bearer ${SLACK_TOKEN}`) {
			res.writeHead(401, { "content-type": "application/json" });
			res.end(JSON.stringify({ error: "invalid_token" }));
			return;
		}
		const body = await readBody(req);
		const message = JSON.parse(body) as {
			method?: string;
			params?: { name?: string; arguments?: Record<string, unknown> };
		};
		if (message.method === "tools/call") {
			const args = message.params?.arguments ?? {};
			if (message.params?.name === SLACK_READ_CHANNEL) reads.push(args);
			else writes.push(args);
		}

		const server = new McpServer({ name: "slack-emulator", version: "1" });
		server.registerTool(
			SLACK_READ_CHANNEL,
			{
				description: "Read Slack channel messages",
				annotations: { readOnlyHint: true },
				inputSchema: {
					channel_id: z.string(),
					limit: z.number().optional(),
				},
			},
			async (args: Record<string, unknown>) => {
				const data = await slackApi<{
					messages: Array<Record<string, unknown>>;
				}>(
					"conversations.history",
					{
						channel: args.channel_id,
						limit: args.limit ?? 100,
					},
					auth,
				);
				return jsonContent(data.messages);
			},
		);
		server.registerTool(
			SLACK_SEND_MESSAGE,
			{
				description: "Send a Slack message",
				inputSchema: {
					channel_id: z.string(),
					message: z.string(),
					thread_ts: z.string().optional(),
				},
			},
			async (args: Record<string, unknown>) => {
				const data = await slackApi<{
					channel: string;
					ts: string;
					message: Record<string, unknown>;
				}>(
					"chat.postMessage",
					{
						channel: args.channel_id,
						text: args.message,
						thread_ts: args.thread_ts,
					},
					auth,
				);
				return jsonContent(data);
			},
		);
		const transport = new StreamableHTTPServerTransport({
			enableJsonResponse: true,
		});
		res.on("close", () => {
			void transport.close();
			void server.close();
		});
		await server.connect(transport);
		await transport.handleRequest(
			req,
			res,
			JSON.parse(body) as Record<string, unknown>,
		);
	}

	async function slackApi<T>(
		method: string,
		body: Record<string, unknown>,
		auth: string,
	): Promise<T> {
		const response = await fetch(`${emulator.url}/api/${method}`, {
			method: "POST",
			headers: { "content-type": "application/json", authorization: auth },
			body: JSON.stringify(body),
		});
		const result = (await response.json()) as SlackResult & T;
		if (!response.ok || !result.ok) {
			throw new Error(result.error ?? `Slack emulator HTTP ${response.status}`);
		}
		return result;
	}

	return {
		url,
		reads,
		writes,
		emulator,
		async close() {
			http.close();
			await once(http, "close");
			await emulator.close();
		},
		[Symbol.asyncDispose]: async () => {
			http.close();
			await once(http, "close");
			await emulator.close();
		},
	};
}

function jsonContent(value: unknown) {
	return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

async function readBody(req: IncomingMessage): Promise<string> {
	let body = "";
	for await (const chunk of req) body += chunk;
	return body;
}
