// Ported from Plush (packages/server/test/sentry-connector.test.ts), Apache-2.0, onto
// Stashify's Sentry catalog entry: OAuth with dynamic client registration, here through
// Plush's fake OAuth server in front of the Sentry emulator.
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
	SENTRY_SEARCH_ISSUES,
	SENTRY_TOKEN,
	SENTRY_UPDATE_ISSUE,
	startSentryEmulatorMcp,
} from "./sentry-emulator-mcp";

const APP = `sentry${EMULATED}`;

it("Sentry reads run at once and exact approved issue updates mutate the emulator", async () => {
	const sentry = await startSentryEmulatorMcp();
	const vendor = await startFakeOAuthMcp({
		upstream: { url: sentry.url, authorization: `Bearer ${SENTRY_TOKEN}` },
	});
	const fixture = await startConnectorFixture({
		name: "sentry",
		entries: [emulatedEntry("sentry", { url: vendor.url })],
	});
	try {
		const connection = await connectWithOAuth(fixture, APP);

		await read(fixture, {
			tool: SENTRY_SEARCH_ISSUES,
			arguments: { organizationSlug: "acme", query: "is:unresolved" },
		});
		expect(sentry.reads).toEqual([
			{ organizationSlug: "acme", query: "is:unresolved" },
		]);
		expect(sentry.writes).toEqual([]);

		await allowWrites(fixture, connection);
		const input = {
			organizationSlug: "acme",
			issueId: "123",
			status: "resolved",
		};
		await approveWrite(
			fixture,
			{ tool: SENTRY_UPDATE_ISSUE, arguments: input },
			() => expect(sentry.writes).toEqual([]),
		);
		expect(sentry.writes).toEqual([input]);
		const issue = sentry.emulator
			.snapshot()
			.state.issues.find((candidate) => candidate.id === "123");
		expect(issue?.status).toBe("resolved");

		// A sign-in the vendor revoked turns the connection back to "sign in again".
		vendor.revokeAll();
		const after = await fixture.owner.post(`/api/connections/${connection.id}/refresh-tools`);
		expect(after.status).toBe(200);
		expect(after.body.connection.status).toBe("needs_auth");
	} finally {
		await fixture.close();
		await vendor[Symbol.asyncDispose]();
		await sentry.close();
	}
});
