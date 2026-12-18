// The Linear GraphQL operations the Linear connector emulator and its contract test send,
// answered in the shape Linear's API uses. This is not a GraphQL engine: each operation is
// recognised by its root field (viewer, issues, teams, comments, issueCreate, commentCreate).
// Any Bearer token, or a raw API key, is accepted; a missing one is an authentication error.
import { defineEmulator } from "./core";

interface LinearIssue {
	id: string;
	identifier: string;
	title: string;
	description: string | null;
	priority: number;
	teamId: string;
}

export interface LinearState {
	viewer: { id: string; displayName: string; email: string };
	teams: Array<{ id: string; key: string; name: string }>;
	issues: LinearIssue[];
	comments: Array<{ id: string; body: string; issueId: string }>;
	nextId: number;
}

type Vars = Record<string, unknown> | undefined;

export const linearEmulator = defineEmulator<LinearState>({
	name: "linear",
	state: () => ({
		viewer: { id: "user-1", displayName: "Test Writer", email: "writer@example.com" },
		teams: [{ id: "team-1", key: "ENG", name: "Engineering" }],
		issues: [
			{
				id: "issue-1",
				identifier: "ENG-1",
				title: "Draft the launch announcement",
				description: null,
				priority: 2,
				teamId: "team-1",
			},
		],
		comments: [],
		nextId: 2,
	}),
	setup({ app, state }) {
		const pick = <T extends Record<string, unknown>>(row: T, fields: string[]) =>
			Object.fromEntries(fields.filter((f) => f in row).map((f) => [f, row[f]]));
		const fieldsOf = (query: string, root: string) => {
			const at = query.indexOf(root);
			const open = query.indexOf("{", query.indexOf("nodes", at) > -1 ? query.indexOf("nodes", at) : at);
			const close = query.indexOf("}", open);
			return query.slice(open + 1, close).trim().split(/\s+/).filter(Boolean);
		};
		const issueBy = (key: unknown) =>
			state.issues.find((issue) => issue.id === key || issue.identifier === key);

		function run(query: string, variables: Vars): { data?: unknown; errors?: Array<{ message: string }> } {
			const input = (variables?.input ?? {}) as Record<string, unknown>;
			if (/\bissueCreate\b/.test(query)) {
				const team = state.teams.find((candidate) => candidate.id === input.teamId);
				if (!team || typeof input.title !== "string")
					return { errors: [{ message: "Argument Validation Error" }] };
				const number = state.issues.filter((issue) => issue.teamId === team.id).length + 1;
				const issue: LinearIssue = {
					id: `issue-${state.nextId++}`,
					identifier: `${team.key}-${number}`,
					title: input.title,
					description: typeof input.description === "string" ? input.description : null,
					priority: 0,
					teamId: team.id,
				};
				state.issues.push(issue);
				return {
					data: {
						issueCreate: {
							success: true,
							issue: pick(issue as unknown as Record<string, unknown>, ["id", "identifier", "title"]),
						},
					},
				};
			}
			if (/\bcommentCreate\b/.test(query)) {
				const issue = issueBy(input.issueId);
				if (!issue || typeof input.body !== "string")
					return { errors: [{ message: "Entity not found: Issue" }] };
				const comment = { id: `comment-${state.nextId++}`, body: input.body, issueId: issue.id };
				state.comments.push(comment);
				return {
					data: { commentCreate: { success: true, comment: { id: comment.id, body: comment.body } } },
				};
			}
			const data: Record<string, unknown> = {};
			if (/\bviewer\b/.test(query)) data.viewer = pick(state.viewer, fieldsOf(query, "viewer"));
			if (/\bissues\s*\(/.test(query))
				data.issues = {
					nodes: state.issues.map((issue) =>
						pick(issue as unknown as Record<string, unknown>, fieldsOf(query, "issues")),
					),
				};
			if (/\bteams\s*\(/.test(query))
				data.teams = { nodes: state.teams.map((team) => pick(team, fieldsOf(query, "teams"))) };
			if (/\bcomments\s*\(/.test(query))
				data.comments = { nodes: state.comments.map((comment) => pick(comment, fieldsOf(query, "comments"))) };
			if (!Object.keys(data).length) return { errors: [{ message: "Unknown operation" }] };
			return { data };
		}

		app.post("/graphql", async (c) => {
			if (!c.req.header("authorization"))
				return c.json(
					{ errors: [{ message: "Authentication required, not authenticated" }] },
					401,
				);
			const body = (await c.req.json()) as { query?: unknown; variables?: Vars };
			if (typeof body.query !== "string")
				return c.json({ errors: [{ message: "Must provide query string." }] }, 400);
			const result = run(body.query, body.variables);
			return c.json(result, result.errors ? 400 : 200);
		});
	},
});
