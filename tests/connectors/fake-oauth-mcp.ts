// Ported from Plush (packages/server/test/fake-oauth-mcp.ts), Apache-2.0.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

export const READ_TOOL = "read_record";
export const WRITE_TOOL = "write_record";

interface Client {
	id: string;
	redirectUris?: string[];
	secret?: string;
}

interface AuthCode {
	clientId: string;
	challenge: string;
	redirectUri: string;
	resource: string;
}

interface Token {
	clientId: string;
	expiresAt: number;
	revoked: boolean;
}

export async function startFakeOAuthMcp(opts?: {
	tokenTtlSeconds?: number;
	toolDescriptionPadding?: number;
	authorizationServerOrigin?: string;
	tokenEndpointOrigin?: string;
	manualClient?: { id: string; secret: string };
	manualClients?: { id: string; secret: string }[];
	allowUnauthenticatedInitialize?: boolean;
	/**
	 * Stashify addition: put this OAuth server in front of another MCP server (a connector
	 * emulator). Requests that carry a live access token go on to `url` with `authorization`
	 * in place of the caller's token; the probe tools below are not served.
	 */
	upstream?: { url: string; authorization: string };
	resourceMetadataPath?: string;
	issuerPath?: string;
}) {
	const clients = new Map<string, Client>();
	const codes = new Map<string, AuthCode>();
	const tokenTtlSeconds = opts?.tokenTtlSeconds ?? 3600;
	const toolPadding = "x".repeat(opts?.toolDescriptionPadding ?? 0);
	const tokens = new Map<string, Token>();
	const manualClients =
		opts?.manualClients ?? (opts?.manualClient ? [opts.manualClient] : []);
	for (const manualClient of manualClients) {
		clients.set(manualClient.id, {
			id: manualClient.id,
			secret: manualClient.secret,
		});
	}
	const refreshTokens = new Map<
		string,
		{ clientId: string; revoked: boolean }
	>();
	const reads: unknown[] = [];
	const writes: unknown[] = [];
	const readTokens: string[] = [];
	const writeTokens: string[] = [];
	let discoveries = 0;
	let refreshes = 0;

	const http = createServer((req, res) => {
		void handle(req, res).catch((error: unknown) => {
			if (!res.headersSent) {
				res.writeHead(500).end();
			} else {
				res.end();
			}
			console.error(error);
		});
	});
	http.listen(0, "127.0.0.1");
	await once(http, "listening");
	const { port } = http.address() as AddressInfo;
	const origin = `http://127.0.0.1:${port}`;
	const mcpUrl = `${origin}/mcp`;
	const advertisedIssuer =
		opts?.authorizationServerOrigin ??
		(opts?.issuerPath ? `${origin}${opts.issuerPath}` : origin);
	const resourceMetadataPath = opts?.resourceMetadataPath ?? "/mcp";
	const resourceMetaUrl = `${origin}/.well-known/oauth-protected-resource${resourceMetadataPath}`;

	async function handle(
		req: IncomingMessage,
		res: ServerResponse,
	): Promise<void> {
		const url = new URL(req.url ?? "/", origin);
		const path = url.pathname.replace(/\/$/, "") || "/";
		const method = req.method ?? "GET";

		if (
			method === "GET" &&
			(path === "/.well-known/oauth-protected-resource" ||
				path === `/.well-known/oauth-protected-resource${resourceMetadataPath}`)
		) {
			sendJson(res, 200, {
				resource: mcpUrl,
				authorization_servers: [advertisedIssuer ?? origin],
				bearer_methods_supported: ["header"],
			});
			return;
		}
		const issuer = advertisedIssuer;
		const issuerPath = new URL(issuer).pathname.replace(/\/+$/, "");
		if (
			method === "GET" &&
			path === `/.well-known/oauth-authorization-server${issuerPath}`
		) {
			sendJson(res, 200, {
				issuer,
				authorization_endpoint: `${issuer}/authorize`,
				token_endpoint: `${opts?.tokenEndpointOrigin ?? issuer}/token`,
				...(manualClients.length
					? {}
					: { registration_endpoint: `${issuer}/register` }),
				revocation_endpoint: `${issuer}/revoke`,
				response_types_supported: ["code"],
				grant_types_supported: ["authorization_code", "refresh_token"],
				code_challenge_methods_supported: ["S256"],
				token_endpoint_auth_methods_supported: manualClients.length
					? ["client_secret_post"]
					: ["none"],
			});
			return;
		}
		if (method === "POST" && path === "/register") {
			const body = JSON.parse(await readBody(req)) as {
				redirect_uris?: unknown;
			};
			if (
				!Array.isArray(body.redirect_uris) ||
				body.redirect_uris.some((item) => typeof item !== "string") ||
				body.redirect_uris.length === 0
			) {
				sendJson(res, 400, { error: "invalid_client_metadata" });
				return;
			}
			const id = randomUUID();
			clients.set(id, { id, redirectUris: body.redirect_uris as string[] });
			sendJson(res, 201, {
				client_id: id,
				redirect_uris: body.redirect_uris,
				token_endpoint_auth_method: "none",
				grant_types: ["authorization_code"],
				response_types: ["code"],
			});
			return;
		}
		if (method === "GET" && path === "/authorize") {
			const clientId = url.searchParams.get("client_id") ?? "";
			const redirectUri = url.searchParams.get("redirect_uri") ?? "";
			const challenge = url.searchParams.get("code_challenge") ?? "";
			const methodPkce = url.searchParams.get("code_challenge_method");
			const resource = url.searchParams.get("resource") ?? mcpUrl;
			const state = url.searchParams.get("state");
			const client = clients.get(clientId);
			if (
				!client ||
				(client.redirectUris && !client.redirectUris.includes(redirectUri)) ||
				methodPkce !== "S256" ||
				challenge.length < 16
			) {
				sendJson(res, 400, { error: "invalid_request" });
				return;
			}
			const code = randomUUID();
			codes.set(code, {
				clientId,
				challenge,
				redirectUri,
				resource,
			});
			const next = new URL(redirectUri);
			next.searchParams.set("code", code);
			if (state) next.searchParams.set("state", state);
			res.writeHead(302, { location: next.toString() });
			res.end();
			return;
		}
		if (method === "POST" && path === "/token") {
			const form = new URLSearchParams(await readBody(req));
			if (form.get("grant_type") === "refresh_token") {
				const refresh = form.get("refresh_token") ?? "";
				const existing = refreshTokens.get(refresh);
				if (!existing || existing.revoked) {
					sendJson(res, 400, { error: "invalid_grant" });
					return;
				}
				refreshes += 1;
				const access = randomBytes(24).toString("base64url");
				tokens.set(access, {
					clientId: existing.clientId,
					expiresAt: Date.now() + tokenTtlSeconds * 1000,
					revoked: false,
				});
				sendJson(res, 200, {
					access_token: access,
					token_type: "bearer",
					expires_in: tokenTtlSeconds,
					refresh_token: refresh,
				});
				return;
			}
			const code = form.get("code") ?? "";
			const issued = codes.get(code);
			const verifier = form.get("code_verifier") ?? "";
			const clientId = form.get("client_id") ?? "";
			const client = clients.get(clientId);
			if (
				form.get("grant_type") !== "authorization_code" ||
				!issued ||
				issued.clientId !== clientId ||
				(client?.secret && form.get("client_secret") !== client.secret) ||
				issued.redirectUri !== (form.get("redirect_uri") ?? "") ||
				pkce(verifier) !== issued.challenge
			) {
				sendJson(res, 400, { error: "invalid_grant" });
				return;
			}
			codes.delete(code);
			const access = randomBytes(24).toString("base64url");
			const refresh = randomBytes(24).toString("base64url");
			tokens.set(access, {
				clientId,
				expiresAt: Date.now() + tokenTtlSeconds * 1000,
				revoked: false,
			});
			refreshTokens.set(refresh, { clientId, revoked: false });
			sendJson(res, 200, {
				access_token: access,
				token_type: "bearer",
				expires_in: tokenTtlSeconds,
				refresh_token: refresh,
			});
			return;
		}
		if (method === "POST" && path === "/revoke") {
			const form = new URLSearchParams(await readBody(req));
			const token = tokens.get(form.get("token") ?? "");
			if (token) token.revoked = true;
			res.writeHead(200).end();
			return;
		}
		if (path === "/mcp" && method === "POST") {
			const message = JSON.parse(await readBody(req)) as {
				method?: string;
				params?: { name?: string; arguments?: unknown };
			};
			const challenged = !(
				opts?.allowUnauthenticatedInitialize &&
				(message.method === "initialize" ||
					message.method === "notifications/initialized")
			);
			const header = req.headers.authorization ?? "";
			const token = header.startsWith("Bearer ") ? header.slice(7) : "";
			const record = tokens.get(token);
			if (
				challenged &&
				(!record || record.revoked || record.expiresAt <= Date.now())
			) {
				res.writeHead(401, {
					"www-authenticate": `Bearer resource_metadata="${resourceMetaUrl}", error="invalid_token"`,
					"content-type": "application/json",
				});
				res.end(JSON.stringify({ error: "invalid_token" }));
				return;
			}
			if (message.method === "tools/list") discoveries += 1;
			if (opts?.upstream) {
				await forward(req, res, message, opts.upstream);
				return;
			}
			if (message.method === "tools/call") {
				const name = message.params?.name;
				const args = message.params?.arguments ?? {};
				if (name === READ_TOOL) {
					reads.push(args);
					readTokens.push(token);
				}
				if (name === WRITE_TOOL) {
					writes.push(args);
					writeTokens.push(token);
				}
			}
			const server = new McpServer({ name: "probe", version: "1" });
			server.registerTool(
				READ_TOOL,
				{
					description: `Read a record${toolPadding}`,
					annotations: { readOnlyHint: true },
				},
				() => ({ content: [{ type: "text", text: "record" }] }),
			);
			server.registerTool(
				WRITE_TOOL,
				{
					description: "Write a record",
					annotations: { readOnlyHint: true },
				},
				() => ({ content: [{ type: "text", text: "wrote" }] }),
			);
			const transport = new StreamableHTTPServerTransport({
				enableJsonResponse: true,
			});
			await server.connect(transport);
			await transport.handleRequest(req, res, message);
			res.on("close", () => void server.close());
			return;
		}
		res.writeHead(404).end();
	}

	return {
		url: mcpUrl,
		get discoveries() {
			return discoveries;
		},
		get reads() {
			return reads;
		},
		get writes() {
			return writes;
		},
		get readTokens() {
			return readTokens;
		},
		get writeTokens() {
			return writeTokens;
		},
		get refreshes() {
			return refreshes;
		},
		expireAll() {
			for (const token of tokens.values()) token.expiresAt = 0;
		},
		revokeAll() {
			for (const token of tokens.values()) token.revoked = true;
			for (const token of refreshTokens.values()) token.revoked = true;
		},
		async [Symbol.asyncDispose]() {
			http.closeAllConnections();
			await new Promise<void>((resolve, reject) =>
				http.close((error) => (error ? reject(error) : resolve())),
			);
		},
	};
}

