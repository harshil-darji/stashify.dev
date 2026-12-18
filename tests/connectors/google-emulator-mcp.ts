// Ported from Plush (packages/server/test/google-emulator-mcp.ts), Apache-2.0.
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

export const GOOGLE_TOKEN = "google_test_token";
export const GMAIL_SEARCH_THREADS = "search_threads";
export const GMAIL_CREATE_DRAFT = "create_draft";
export const CALENDAR_LIST_EVENTS = "list_events";
export const CALENDAR_CREATE_EVENT = "create_event";
export const DRIVE_SEARCH_FILES = "search_files";
export const DRIVE_CREATE_FILE = "create_file";

type Service = "gmail" | "calendar" | "drive";

interface GoogleApiError {
	error?: { message?: string };
}

/**
 * Small connector-specific MCP facades over the Google backing emulator.
 * They intentionally implement only the tools exercised by the connector tests.
 */
export async function startGoogleEmulatorMcp() {
	const emulator = await createEmulator({ service: "google", port: 0 });
	const reads: Record<Service, unknown[]> = {
		gmail: [],
		calendar: [],
		drive: [],
	};
	const writes: Record<Service, unknown[]> = {
		gmail: [],
		calendar: [],
		drive: [],
	};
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
	const base = `http://127.0.0.1:${port}`;

	async function handle(
		req: IncomingMessage,
		res: ServerResponse,
	): Promise<void> {
		const path = new URL(req.url ?? "/", base).pathname;
		const service =
			path === "/gmail/mcp"
				? "gmail"
				: path === "/calendar/mcp"
					? "calendar"
					: path === "/drive/mcp"
						? "drive"
						: undefined;
		if (!service || req.method !== "POST") {
			res.writeHead(404).end();
			return;
		}
		const auth = req.headers.authorization;
		if (auth !== `Bearer ${GOOGLE_TOKEN}`) {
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
			if (isReadTool(service, message.params?.name)) reads[service].push(args);
			else writes[service].push(args);
		}

		const server = new McpServer({
			name: `google-${service}-emulator`,
			version: "1",
		});
		if (service === "gmail") registerGmailTools(server);
		if (service === "calendar") registerCalendarTools(server);
		if (service === "drive") registerDriveTools(server);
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

	function registerGmailTools(server: McpServer): void {
		server.registerTool(
			GMAIL_SEARCH_THREADS,
			{
				description: "Search Gmail threads",
				annotations: { readOnlyHint: true },
				inputSchema: { query: z.string().optional() },
			},
			async (args: Record<string, unknown>) => {
				const query =
					typeof args.query === "string" && args.query
						? `?q=${encodeURIComponent(args.query)}`
						: "";
				const data = await api<{ threads?: unknown[] }>(
					`/gmail/v1/users/me/threads${query}`,
				);
				return jsonContent(data.threads ?? []);
			},
		);
		server.registerTool(
			GMAIL_CREATE_DRAFT,
			{
				description: "Create a Gmail draft",
				inputSchema: {
					to: z.string(),
					subject: z.string(),
					body: z.string(),
				},
			},
			async (args: Record<string, unknown>) => {
				const data = await api("/gmail/v1/users/me/drafts", {
					method: "POST",
					body: {
						message: {
							to: args.to,
							subject: args.subject,
							body_text: args.body,
						},
					},
				});
				return jsonContent(data);
			},
		);
	}

	function registerCalendarTools(server: McpServer): void {
		server.registerTool(
			CALENDAR_LIST_EVENTS,
			{
				description: "List Google Calendar events",
				annotations: { readOnlyHint: true },
				inputSchema: { calendarId: z.string().optional() },
			},
			async (args: Record<string, unknown>) => {
				const calendarId =
					typeof args.calendarId === "string" ? args.calendarId : "primary";
				const data = await api<{ items?: unknown[] }>(
					`/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`,
				);
				return jsonContent(data.items ?? []);
			},
		);
		server.registerTool(
			CALENDAR_CREATE_EVENT,
			{
				description: "Create a Google Calendar event",
				inputSchema: {
					calendarId: z.string(),
					summary: z.string(),
					start: z.string(),
					end: z.string(),
				},
			},
			async (args: Record<string, unknown>) => {
				const calendarId = String(args.calendarId);
				const data = await api(
					`/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`,
					{
						method: "POST",
						body: {
							summary: args.summary,
							start: { dateTime: args.start },
							end: { dateTime: args.end },
						},
					},
				);
				return jsonContent(data);
			},
		);
	}

	function registerDriveTools(server: McpServer): void {
		server.registerTool(
			DRIVE_SEARCH_FILES,
			{
				description: "Search Google Drive files",
				annotations: { readOnlyHint: true },
				inputSchema: { query: z.string().optional() },
			},
			async (args: Record<string, unknown>) => {
				const data = await api<{ files?: Array<{ name?: string }> }>(
					"/drive/v3/files?pageSize=100",
				);
				const query =
					typeof args.query === "string" ? args.query.toLowerCase() : "";
				const files = (data.files ?? []).filter((file) =>
					(file.name ?? "").toLowerCase().includes(query),
				);
				return jsonContent(files);
			},
		);
		server.registerTool(
			DRIVE_CREATE_FILE,
			{
				description: "Create a Google Drive file",
				inputSchema: {
					name: z.string(),
					mimeType: z.string().optional(),
				},
			},
			async (args: Record<string, unknown>) => {
				const data = await api("/drive/v3/files", {
					method: "POST",
					body: {
						name: args.name,
						mimeType: args.mimeType ?? "application/octet-stream",
					},
				});
				return jsonContent(data);
			},
		);
	}

	async function api<T>(
		path: string,
		options: { method?: string; body?: unknown } = {},
	): Promise<T> {
		const response = await fetch(`${emulator.url}${path}`, {
			method: options.method ?? "GET",
			headers: {
				authorization: `Bearer ${GOOGLE_TOKEN}`,
				"content-type": "application/json",
			},
			body:
				options.body === undefined ? undefined : JSON.stringify(options.body),
		});
		const result = (await response.json()) as T & GoogleApiError;
		if (!response.ok) {
			throw new Error(
				result.error?.message ?? `Google emulator HTTP ${response.status}`,
			);
		}
		return result;
	}

	return {
		gmailUrl: `${base}/gmail/mcp`,
		calendarUrl: `${base}/calendar/mcp`,
		driveUrl: `${base}/drive/mcp`,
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

function isReadTool(service: Service, name: string | undefined): boolean {
	return (
		(service === "gmail" && name === GMAIL_SEARCH_THREADS) ||
		(service === "calendar" && name === CALENDAR_LIST_EVENTS) ||
		(service === "drive" && name === DRIVE_SEARCH_FILES)
	);
}

function jsonContent(value: unknown) {
	return { content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}

async function readBody(req: IncomingMessage): Promise<string> {
	let body = "";
	for await (const chunk of req) body += chunk;
	return body;
}
