// Ported from Plush (packages/server/test/github-connector.test.ts), Apache-2.0, onto
// Stashify's GitHub catalog entry (a pasted token, checked with GitHub's /user).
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
	GITHUB_CREATE_OR_UPDATE_FILE,
	GITHUB_LIST_ISSUES,
	GITHUB_TOKEN,
	startGitHubEmulatorMcp,
} from "./github-emulator-mcp";

const APP = `github${EMULATED}`;

it("GitHub reads run at once and exact approved file writes mutate the emulator", async () => {
	const github = await startGitHubEmulatorMcp();
	const fixture = await startConnectorFixture({
		name: "github",
		entries: [
			emulatedEntry("github", {
				url: github.url,
				whoamiUrl: `${github.emulator.url}/user`,
			}),
		],
	});
	try {
		const bad = await fixture.owner.post(`/api/connectors/${APP}/token`, { token: "ghp_wrong" });
		expect(bad.body.error).toBe("token_rejected");
		const connection = await connectWithToken(fixture, APP, GITHUB_TOKEN);
		expect(connection).toMatchObject({ accountLabel: "octocat", access: "read" });

		const r = await read(fixture, {
			tool: GITHUB_LIST_ISSUES,
			arguments: { owner: "octocat", repo: "hello-world", state: "open" },
		});
		expect(r.done?.toolResults.find((x) => x.tool === "connector")?.connector?.status).toBe("ok");
		expect(github.reads).toEqual([
			{ owner: "octocat", repo: "hello-world", state: "open" },
		]);
		expect(github.writes).toEqual([]);

		await allowWrites(fixture, connection);
		const content = "approved emulator file\n";
		const input = {
			owner: "octocat",
			repo: "hello-world",
			path: "docs/approved.txt",
			content,
			message: "Add approved file",
			branch: "main",
		};
		await approveWrite(
			fixture,
			{ tool: GITHUB_CREATE_OR_UPDATE_FILE, arguments: input },
			() => expect(github.writes).toEqual([]),
		);
		expect(github.writes).toEqual([input]);
		const file = await emulatorFile<{
			content: string;
			encoding: string;
		}>(github.emulator.url, "docs/approved.txt");
		expect(file.encoding).toBe("base64");
		expect(Buffer.from(file.content, "base64").toString("utf8")).toBe(content);
	} finally {
		await fixture.close();
		await github.close();
	}
});

async function emulatorFile<T>(url: string, path: string): Promise<T> {
	const response = await fetch(
		`${url}/repos/octocat/hello-world/contents/${path}?ref=main`,
		{ headers: { authorization: `Bearer ${GITHUB_TOKEN}` } },
	);
	if (!response.ok) throw new Error("emulator file read failed");
	return (await response.json()) as T;
}
