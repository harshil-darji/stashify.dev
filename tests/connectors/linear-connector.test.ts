// Ported from Plush (packages/server/test/linear-connector.test.ts), Apache-2.0, onto
// Stashify's Linear catalog entry: OAuth with dynamic client registration, here through
// Plush's fake OAuth server in front of the Linear emulator.
import { expect, it } from "vitest";
import {
	allowWrites,
	approveWrite,
	connectWithOAuth,
	EMULATED,
	emulatedEntry,
	read,
	startConnectorFixture,
} from "./connector-contract";
import { startFakeOAuthMcp } from "./fake-oauth-mcp";
import {
	LINEAR_CREATE_COMMENT,
	LINEAR_LIST_ISSUES,
	LINEAR_TOKEN,
	startLinearEmulatorMcp,
} from "./linear-emulator-mcp";

const APP = `linear${EMULATED}`;

it("Linear reads run at once and exact approved comments mutate the emulator", async () => {
	const linear = await startLinearEmulatorMcp();
	const vendor = await startFakeOAuthMcp({
		upstream: { url: linear.url, authorization: `Bearer ${LINEAR_TOKEN}` },
	});
	const fixture = await startConnectorFixture({
		name: "linear",
		entries: [
			emulatedEntry("linear", {
				url: vendor.url,
				whoamiUrl: `${linear.emulator.url}/graphql`,
			}),
		],
	});
	try {
		const connection = await connectWithOAuth(fixture, APP);
		expect(connection.access).toBe("read");

		await read(fixture, { tool: LINEAR_LIST_ISSUES, arguments: {} });
		expect(linear.reads).toEqual([{}]);
		expect(linear.writes).toEqual([]);

		await allowWrites(fixture, connection);
		const body = "approved emulator comment";
		await approveWrite(
			fixture,
			{ tool: LINEAR_CREATE_COMMENT, arguments: { issueId: "ENG-1", body } },
			() => expect(linear.writes).toEqual([]),
		);
		expect(linear.writes).toEqual([{ issueId: "ENG-1", body }]);
		const comments = await emulatorGraphql<{
			comments: { nodes: Array<{ body: string }> };
		}>(linear.emulator.url, "query { comments(first: 20) { nodes { body } } }");
		expect(comments.comments.nodes.map((comment) => comment.body)).toContain(
			body,
		);

		// An access token the vendor stops accepting is renewed with the refresh token.
		vendor.expireAll();
		await read(fixture, { tool: LINEAR_LIST_ISSUES, arguments: {} });
		expect(vendor.refreshes).toBe(1);
		expect(linear.reads).toEqual([{}, {}]);
	} finally {
		await fixture.close();
		await vendor[Symbol.asyncDispose]();
		await linear.close();
	}
});

it("Linear's pasted API key is checked against the viewer query", async () => {
	const linear = await startLinearEmulatorMcp();
	const fixture = await startConnectorFixture({
		name: "linear-key",
		entries: [
			emulatedEntry("linear", {
				url: linear.url,
				whoamiUrl: `${linear.emulator.url}/graphql`,
			}),
		],
	});
	try {
		const r = await fixture.owner.post(`/api/connectors/${APP}/token`, { token: LINEAR_TOKEN });
		expect(r.status, JSON.stringify(r.body)).toBe(200);
		expect(r.body.connection).toMatchObject({ authKind: "token", accountLabel: "Test Writer" });
		await read(fixture, { tool: LINEAR_LIST_ISSUES, arguments: {} });
		expect(linear.reads).toEqual([{}]);
	} finally {
		await fixture.close();
		await linear.close();
	}
});

async function emulatorGraphql<T>(url: string, query: string): Promise<T> {
	const response = await fetch(`${url}/graphql`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			authorization: `Bearer ${LINEAR_TOKEN}`,
		},
		body: JSON.stringify({ query }),
	});
	const result = (await response.json()) as { data?: T };
	if (!result.data) throw new Error("emulator GraphQL failed");
	return result.data;
}
