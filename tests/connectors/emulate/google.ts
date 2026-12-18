// The Gmail, Google Calendar and Google Drive REST endpoints the Google connector emulator
// and its contract test reach, in the shape Google's APIs answer. Any Bearer token is
// accepted, as with a signed-in test account; a missing one is 401.
import { bearer, defineEmulator } from "./core";

interface GmailMessage {
	id: string;
	threadId: string;
	to: string;
	from: string;
	subject: string;
	body: string;
	labelIds: string[];
}

interface CalendarEvent {
	id: string;
	summary: string;
	start: { dateTime?: string; date?: string };
	end: { dateTime?: string; date?: string };
	status: "confirmed";
}

interface DriveFile {
	id: string;
	name: string;
	mimeType: string;
}

export interface GoogleState {
	messages: GmailMessage[];
	drafts: Array<{ id: string; message: GmailMessage }>;
	calendars: Record<string, CalendarEvent[]>;
	files: DriveFile[];
	nextId: number;
}

const unauthorized = {
	error: {
		code: 401,
		message: "Request is missing required authentication credential.",
		status: "UNAUTHENTICATED",
	},
};
const notFound = {
	error: { code: 404, message: "Requested entity was not found.", status: "NOT_FOUND" },
};

function headers(message: GmailMessage) {
	return [
		{ name: "From", value: message.from },
		{ name: "To", value: message.to },
		{ name: "Subject", value: message.subject },
	];
}

function asResource(message: GmailMessage) {
	return {
		id: message.id,
		threadId: message.threadId,
		labelIds: message.labelIds,
		snippet: message.body.slice(0, 100),
		payload: {
			mimeType: "text/plain",
			headers: headers(message),
			body: { data: Buffer.from(message.body).toString("base64url") },
		},
	};
}

export const googleEmulator = defineEmulator<GoogleState>({
	name: "google",
	state: () => ({
		messages: [
			{
				id: "msg-1",
				threadId: "thread-1",
				to: "writer@example.com",
				from: "team@example.com",
				subject: "Welcome to the team",
				body: "Welcome aboard. Your first piece is due Friday.",
				labelIds: ["INBOX"],
			},
		],
		drafts: [],
		calendars: {
			primary: [
				{
					id: "event-1",
					summary: "Editorial planning",
					start: { dateTime: "2026-01-05T15:00:00.000Z" },
					end: { dateTime: "2026-01-05T16:00:00.000Z" },
					status: "confirmed",
				},
			],
		},
		files: [
			{ id: "file-1", name: "receipt-december.pdf", mimeType: "application/pdf" },
		],
		nextId: 2,
	}),
	setup({ app, state }) {
		const signedIn = (header: string | undefined) => bearer(header) !== "";
		const id = (prefix: string) => `${prefix}-${state.nextId++}`;

		app.get("/gmail/v1/users/me/threads", (c) => {
			if (!signedIn(c.req.header("authorization")))
				return c.json(unauthorized, 401);
			const q = (c.req.query("q") ?? "").toLowerCase();
			const matches = state.messages.filter(
				(message) =>
					!q ||
					message.subject.toLowerCase().includes(q) ||
					message.body.toLowerCase().includes(q),
			);
			return c.json({
				threads: matches.map((message) => ({
					id: message.threadId,
					snippet: message.body.slice(0, 100),
				})),
				resultSizeEstimate: matches.length,
			});
		});

		app.get("/gmail/v1/users/me/drafts", (c) => {
			if (!signedIn(c.req.header("authorization")))
				return c.json(unauthorized, 401);
			return c.json({
				drafts: state.drafts.map((draft) => ({
					id: draft.id,
					message: { id: draft.message.id, threadId: draft.message.threadId },
				})),
			});
		});

		app.get("/gmail/v1/users/me/drafts/:id", (c) => {
			if (!signedIn(c.req.header("authorization")))
				return c.json(unauthorized, 401);
			const draft = state.drafts.find(
				(candidate) => candidate.id === c.req.param("id"),
			);
			if (!draft) return c.json(notFound, 404);
			return c.json({ id: draft.id, message: asResource(draft.message) });
		});

		app.post("/gmail/v1/users/me/drafts", async (c) => {
			if (!signedIn(c.req.header("authorization")))
				return c.json(unauthorized, 401);
			const body = (await c.req.json()) as {
				message?: { to?: unknown; subject?: unknown; body_text?: unknown };
			};
			const message: GmailMessage = {
				id: id("msg"),
				threadId: id("thread"),
				to: String(body.message?.to ?? ""),
				from: "writer@example.com",
				subject: String(body.message?.subject ?? ""),
				body: String(body.message?.body_text ?? ""),
				labelIds: ["DRAFT"],
			};
			const draft = { id: id("draft"), message };
			state.drafts.push(draft);
			return c.json({
				id: draft.id,
				message: { id: message.id, threadId: message.threadId, labelIds: message.labelIds },
			});
		});

		app.get("/calendar/v3/calendars/:calendarId/events", (c) => {
			if (!signedIn(c.req.header("authorization")))
				return c.json(unauthorized, 401);
			const events = state.calendars[c.req.param("calendarId")];
			if (!events) return c.json(notFound, 404);
			return c.json({ kind: "calendar#events", items: events });
		});

		app.post("/calendar/v3/calendars/:calendarId/events", async (c) => {
			if (!signedIn(c.req.header("authorization")))
				return c.json(unauthorized, 401);
			const events = state.calendars[c.req.param("calendarId")];
			if (!events) return c.json(notFound, 404);
			const body = (await c.req.json()) as {
				summary?: unknown;
				start?: CalendarEvent["start"];
				end?: CalendarEvent["end"];
			};
			if (!body.start || !body.end)
				return c.json(
					{ error: { code: 400, message: "Missing time.", status: "INVALID_ARGUMENT" } },
					400,
				);
			const event: CalendarEvent = {
				id: id("event"),
				summary: String(body.summary ?? ""),
				start: body.start,
				end: body.end,
				status: "confirmed",
			};
			events.push(event);
			return c.json(event);
		});

		app.get("/drive/v3/files", (c) => {
			if (!signedIn(c.req.header("authorization")))
				return c.json(unauthorized, 401);
			const size = Number(c.req.query("pageSize") ?? 100);
			return c.json({ kind: "drive#fileList", files: state.files.slice(0, size) });
		});

		app.post("/drive/v3/files", async (c) => {
			if (!signedIn(c.req.header("authorization")))
				return c.json(unauthorized, 401);
			const body = (await c.req.json()) as { name?: unknown; mimeType?: unknown };
			const file: DriveFile = {
				id: id("file"),
				name: String(body.name ?? "Untitled"),
				mimeType: String(body.mimeType ?? "application/octet-stream"),
			};
			state.files.push(file);
			return c.json(file);
		});
	},
});
