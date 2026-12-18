// From Plush (packages/harness/test/spawn.test.ts), Apache-2.0.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, win32 } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { startCli, windowsCommand } from "../../server/ai/harness/spawn";

// windowsCommand takes a path module so these use native path semantics on every host.
const pathModule = process.platform === "win32" ? win32 : posix;
const NPM_SHIM = `@ECHO off
SETLOCAL
IF EXIST "%dp0%\\node.exe" (
  SET "_prog=%dp0%\\node.exe"
) ELSE (
  SET "_prog=node"
)
endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\pkg\\cli.js" %*
`;

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

function binDir(files: Record<string, string>): string {
	const dir = mkdtempSync(join(tmpdir(), "stashify-win-"));
	dirs.push(dir);
	for (const [name, body] of Object.entries(files)) {
		mkdirSync(pathModule.dirname(join(dir, name)), { recursive: true });
		writeFileSync(join(dir, name), body);
	}
	return dir;
}

const env = (dir: string) => ({
	PATH: `/missing${pathModule.delimiter}${dir}`,
	PATHEXT: ".EXE;.JS;.CMD",
});

describe("startCli", () => {
	it.runIf(process.platform !== "win32")(
		"does not crash when a closed stdin pipe reports EPIPE",
		async () => {
			const proc = startCli({
				bin: "/bin/sh",
				args: ["-c", "exec 0<&-; sleep 0.05"],
				stdin: "pipe",
			});
			for (let index = 0; index < 4; index++) {
				proc.write("x".repeat(65_536));
				await delay(1);
			}
			const result = await proc.wait();
			expect(result.code).toBe(0);
			proc.dispose();
		},
	);
});

describe("windowsCommand", () => {
	it("runs an npm .cmd shim's script with node, keeping newlines in args", () => {
		const dir = binDir({
			"claude.CMD": NPM_SHIM,
			"node_modules/pkg/cli.js":
				"console.log(JSON.stringify(process.argv.slice(2)))",
		});
		const cmd = windowsCommand("claude", env(dir), pathModule);
		expect(cmd).toEqual({
			file: "node",
			args: [join(dir, "node_modules/pkg/cli.js")],
		});
		const out = execFileSync(
			cmd.file,
			[...cmd.args, "-p", "line 1\nline 2 & echo x"],
			{
				encoding: "utf8",
			},
		);
		expect(JSON.parse(out)).toEqual(["-p", "line 1\nline 2 & echo x"]);
	});

	it("uses node.exe next to the shim when present", () => {
		const dir = binDir({
			"claude.CMD": NPM_SHIM,
			"node.EXE": "",
			"node.exe": "",
		});
		expect(windowsCommand("claude", env(dir), pathModule).file).toBe(
			join(dir, "node.exe"),
		);
	});

	it("prefers a real .exe and skips other PATHEXT entries", () => {
		const dir = binDir({
			"codex.JS": "",
			"codex.EXE": "",
			"codex.CMD": NPM_SHIM,
		});
		expect(windowsCommand("codex", env(dir), pathModule)).toEqual({
			file: join(dir, "codex.EXE"),
			args: [],
		});
	});

	it("spawns a cmd shim's .exe target directly", () => {
		const dir = binDir({
			"claude.CMD": `@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0
"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"  %*
`,
			"node_modules/@anthropic-ai/claude-code/bin/claude.exe": "",
		});
		expect(windowsCommand("claude", env(dir), pathModule)).toEqual({
			file: join(dir, "node_modules/@anthropic-ai/claude-code/bin/claude.exe"),
			args: [],
		});
	});

	it("spawns a cmd shim's extensionless target directly", () => {
		const dir = binDir({
			"grok.CMD": `@ECHO off\r\n@"%~dp0\\node_modules\\@xai\\grok\\bin\\grok" %*\r\n`,
			"node_modules/@xai/grok/bin/grok": "",
		});
		expect(windowsCommand("grok", env(dir), pathModule)).toEqual({
			file: join(dir, "node_modules/@xai/grok/bin/grok"),
			args: [],
		});
	});

	it("falls back to the bare name for unknown shims or missing CLIs", () => {
		const dir = binDir({ "grok.CMD": "@echo off\r\ngrok-real %*\r\n" });
		expect(windowsCommand("grok", env(dir), pathModule)).toEqual({
			file: "grok",
			args: [],
		});
		expect(windowsCommand("nope", env(dir), pathModule)).toEqual({
			file: "nope",
			args: [],
		});
	});
});
