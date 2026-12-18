// Ported from Plush (packages/server/test/connector-contract.ts), Apache-2.0, and rewritten
// for Stashify's connector runtime.
//
// Plush drives a bot through a fake harness adapter that calls one MCP tool per prompt.
// Here the same contract runs through Stashify's own pieces end to end: the catalog entry
// (copied from the built-in catalog, with its URLs pointed at an emulator), the real connect
// flow (a pasted token or OAuth), the real ConnectorRuntime, and the note side chat, where
// the mock AI calls a tool when the writer's message says "call tool <name> with {...}".
//
// The contract each connector test checks:
// - reads run at once, with nothing to approve, and leave the emulator unchanged;
// - a write waits for approval with nothing sent; approving the exact arguments runs it
//   once, and the emulator holds the change.
import { expect } from "vitest";
import { builtinCatalog } from "../../server/connectors/catalog";
import { canonicalJson, setConnectorRuntimeOverride } from "../../server/connectors/contract";
import { setProviderOverride } from "../../server/ai/provider/index";
import type { ConnectionView, ToolApproval } from "../../shared/connectors";
import {
	insertNoteRow,
	startTestServer,
	type TestClient,
	type TestServer,
} from "../helpers/server";
import { connectViaOAuth, writeExtraCatalog } from "../helpers/fakeMcp";
import {
	chat,
	decide,
	eventsOf,
	spyProvider,
	type SseResult,
} from "../server/chat-tools.stub";

export interface ToolCallPlan {
	/** The catalog id of the app to call; the fixture's first entry when left out. */
	app?: string;
	tool: string;
	arguments: Record<string, unknown>;
}

export interface ConnectorFixture {
	t: TestServer;
	owner: TestClient;
	noteId: string;
	apps: string[];
	close: () => Promise<void>;
}

/** The suffix that keeps an emulated entry's id apart from the built-in one it copies. */
export const EMULATED = "-emulated";

/**
 * A built-in catalog entry as JSON for CONNECTORS_EXTRA_CATALOG, with its server (and its
 * whoami check, if it has one) pointed at an emulator. Everything else (auth kind, client
 * registration, scopes, default access, curated tool effects) stays as shipped.
 */
export function emulatedEntry(
	id: string,
	urls: { url: string; whoamiUrl?: string },
): Record<string, unknown> {
	const entry = builtinCatalog().find((candidate) => candidate.id === id);
	if (!entry) throw new Error(`no built-in catalog entry ${id}`);
	const copy = JSON.parse(JSON.stringify(entry)) as Record<string, any>;
	copy.id = `${id}${EMULATED}`;
	copy.url = urls.url;
	if (copy.pasteToken?.whoami) {
		if (!urls.whoamiUrl) throw new Error(`${id} checks tokens with whoami; pass whoamiUrl`);
		copy.pasteToken.whoami.url = urls.whoamiUrl;
	}
	return copy;
}

export async function startConnectorFixture(opts: {
	name: string;
	entries: Record<string, unknown>[];
}): Promise<ConnectorFixture> {
	const catalog = writeExtraCatalog(opts.entries);
	const t = await startTestServer({
		CONNECTORS_EXTRA_CATALOG: catalog.file,
		CONNECTORS_ALLOW_LOOPBACK: "1",
	});
	setConnectorRuntimeOverride(null);
	setProviderOverride(spyProvider());
	const owner = await t.login(`owner-${opts.name}@example.com`, "Owner");
	const noteId = insertNoteRow(t.ctx, owner.userId, {
		title: "Release notes",
		text: "Notes for the next release.",
	});
	let closed = false;
	return {
		t,
		owner,
		noteId,
		apps: opts.entries.map((entry) => String(entry.id)),
		async close() {
			if (closed) return;
			closed = true;
			setProviderOverride(undefined);
			await t.close();
			catalog.cleanup();
		},
	};
}