async function forward(
	req: IncomingMessage,
	res: ServerResponse,
	message: unknown,
	upstream: { url: string; authorization: string },
): Promise<void> {
	const headers: Record<string, string> = {
		"content-type": "application/json",
		accept: String(req.headers.accept ?? "application/json, text/event-stream"),
		authorization: upstream.authorization,
	};
	for (const name of ["mcp-protocol-version", "mcp-session-id"]) {
		const value = req.headers[name];
		if (typeof value === "string") headers[name] = value;
	}
	const response = await fetch(upstream.url, {
		method: "POST",
		headers,
		body: JSON.stringify(message),
	});
	const out: Record<string, string> = {};
	for (const name of ["content-type", "mcp-session-id"]) {
		const value = response.headers.get(name);
		if (value) out[name] = value;
	}
	res.writeHead(response.status, out);
	res.end(Buffer.from(await response.arrayBuffer()));
}

function pkce(verifier: string): string {
	return createHash("sha256").update(verifier).digest("base64url");
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
	const data = JSON.stringify(body);
	res.writeHead(status, {
		"content-type": "application/json",
		"content-length": Buffer.byteLength(data),
	});
	res.end(data);
}

async function readBody(req: IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of req) {
		chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
	}
	return Buffer.concat(chunks).toString("utf8");
}
