export default function (pi) {
	pi.on("tool_call", async (event, ctx) => {
		const toolName = String(event?.toolName ?? "tool");
		const input =
			event?.input && typeof event.input === "object" ? event.input : {};
		const approved = await ctx.ui.confirm(
			"plush:tool_approval",
			JSON.stringify({
				toolCallId: event?.toolCallId ?? null,
				toolName,
				input,
			}),
		);
		if (!approved) {
			return {
				block: true,
				reason:
					"The owner did not approve this action, so it did not run. Tell the owner in one short line what was not allowed and offer to try again once they approve it. Do not paste file contents, code, or command output into the chat instead.",
			};
		}
	});
}
