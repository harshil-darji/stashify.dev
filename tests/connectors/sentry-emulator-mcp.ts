// Ported from Plush (packages/server/test/sentry-emulator-mcp.ts), Apache-2.0.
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
import { createEmulator, defineEmulator } from "./emulate";
import { z } from "zod";

export const SENTRY_TOKEN = "sentry_test_token";
export const SENTRY_SEARCH_ISSUES = "search_issues";
export const SENTRY_UPDATE_ISSUE = "update_issue";

interface SentryIssue {
	id: string;
	shortId: string;
	title: string;
	status: string;
	priority: string;
	assignedTo: string | null;
	organizationSlug: string;
	projectSlug: string;
}

interface SentryState {
	organizations: Array<{ slug: string; name: string }>;
	issues: SentryIssue[];
}

const sentryApi = defineEmulator({
	name: "sentry",
	state: (): SentryState => ({
		organizations: [{ slug: "acme", name: "Acme" }],
		issues: [
			{
				id: "123",
				shortId: "ACME-WEB-1",
				title: "TypeError: cannot read properties of undefined",
				status: "unresolved",
				priority: "high",
				assignedTo: null,
				organizationSlug: "acme",
				projectSlug: "web",
			},
		],
	}),
	setup({ app, state }) {
		app.get("/api/0/organizations/", (c) => {
			if (!authorized(c.req.header("authorization"))) {
				return c.json({ detail: "Invalid token" }, 401);
			}
			return c.json(
				state.organizations.map((organization) => ({
					...organization,
					links: {
						organizationUrl: `https://${organization.slug}.sentry.example/`,
						regionUrl: "https://us.sentry.example/",
					},
				})),
			);
		});
		app.get("/api/0/organizations/:organizationSlug/issues/", (c) => {
			if (!authorized(c.req.header("authorization"))) {
				return c.json({ detail: "Invalid token" }, 401);
			}
			const organizationSlug = c.req.param("organizationSlug");
			const query = c.req.query("query") ?? "";
			return c.json(
				state.issues.filter((issue) => {
					if (issue.organizationSlug !== organizationSlug) return false;
					if (query.includes("is:unresolved"))
						return issue.status === "unresolved";
					if (query.includes("is:resolved")) return issue.status === "resolved";
					return true;
				}),
			);
		});
		app.get("/api/0/organizations/:organizationSlug/issues/:issueId/", (c) => {
			if (!authorized(c.req.header("authorization"))) {
				return c.json({ detail: "Invalid token" }, 401);
			}
			const issue = findIssue(
				state,
				c.req.param("organizationSlug"),
				c.req.param("issueId"),
			);
			return issue ? c.json(issue) : c.json({ detail: "Not found" }, 404);
		});
		app.put(
			"/api/0/organizations/:organizationSlug/issues/:issueId/",
			async (c) => {
				if (!authorized(c.req.header("authorization"))) {
					return c.json({ detail: "Invalid token" }, 401);
				}
				const issue = findIssue(
					state,
					c.req.param("organizationSlug"),
					c.req.param("issueId"),
				);
				if (!issue) return c.json({ detail: "Not found" }, 404);
				const body = (await c.req.json().catch(() => ({}))) as Record<
					string,
					unknown
				>;
				if (typeof body.status === "string") issue.status = body.status;
				if (typeof body.priority === "string") issue.priority = body.priority;
				if (typeof body.assignedTo === "string" || body.assignedTo === null) {
					issue.assignedTo = body.assignedTo;
				}
				return c.json(issue);
			},
		);
	},
});

/**
 * A small connector-specific MCP facade over a stateful local Sentry API
 * emulator. It implements only the tools covered by this contract test.
 */
export async function startSentryEmulatorMcp() {
	const emulator = await createEmulator({ service: sentryApi, port: 0 });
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
		if (auth !== `Bearer ${SENTRY_TOKEN}`) {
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
			if (message.params?.name === SENTRY_SEARCH_ISSUES) reads.push(args);
			else writes.push(args);
		}

		const server = new McpServer({ name: "sentry-emulator", version: "1" });
		server.registerTool(
			SENTRY_SEARCH_ISSUES,
			{
				description: "Search Sentry issues",
				annotations: { readOnlyHint: true },
				inputSchema: {
					organizationSlug: z.string(),
					query: z.string().optional(),
				},
			},
			async (args: Record<string, unknown>) => {
				const organizationSlug = requiredString(
					args.organizationSlug,
					"organizationSlug",
				);
				const query =
					typeof args.query === "string"
						? `?query=${encodeURIComponent(args.query)}`
						: "";
				const issues = await api<SentryIssue[]>(
					`/api/0/organizations/${encodeURIComponent(organizationSlug)}/issues/${query}`,
					{},
					auth,
				);
				return jsonContent({ issues, query: args.query ?? null });
			},
		);
		server.registerTool(
			SENTRY_UPDATE_ISSUE,
			{
				description:
					"Resolve, ignore, reopen, assign, or reprioritize an issue",
				inputSchema: {
					organizationSlug: z.string(),
					issueId: z.string(),
					status: z.string().optional(),
					priority: z.string().optional(),
					assignedTo: z.string().nullable().optional(),
				},
			},
			async (args: Record<string, unknown>) => {
				const organizationSlug = requiredString(
					args.organizationSlug,
					"organizationSlug",
				);
				const issueId = requiredString(args.issueId, "issueId");
				const path = `/api/0/organizations/${encodeURIComponent(
					organizationSlug,
				)}/issues/${encodeURIComponent(issueId)}/`;
				const before = await api<SentryIssue>(path, {}, auth);
				const update: Record<string, unknown> = {};
				for (const field of ["status", "priority", "assignedTo"] as const) {
					if (field in args) update[field] = args[field];
				}
				const issue = await api<SentryIssue>(
					path,
					{ method: "PUT", body: JSON.stringify(update) },
					auth,
				);
				return jsonContent({
					organizationSlug,
					issueId,
					updated:
						before.status !== issue.status ||
						before.priority !== issue.priority ||
						before.assignedTo !== issue.assignedTo,
					issue,
				});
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
		init: RequestInit,
		auth: string,
	): Promise<T> {
		const response = await fetch(`${emulator.url}${path}`, {
			...init,
			headers: {
				"content-type": "application/json",
				authorization: auth,
				...(init.headers as Record<string, string> | undefined),
			},
		});
		if (!response.ok) {
			throw new Error(`Sentry emulator HTTP ${response.status}`);
		}
		return (await response.json()) as T;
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

function authorized(header: string | undefined) {
	return header === `Bearer ${SENTRY_TOKEN}`;
}

function findIssue(
	state: SentryState,
	organizationSlug: string,
	issueId: string,
) {
	return state.issues.find(
		(issue) =>
			issue.organizationSlug === organizationSlug &&
			(issue.id === issueId || issue.shortId === issueId),
	);
}

function requiredString(value: unknown, name: string) {
	if (typeof value !== "string" || !value) {
		throw new Error(`${name} must be a non-empty string`);
	}
	return value;
}

function jsonContent(value: unknown) {
	return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

async function readBody(req: IncomingMessage): Promise<string> {
	let body = "";
	for await (const chunk of req) body += chunk;
	return body;
}
