// Ported from Plush (packages/server/test/github-emulator-mcp.ts), Apache-2.0.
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

export const GITHUB_TOKEN = "ghp_test_token";
export const GITHUB_LIST_ISSUES = "list_issues";
export const GITHUB_GET_FILE_CONTENTS = "get_file_contents";
export const GITHUB_CREATE_OR_UPDATE_FILE = "create_or_update_file";
export const GITHUB_ADD_ISSUE_COMMENT = "add_issue_comment";

/**
 * A small connector-specific MCP facade over Vercel's GitHub backing emulator.
 * It intentionally implements only the tools exercised by the connector test.
 */
export async function startGitHubEmulatorMcp() {
	const emulator = await createEmulator({
		service: "github",
		port: 0,
		seed: {
			tokens: {
				[GITHUB_TOKEN]: { login: "octocat", scopes: ["repo", "user"] },
			},
			github: {
				users: [{ login: "octocat", name: "The Octocat" }],
				repos: [
					{
						owner: "octocat",
						name: "hello-world",
						language: "TypeScript",
						auto_init: true,
					},
				],
			},
		},
	});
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
		if (auth !== `Bearer ${GITHUB_TOKEN}`) {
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
			if (
				message.params?.name === GITHUB_LIST_ISSUES ||
				message.params?.name === GITHUB_GET_FILE_CONTENTS
			) {
				reads.push(args);
			} else {
				writes.push(args);
			}
		}

		const server = new McpServer({ name: "github-emulator", version: "1" });
		server.registerTool(
			GITHUB_LIST_ISSUES,
			{
				description: "List GitHub issues",
				annotations: { readOnlyHint: true },
				inputSchema: {
					owner: z.string(),
					repo: z.string(),
					state: z.string().optional(),
				},
			},
			async (args: Record<string, unknown>) => {
				const state = typeof args.state === "string" ? args.state : "open";
				const data = await api<unknown[]>(
					`/repos/${part(args.owner)}/${part(args.repo)}/issues?state=${encodeURIComponent(state)}`,
					{ auth },
				);
				return jsonContent(data);
			},
		);
		server.registerTool(
			GITHUB_GET_FILE_CONTENTS,
			{
				description: "Get GitHub file or directory contents",
				annotations: { readOnlyHint: true },
				inputSchema: {
					owner: z.string(),
					repo: z.string(),
					path: z.string(),
					ref: z.string().optional(),
				},
			},
			async (args: Record<string, unknown>) => {
				const ref =
					typeof args.ref === "string"
						? `?ref=${encodeURIComponent(args.ref)}`
						: "";
				const data = await api<unknown>(
					`/repos/${part(args.owner)}/${part(args.repo)}/contents/${contentPath(args.path)}${ref}`,
					{ auth },
				);
				return jsonContent(data);
			},
		);
		server.registerTool(
			GITHUB_CREATE_OR_UPDATE_FILE,
			{
				description: "Create or update a GitHub file",
				inputSchema: {
					owner: z.string(),
					repo: z.string(),
					path: z.string(),
					content: z.string(),
					message: z.string(),
					branch: z.string(),
					sha: z.string().optional(),
				},
			},
			async (args: Record<string, unknown>) => {
				const data = await api<unknown>(
					`/repos/${part(args.owner)}/${part(args.repo)}/contents/${contentPath(args.path)}`,
					{
						auth,
						method: "PUT",
						body: {
							message: args.message,
							content: Buffer.from(String(args.content), "utf8").toString(
								"base64",
							),
							branch: args.branch,
							...(typeof args.sha === "string" ? { sha: args.sha } : {}),
						},
					},
				);
				return jsonContent(data);
			},
		);
		server.registerTool(
			GITHUB_ADD_ISSUE_COMMENT,
			{
				description: "Add a GitHub issue comment",
				inputSchema: {
					owner: z.string(),
					repo: z.string(),
					issue_number: z.number(),
					body: z.string(),
				},
			},
			async (args: Record<string, unknown>) => {
				const data = await api<unknown>(
					`/repos/${part(args.owner)}/${part(args.repo)}/issues/${Number(args.issue_number)}/comments`,
					{ auth, method: "POST", body: { body: args.body } },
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

	async function api<T>(
		path: string,
		options: {
			auth: string;
			method?: string;
			body?: Record<string, unknown>;
		},
	): Promise<T> {
		const response = await fetch(`${emulator.url}${path}`, {
			method: options.method ?? "GET",
			headers: {
				authorization: options.auth,
				...(options.body ? { "content-type": "application/json" } : {}),
			},
			...(options.body ? { body: JSON.stringify(options.body) } : {}),
		});
		const result = (await response.json()) as T & { message?: string };
		if (!response.ok) {
			throw new Error(
				`GitHub emulator HTTP ${response.status}: ${result.message ?? "request failed"}`,
			);
		}
		return result;
	}

	async function close() {
		http.close();
		await once(http, "close");
		await emulator.close();
	}

	return {
		url,
		reads,
		writes,
		emulator,
		close,
		[Symbol.asyncDispose]: close,
	};
}

function jsonContent(value: unknown) {
	return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

function part(value: unknown): string {
	return encodeURIComponent(String(value));
}

function contentPath(value: unknown): string {
	return String(value)
		.split("/")
		.map((part) => encodeURIComponent(part))
		.join("/");
}

async function readBody(req: IncomingMessage): Promise<string> {
	let body = "";
	for await (const chunk of req) body += chunk;
	return body;
}
