// The GitHub REST endpoints the GitHub connector emulator and its contract test reach,
// in the shape GitHub's API answers. State lives in memory for one emulator.
import { bearer, defineEmulator } from "./core";

export interface GitHubSeed {
	users?: Array<{ login: string; name?: string }>;
	repos?: Array<{
		owner: string;
		name: string;
		language?: string;
		auto_init?: boolean;
	}>;
}

interface GitHubFile {
	path: string;
	content: string; // base64
	sha: string;
	branch: string;
}

interface GitHubIssue {
	number: number;
	title: string;
	state: "open" | "closed";
	body: string;
	comments: Array<{ id: number; body: string; user: { login: string } }>;
}

interface GitHubRepo {
	owner: string;
	name: string;
	language: string | null;
	default_branch: string;
	files: GitHubFile[];
	issues: GitHubIssue[];
}

export interface GitHubState {
	tokens: Record<string, { login: string; scopes: string[] }>;
	users: Array<{ login: string; name: string | null }>;
	repos: GitHubRepo[];
	nextId: number;
}

let shaCounter = 0;
const sha = () => (++shaCounter).toString(16).padStart(40, "0");

export const githubEmulator = defineEmulator<
	GitHubState,
	{
		tokens?: Record<string, { login: string; scopes?: string[] }>;
		github?: GitHubSeed;
	}
>({
	name: "github",
	state: (seed) => ({
		tokens: Object.fromEntries(
			Object.entries(seed?.tokens ?? {}).map(([token, info]) => [
				token,
				{ login: info.login, scopes: info.scopes ?? [] },
			]),
		),
		users: (seed?.github?.users ?? []).map((user) => ({
			login: user.login,
			name: user.name ?? null,
		})),
		repos: (seed?.github?.repos ?? []).map((repo) => ({
			owner: repo.owner,
			name: repo.name,
			language: repo.language ?? null,
			default_branch: "main",
			files: repo.auto_init
				? [
						{
							path: "README.md",
							content: Buffer.from(`# ${repo.name}\n`).toString("base64"),
							sha: sha(),
							branch: "main",
						},
					]
				: [],
			issues: repo.auto_init
				? [
						{
							number: 1,
							title: "Write the first release notes",
							state: "open",
							body: "",
							comments: [],
						},
					]
				: [],
		})),
		nextId: 1,
	}),
	setup({ app, state }) {
		const viewer = (header: string | undefined) =>
			state.tokens[bearer(header)]?.login;
		const unauthorized = { message: "Bad credentials" };
		const notFound = { message: "Not Found" };
		const repoOf = (owner: string, name: string) =>
			state.repos.find((repo) => repo.owner === owner && repo.name === name);

		app.get("/user", (c) => {
			const login = viewer(c.req.header("authorization"));
			if (!login) return c.json(unauthorized, 401);
			const user = state.users.find((candidate) => candidate.login === login);
			return c.json({ login, name: user?.name ?? null, type: "User" });
		});

		app.get("/repos/:owner/:repo/issues", (c) => {
			if (!viewer(c.req.header("authorization")))
				return c.json(unauthorized, 401);
			const repo = repoOf(c.req.param("owner"), c.req.param("repo"));
			if (!repo) return c.json(notFound, 404);
			const wanted = c.req.query("state") ?? "open";
			return c.json(
				repo.issues
					.filter((issue) => wanted === "all" || issue.state === wanted)
					.map((issue) => ({
						number: issue.number,
						title: issue.title,
						state: issue.state,
						comments: issue.comments.length,
					})),
			);
		});

		app.post("/repos/:owner/:repo/issues/:number/comments", async (c) => {
			const login = viewer(c.req.header("authorization"));
			if (!login) return c.json(unauthorized, 401);
			const repo = repoOf(c.req.param("owner"), c.req.param("repo"));
			const issue = repo?.issues.find(
				(candidate) => candidate.number === Number(c.req.param("number")),
			);
			if (!issue) return c.json(notFound, 404);
			const body = (await c.req.json()) as { body?: unknown };
			if (typeof body.body !== "string")
				return c.json({ message: "Validation Failed" }, 422);
			const comment = { id: state.nextId++, body: body.body, user: { login } };
			issue.comments.push(comment);
			return c.json(comment, 201);
		});

		app.get("/repos/:owner/:repo/contents/*", (c) => {
			if (!viewer(c.req.header("authorization")))
				return c.json(unauthorized, 401);
			const repo = repoOf(c.req.param("owner"), c.req.param("repo"));
			if (!repo) return c.json(notFound, 404);
			const path = c.req.param("*");
			const branch = c.req.query("ref") ?? repo.default_branch;
			const file = repo.files.find(
				(candidate) => candidate.path === path && candidate.branch === branch,
			);
			if (file) {
				return c.json({
					type: "file",
					name: path.split("/").at(-1),
					path,
					sha: file.sha,
					encoding: "base64",
					content: file.content,
				});
			}
			const prefix = path ? `${path}/` : "";
			const entries = repo.files.filter(
				(candidate) =>
					candidate.branch === branch && candidate.path.startsWith(prefix),
			);
			if (!entries.length) return c.json(notFound, 404);
			return c.json(
				entries.map((entry) => ({
					type: "file",
					name: entry.path.slice(prefix.length),
					path: entry.path,
					sha: entry.sha,
				})),
			);
		});

		app.put("/repos/:owner/:repo/contents/*", async (c) => {
			const login = viewer(c.req.header("authorization"));
			if (!login) return c.json(unauthorized, 401);
			const repo = repoOf(c.req.param("owner"), c.req.param("repo"));
			if (!repo) return c.json(notFound, 404);
			const body = (await c.req.json()) as {
				message?: unknown;
				content?: unknown;
				branch?: unknown;
				sha?: unknown;
			};
			if (typeof body.message !== "string" || typeof body.content !== "string")
				return c.json({ message: "Validation Failed" }, 422);
			const path = c.req.param("*");
			const branch =
				typeof body.branch === "string" ? body.branch : repo.default_branch;
			const existing = repo.files.find(
				(candidate) => candidate.path === path && candidate.branch === branch,
			);
			if (existing && body.sha !== existing.sha)
				return c.json({ message: "sha wasn't supplied" }, 409);
			const file = existing ?? { path, branch, content: "", sha: "" };
			file.content = body.content;
			file.sha = sha();
			if (!existing) repo.files.push(file);
			return c.json(
				{
					content: { name: path.split("/").at(-1), path, sha: file.sha },
					commit: { sha: sha(), message: body.message, author: { name: login } },
				},
				existing ? 200 : 201,
			);
		});
	},
});
