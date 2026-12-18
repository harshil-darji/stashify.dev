// The Slack Web API methods the Slack connector emulator and its contract test reach, in the
// shape Slack answers ({ ok, ... } or { ok: false, error }). Any Bearer token is accepted,
// as with a token from an installed app; a missing one is not_authed.
import { bearer, defineEmulator } from "./core";

interface SlackMessage {
	type: "message";
	user: string;
	text: string;
	ts: string;
	thread_ts?: string;
}

export interface SlackState {
	channels: Array<{ id: string; name: string; messages: SlackMessage[] }>;
	clock: number;
}

export const slackEmulator = defineEmulator<SlackState>({
	name: "slack",
	state: () => ({
		channels: [
			{
				id: "C000000001",
				name: "general",
				messages: [
					{
						type: "message",
						user: "U000000001",
						text: "Welcome to the workspace.",
						ts: "1767225600.000100",
					},
				],
			},
		],
		clock: 1767225600,
	}),
	setup({ app, state }) {
		const channelOf = (id: unknown) =>
			state.channels.find((channel) => channel.id === id);

		app.post("/api/conversations.history", async (c) => {
			if (!bearer(c.req.header("authorization")))
				return c.json({ ok: false, error: "not_authed" });
			const body = (await c.req.json()) as { channel?: unknown; limit?: unknown };
			const channel = channelOf(body.channel);
			if (!channel) return c.json({ ok: false, error: "channel_not_found" });
			const limit = typeof body.limit === "number" ? body.limit : 100;
			// Newest first, as Slack returns them.
			const messages = channel.messages.slice().reverse().slice(0, limit);
			return c.json({ ok: true, messages, has_more: channel.messages.length > limit });
		});

		app.post("/api/chat.postMessage", async (c) => {
			if (!bearer(c.req.header("authorization")))
				return c.json({ ok: false, error: "not_authed" });
			const body = (await c.req.json()) as {
				channel?: unknown;
				text?: unknown;
				thread_ts?: unknown;
			};
			const channel = channelOf(body.channel);
			if (!channel) return c.json({ ok: false, error: "channel_not_found" });
			if (typeof body.text !== "string" || !body.text)
				return c.json({ ok: false, error: "no_text" });
			state.clock += 1;
			const message: SlackMessage = {
				type: "message",
				user: "U000000002",
				text: body.text,
				ts: `${state.clock}.000100`,
				...(typeof body.thread_ts === "string" ? { thread_ts: body.thread_ts } : {}),
			};
			channel.messages.push(message);
			return c.json({ ok: true, channel: channel.id, ts: message.ts, message });
		});
	},
});