/** Connects with a pasted token, the way the settings page does. */
export async function connectWithToken(
	fixture: ConnectorFixture,
	app: string,
	token: string,
): Promise<ConnectionView> {
	const r = await fixture.owner.post(`/api/connectors/${app}/token`, { token });
	expect(r.status, JSON.stringify(r.body)).toBe(200);
	expect(r.body.connection).toMatchObject({ connectorId: app, status: "connected", authKind: "token" });
	return r.body.connection as ConnectionView;
}

/**
 * Connects through the app's OAuth sign-in. For an entry whose client the owner registers
 * (Google), pass that client: the owner saves it first, as in Settings.
 */
export async function connectWithOAuth(
	fixture: ConnectorFixture,
	app: string,
	client?: { clientId: string; clientSecret: string },
): Promise<ConnectionView> {
	if (client) {
		const saved = await fixture.owner.put(`/api/connectors/${app}/client`, client);
		expect(saved.status, JSON.stringify(saved.body)).toBe(200);
	}
	const back = await connectViaOAuth(fixture.owner, app);
	expect(back.status).toBe(302);
	expect(back.headers.get("location")).toContain(`connected=${app}`);
	const list = await fixture.owner.get<{ connections: ConnectionView[] }>("/api/connectors");
	const connection = list.body.connections.find((c) => c.connectorId === app);
	expect(connection).toMatchObject({ status: "connected", authKind: "oauth" });
	return connection!;
}

/** Turns on writes for a connection (catalog apps start read-only). */
export async function allowWrites(fixture: ConnectorFixture, connection: ConnectionView): Promise<void> {
	const r = await fixture.owner.patch(`/api/connections/${connection.id}`, { access: "write" });
	expect(r.status, JSON.stringify(r.body)).toBe(200);
}

function toolName(fixture: ConnectorFixture, plan: ToolCallPlan): string {
	const app = plan.app ?? fixture.apps[0];
	if (!app) throw new Error("the fixture has no apps");
	return `${app.replace(/-/g, "_")}__${plan.tool}`;
}

/** Asks the side chat to make one tool call; the mock AI makes exactly that call. */
export function send(fixture: ConnectorFixture, plan: ToolCallPlan): Promise<SseResult> {
	return chat(fixture.owner, fixture.noteId, {
		text: `call tool ${toolName(fixture, plan)} with ${JSON.stringify(plan.arguments)}`,
	});
}

/** A read: it runs at once and nothing waits for approval. */
export async function read(fixture: ConnectorFixture, plan: ToolCallPlan): Promise<SseResult> {
	const r = await send(fixture, plan);
	expect(r.status).toBe(200);
	expect(eventsOf(r, "approval")).toEqual([]);
	const tool = eventsOf(r, "tool").find((event) => event.result.tool === "connector");
	expect(tool?.result.connector, JSON.stringify(r.events)).toMatchObject({
		status: "ok",
		toolName: plan.tool,
	});
	return r;
}

/**
 * A write: the turn pauses on one approval for exactly these arguments with nothing sent
 * (`expectUnrun` checks the emulator), then approving it runs the call once.
 */
export async function approveWrite(
	fixture: ConnectorFixture,
	plan: ToolCallPlan,
	expectUnrun: () => void,
): Promise<ToolApproval> {
	const r = await send(fixture, plan);
	expect(r.status).toBe(200);
	const approvals = eventsOf(r, "approval");
	expect(approvals, JSON.stringify(r.events)).toHaveLength(1);
	const approval = approvals[0]!.approval;
	expect(approval).toMatchObject({
		connectorId: plan.app ?? fixture.apps[0],
		toolName: plan.tool,
		argsJson: canonicalJson(plan.arguments),
		status: "pending",
	});
	expect(approval.effect).not.toBe("read");
	expectUnrun();
	const done = await decide(fixture.owner, fixture.noteId, approval.callId, "approve", approval.argsHash);
	expect(done.status).toBe(200);
	const tool = eventsOf(done, "tool").find((event) => event.result.tool === "connector");
	expect(tool?.result.connector, JSON.stringify(done.events)).toMatchObject({
		status: "ok",
		toolName: plan.tool,
	});
	return approval;
}
