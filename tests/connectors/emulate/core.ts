// The router and server behind the emulator stand-in (see ./index.ts).
import { once } from "node:events";
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

export interface EmulatorRequest {
	method: string;
	path: string;
	header(name: string): string | undefined;
	param(name: string): string;
	query(name: string): string | undefined;
	json(): Promise<unknown>;
	text(): Promise<string>;
}

export interface EmulatorContext {
	req: EmulatorRequest;
	json(body: unknown, status?: number): EmulatorResponse;
}

export interface EmulatorResponse {
	status: number;
	body: unknown;
}

type Handler = (
	c: EmulatorContext,
) => EmulatorResponse | Promise<EmulatorResponse>;

export interface EmulatorApp {
	get(path: string, handler: Handler): void;
	post(path: string, handler: Handler): void;
	put(path: string, handler: Handler): void;
	patch(path: string, handler: Handler): void;
	delete(path: string, handler: Handler): void;
}

export interface EmulatorDefinition<S, Seed = unknown> {
	name: string;
	state: (seed?: Seed) => S;
	setup: (ctx: { app: EmulatorApp; state: S }) => void;
}

export function defineEmulator<S, Seed = unknown>(
	definition: EmulatorDefinition<S, Seed>,
): EmulatorDefinition<S, Seed> {
	return definition;
}

export interface Emulator<S> {
	url: string;
	snapshot(): { state: S };
	close(): Promise<void>;
}

/** Serves one emulator definition on a loopback port. */
export async function startEmulator<S>(
	definition: EmulatorDefinition<S, unknown>,
	opts: { port?: number; seed?: unknown } = {},
): Promise<Emulator<S>> {
	const state = definition.state(opts.seed);
	const routes: Array<{
		method: string;
		pattern: RegExp;
		keys: string[];
		handler: Handler;
	}> = [];
	const add = (method: string) => (path: string, handler: Handler) => {
		const keys: string[] = [];
		const pattern = new RegExp(
			`^${path
				.replace(/\/+$/, "")
				.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
				.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, (_m, key: string) => {
					keys.push(key);
					return "([^/]+)";
				})
				.replace(/\\\*$/, () => {
					keys.push("*");
					return "(.*)";
				})}/?$`,
		);
		routes.push({ method, pattern, keys, handler });
	};
	definition.setup({
		app: {
			get: add("GET"),
			post: add("POST"),
			put: add("PUT"),
			patch: add("PATCH"),
			delete: add("DELETE"),
		},
		state,
	});

	const http = createServer((req, res) => {
		void handle(req, res).catch((error: unknown) => {
			if (!res.headersSent) res.writeHead(500);
			res.end();
			console.error(error);
		});
	});
	http.listen(opts.port ?? 0, "127.0.0.1");
	await once(http, "listening");
	const { port } = http.address() as AddressInfo;
	const url = `http://127.0.0.1:${port}`;

	async function handle(
		req: IncomingMessage,
		res: ServerResponse,
	): Promise<void> {
		const parsed = new URL(req.url ?? "/", url);
		const method = req.method ?? "GET";
		for (const route of routes) {
			if (route.method !== method) continue;
			const match = route.pattern.exec(parsed.pathname);
			if (!match) continue;
			let raw: string | undefined;
			const text = async () => {
				if (raw === undefined) {
					raw = "";
					for await (const chunk of req) raw += chunk;
				}
				return raw;
			};
			const request: EmulatorRequest = {
				method,
				path: parsed.pathname,
				header: (name) => {
					const value = req.headers[name.toLowerCase()];
					return Array.isArray(value) ? value[0] : value;
				},
				param: (name) =>
					decodeURIComponent(match[route.keys.indexOf(name) + 1] ?? ""),
				query: (name) => parsed.searchParams.get(name) ?? undefined,
				text,
				json: async () => {
					const body = await text();
					return body ? (JSON.parse(body) as unknown) : {};
				},
			};
			const out = await route.handler({
				req: request,
				json: (body, status = 200) => ({ status, body }),
			});
			const data = JSON.stringify(out.body);
			res.writeHead(out.status, {
				"content-type": "application/json",
				"content-length": Buffer.byteLength(data),
			});
			res.end(data);
			return;
		}
		res.writeHead(404, { "content-type": "application/json" });
		res.end(JSON.stringify({ message: "Not Found" }));
	}

	return {
		url,
		snapshot: () => ({ state }),
		async close() {
			http.closeAllConnections();
			http.close();
			await once(http, "close");
		},
	};
}

/** The Bearer token in an Authorization header, or "". */
export function bearer(header: string | undefined): string {
	return header?.startsWith("Bearer ") ? header.slice(7) : "";
}
