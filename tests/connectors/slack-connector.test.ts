// Ported from Plush (packages/server/test/slack-connector.test.ts), Apache-2.0, onto
// Stashify's Slack catalog entry (a pasted user token, checked by listing the tools).
// Plush's other two Slack tests cover its bots' outbound drafts and "send it" replies,
// which Stashify doesn't have (every write waits on its own approval), so they aren't here.
import { expect, it } from "vitest";
import {
	allowWrites,
	approveWrite,
	connectWithToken,
	EMULATED,
	emulatedEntry,
	read,
	startConnectorFixture,
} from "./connector-contract";
import {
	SLACK_GENERAL_CHANNEL,
	SLACK_READ_CHANNEL,
	SLACK_SEND_MESSAGE,
	SLACK_TOKEN,
	startSlackEmulatorMcp,
} from "./slack-emulator-mcp";

const APP = `slack${EMULATED}`;

it("Slack reads run at once and exact approved messages mutate the emulator", async () => {
	const slack = await startSlackEmulatorMcp();
	const fixture = await startConnectorFixture({
		name: "slack",
		entries: [emulatedEntry("slack", { url: slack.url })],
	});
	try {
		const bad = await fixture.owner.post(`/api/connectors/${APP}/token`, { token: "xoxp-wrong" });
		expect(bad.body.error).toBe("token_rejected");
		const connection = await connectWithToken(fixture, APP, SLACK_TOKEN);

		await read(fixture, {
			tool: SLACK_READ_CHANNEL,
			arguments: { channel_id: SLACK_GENERAL_CHANNEL, limit: 20 },
		});
		expect(slack.reads).toEqual([
			{ channel_id: SLACK_GENERAL_CHANNEL, limit: 20 },
		]);
		expect(slack.writes).toEqual([]);

		// Read-only (the catalog default) doesn't even offer the send tool.
		const refused = await fixture.owner.post(`/api/connections/${connection.id}/refresh-tools`);
		expect(refused.status).toBe(200);
		const tools = refused.body.connection.tools as Array<{ name: string; exposed: boolean }>;
		expect(tools.find((tool) => tool.name === SLACK_SEND_MESSAGE)?.exposed).toBe(false);

		await allowWrites(fixture, connection);
		const body = "approved emulator slack message";
		await approveWrite(
			fixture,
			{
				tool: SLACK_SEND_MESSAGE,
				arguments: { channel_id: SLACK_GENERAL_CHANNEL, message: body },
			},
			() => expect(slack.writes).toEqual([]),
		);
		expect(slack.writes).toEqual([
			{ channel_id: SLACK_GENERAL_CHANNEL, message: body },
		]);
		const history = await slackApi<{
			messages: Array<{ text?: string }>;
		}>(slack.emulator.url, "conversations.history", {
			channel: SLACK_GENERAL_CHANNEL,
			limit: 20,
		});
		expect(history.messages.map((message) => message.text)).toContain(body);
	} finally {
		await fixture.close();
		await slack.close();
	}
});

async function slackApi<T>(
	baseUrl: string,
	method: string,
	body: Record<string, unknown>,
): Promise<T> {
	const response = await fetch(`${baseUrl}/api/${method}`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			authorization: `Bearer ${SLACK_TOKEN}`,
		},
		body: JSON.stringify(body),
	});
	const result = (await response.json()) as {
		ok?: boolean;
		error?: string;
	} & T;
	if (!response.ok || !result.ok) {
		throw new Error(result.error ?? `Slack emulator HTTP ${response.status}`);
	}
	return result;
}
