// Ported from Plush (packages/server/test/google-connector.test.ts), Apache-2.0, onto
// Stashify's Gmail and Google Calendar catalog entries: OAuth with a client the owner
// registers, here through Plush's fake OAuth server in front of the Google emulator.
// Stashify's catalog has no Google Drive entry, so the Drive part of the Plush test is left
// out (the emulator still serves Drive).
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
	CALENDAR_CREATE_EVENT,
	CALENDAR_LIST_EVENTS,
	GMAIL_CREATE_DRAFT,
	GMAIL_SEARCH_THREADS,
	GOOGLE_TOKEN,
	startGoogleEmulatorMcp,
} from "./google-emulator-mcp";

const GMAIL = `gmail${EMULATED}`;
const CALENDAR = `google-calendar${EMULATED}`;
const CLIENT = { id: "owner-google-client", secret: "owner-google-secret" };

const DRAFT = {
	to: "owner@example.com",
	subject: "Stashify approval proof",
	body: "approved emulator draft",
};
const EVENT = {
	calendarId: "primary",
	summary: "Approved connector review",
	start: "2026-01-05T17:00:00.000Z",
	end: "2026-01-05T17:30:00.000Z",
};

it("Google reads run at once and exact approved writes mutate the emulator", async () => {
	const google = await startGoogleEmulatorMcp();
	const upstream = { authorization: `Bearer ${GOOGLE_TOKEN}` };
	const gmailVendor = await startFakeOAuthMcp({
		manualClient: CLIENT,
		upstream: { ...upstream, url: google.gmailUrl },
	});
	const calendarVendor = await startFakeOAuthMcp({
		manualClient: CLIENT,
		upstream: { ...upstream, url: google.calendarUrl },
	});
	const fixture = await startConnectorFixture({
		name: "google",
		entries: [
			emulatedEntry("gmail", { url: gmailVendor.url }),
			emulatedEntry("google-calendar", { url: calendarVendor.url }),
		],
	});
	try {
		// The owner hasn't registered a client yet, so there is nothing to sign in with.
		const early = await fixture.owner.post(`/api/connectors/${GMAIL}/connect`, {});
		expect(early.body.status).toBe("needs_client");

		const client = { clientId: CLIENT.id, clientSecret: CLIENT.secret };
		const gmail = await connectWithOAuth(fixture, GMAIL, client);
		const calendar = await connectWithOAuth(fixture, CALENDAR, client);

		await read(fixture, {
			app: GMAIL,
			tool: GMAIL_SEARCH_THREADS,
			arguments: { query: "welcome" },
		});
		await read(fixture, {
			app: CALENDAR,
			tool: CALENDAR_LIST_EVENTS,
			arguments: { calendarId: "primary" },
		});
		expect(google.reads).toEqual({
			gmail: [{ query: "welcome" }],
			calendar: [{ calendarId: "primary" }],
			drive: [],
		});
		expect(google.writes).toEqual({ gmail: [], calendar: [], drive: [] });

		await allowWrites(fixture, gmail);
		await allowWrites(fixture, calendar);
		await approveWrite(
			fixture,
			{ app: GMAIL, tool: GMAIL_CREATE_DRAFT, arguments: DRAFT },
			() => expect(google.writes.gmail).toEqual([]),
		);
		await approveWrite(
			fixture,
			{ app: CALENDAR, tool: CALENDAR_CREATE_EVENT, arguments: EVENT },
			() => expect(google.writes.calendar).toEqual([]),
		);

		expect(google.writes).toEqual({
			gmail: [DRAFT],
			calendar: [EVENT],
			drive: [],
		});
		expect(await draftSubjects(google.emulator.url)).toContain(DRAFT.subject);
		expect(await eventSummaries(google.emulator.url)).toContain(EVENT.summary);
	} finally {
		await fixture.close();
		await gmailVendor[Symbol.asyncDispose]();
		await calendarVendor[Symbol.asyncDispose]();
		await google.close();
	}
});

async function draftSubjects(url: string): Promise<string[]> {
	const list = await googleApi<{
		drafts?: Array<{ id: string }>;
	}>(url, "/gmail/v1/users/me/drafts");
	const subjects: string[] = [];
	for (const draft of list.drafts ?? []) {
		const detail = await googleApi<{
			message?: {
				payload?: { headers?: Array<{ name: string; value: string }> };
			};
		}>(url, `/gmail/v1/users/me/drafts/${draft.id}`);
		const subject = detail.message?.payload?.headers?.find(
			(header) => header.name === "Subject",
		)?.value;
		if (subject) subjects.push(subject);
	}
	return subjects;
}

async function eventSummaries(url: string): Promise<string[]> {
	const events = await googleApi<{ items?: Array<{ summary?: string }> }>(
		url,
		"/calendar/v3/calendars/primary/events",
	);
	return (events.items ?? []).flatMap((event) =>
		event.summary ? [event.summary] : [],
	);
}

async function googleApi<T>(url: string, path: string): Promise<T> {
	const response = await fetch(`${url}${path}`, {
		headers: { authorization: `Bearer ${GOOGLE_TOKEN}` },
	});
	if (!response.ok) throw new Error(`Google emulator HTTP ${response.status}`);
	return (await response.json()) as T;
}
