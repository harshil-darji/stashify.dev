// Ported from Plush (packages/server/test/linear-emulator-mcp.ts), Apache-2.0.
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

export const LINEAR_TOKEN = "lin_test_admin";
export const LINEAR_LIST_ISSUES = "list_issues";
export const LINEAR_CREATE_ISSUE = "create_issue";
export const LINEAR_CREATE_COMMENT = "create_comment";

interface GraphqlResult<T> {
	data?: T;
	errors?: Array<{ message: string }>;
}

/**
 * A small connector-specific MCP facade over Vercel's Linear backing emulator.
 * It intentionally implements only the tools covered by the connector pack.
 */
export async function startLinearEmulatorMcp() {
	const emulator = await createEmulator({ service: "linear", port: 0 });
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
		if (auth !== `Bearer ${LINEAR_TOKEN}`) {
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
			if (message.params?.name === LINEAR_LIST_ISSUES) reads.push(args);
			else writes.push(args);
		}

		const server = new McpServer({ name: "linear-emulator", version: "1" });
		server.registerTool(
			LINEAR_LIST_ISSUES,
			{
				description: "List Linear issues",
				annotations: { readOnlyHint: true },
			},
			async () => {
				const data = await graphql<{
					issues: { nodes: Array<Record<string, unknown>> };
				}>(
					"query { issues(first: 20) { nodes { id identifier title priority } } }",
					undefined,
					auth,
				);
				return jsonContent(data.issues.nodes);
			},
		);
		server.registerTool(
			LINEAR_CREATE_ISSUE,
			{
				description: "Create a Linear issue",
				inputSchema: {
					title: z.string(),
					description: z.string().optional(),
				},
			},
			async (args: Record<string, unknown>) => {
				const teams = await graphql<{
					teams: { nodes: Array<{ id: string }> };
				}>("query { teams(first: 1) { nodes { id } } }", undefined, auth);
				const teamId = teams.teams.nodes[0]?.id;
				const data = await graphql<{
					issueCreate: { success: boolean; issue: Record<string, unknown> };
				}>(
					"mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier title } } }",
					{
						input: {
							teamId,
							title: args.title,
							description: args.description ?? null,
						},
					},
					auth,
				);
				return jsonContent(data.issueCreate);
			},
		);
		server.registerTool(
			LINEAR_CREATE_COMMENT,
			{
				description: "Create a Linear issue comment",
				inputSchema: { issueId: z.string(), body: z.string() },
			},
			async (args: Record<string, unknown>) => {
				const data = await graphql<{
					commentCreate: { success: boolean; comment: Record<string, unknown> };
				}>(
					"mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id body } } }",
					{ input: { issueId: args.issueId, body: args.body } },
					auth,
				);
				return jsonContent(data.commentCreate);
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

	async function graphql<T>(
		query: string,
		variables: unknown,
		auth: string,
	): Promise<T> {
		const response = await fetch(`${emulator.url}/graphql`, {
			method: "POST",
			headers: { "content-type": "application/json", authorization: auth },
			body: JSON.stringify({ query, variables }),
		});
		const result = (await response.json()) as GraphqlResult<T>;
		if (!response.ok || result.errors?.length || !result.data) {
			throw new Error(
				result.errors?.map((error) => error.message).join("; ") ??
					`Linear emulator HTTP ${response.status}`,
			);
		}
		return result.data;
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
