import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { renderInk, until } from "./helpers/ink.js";
import { proc } from "../src/proc.js";
import { resumeShellCommand, sessionArgs } from "../src/open.js";
import { recentProjectFolders } from "../src/projects.js";
import { rcViewerOptions, type RcViewerSituation } from "../src/rcViewer/actions.js";
import { MAX_NEW_SESSION_FOLDERS, newSessionFolderOptions, newSessionFolders, OTHER_FOLDER, resolveFolder } from "../src/rcViewer/newSession.js";
import { setOwnSettings, updateSettings } from "../src/settings.js";
import { claudeDir, projectDir } from "../src/transcript/locate.js";
import { RC_VIEWER_TABS, tabActionAt, tabAt } from "../src/tui/layout.js";
import { DEFAULT_SETTINGS } from "../src/settings.js";
import { RcViewerApp } from "../src/tui/RcViewerApp.js";

const sep = (p: string) => resolve(p);

describe("where a new session can start", () => {
  it("offers the selected session's folder first, then the projects worked in last, each once, at most eight", () => {
    const recent = Array.from({ length: 12 }, (_, i) => sep(`/p/${i}`));
    const folders = newSessionFolders(sep("/p/3"), recent, () => true);
    expect(folders).toHaveLength(MAX_NEW_SESSION_FOLDERS);
    expect(folders[0]).toBe(sep("/p/3"));
    expect(folders.filter((f) => f === sep("/p/3"))).toHaveLength(1);
    // A selected session whose folder is gone does not come first.
    expect(newSessionFolders(sep("/gone"), [sep("/p/0")], (d) => d !== sep("/gone"))).toEqual([sep("/p/0")]);
  });

  it("ends the choice with another folder, the selected session's folder named as such", () => {
    const options = newSessionFolderOptions([sep("/p/a"), sep("/p/b")], sep("/p/a"), (d) => d);
    expect(options.map((o) => o.id)).toEqual(["0", "1", OTHER_FOLDER]);
    expect(options[0]!.detail).toBe("the selected session's folder");
    expect(options[1]!.detail).toBe("b");
  });

  it("reads a typed folder: ~, quotes, relative to the home folder, missing or a file", () => {
    const home = mkdtempSync(join(tmpdir(), "cco-new-session-home-"));
    mkdirSync(join(home, "work"));
    writeFileSync(join(home, "notes.txt"), "");
    expect(resolveFolder("~", home)).toEqual({ dir: resolve(home), exists: true });
    expect(resolveFolder(`"~/work"`, home)).toEqual({ dir: join(home, "work"), exists: true });
    expect(resolveFolder("work", home)).toEqual({ dir: join(home, "work"), exists: true });
    expect(resolveFolder("~/new/project", home)).toEqual({ dir: join(home, "new", "project"), exists: false });
    expect(resolveFolder("~/notes.txt", home)).toEqual({ error: "that is a file, not a folder" });
    expect(resolveFolder("   ", home)).toEqual({ error: "type a folder's path" });
    expect(resolveFolder(join(home, "work"), homedir())).toEqual({ dir: join(home, "work"), exists: true });
  });

  it("merges the projects of every account, the one worked in last first", () => {
    const a = mkdtempSync(join(tmpdir(), "cco-new-session-a-"));
    const b = mkdtempSync(join(tmpdir(), "cco-new-session-b-"));
    const older = mkdtempSync(join(tmpdir(), "cco-new-session-older-"));
    const newer = mkdtempSync(join(tmpdir(), "cco-new-session-newer-"));
    const transcript = (config: string, cwd: string, mtime: number) => {
      const dir = join(config, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
      mkdirSync(dir, { recursive: true });
      const file = join(dir, "s.jsonl");
      writeFileSync(file, JSON.stringify({ type: "user", cwd }) + "\n");
      return { file, mtime };
    };
    const t1 = transcript(a, older, 1_000);
    const t2 = transcript(b, newer, 2_000);
    const t3 = transcript(b, older, 500);
    for (const t of [t1, t2, t3]) utimesSync(t.file, t.mtime, t.mtime);
    expect(recentProjectFolders([a, b])).toEqual([newer, older]);
  });
});

describe("starting claude for a new session", () => {
  it("connects it to claude.ai from the start where asked", () => {
    expect(sessionArgs("id1", false)).toEqual(["--resume", "id1"]);
    expect(sessionArgs("id1", true)).toEqual(["--session-id", "id1"]);
    expect(sessionArgs("id1", "remote-control")).toEqual(["--session-id", "id1", "--remote-control"]);
    expect(resumeShellCommand("id1", undefined, "linux", "remote-control")).toBe("claude --session-id id1 --remote-control");
  });
});

describe("the Remote Control Viewer's tab 9 and Enter option", () => {
  const rename = { way: "keys" as const, detail: "types /rename into its Claude Code" };
  const base: RcViewerSituation = { state: "idle", running: { pid: 1, activity: "idle" }, terminal: true, viewers: 0, command: "claude --resume s1", rename, folder: "~/p" };

  it("has a tab 9 that starts a new session instead of showing a view", () => {
    expect(RC_VIEWER_TABS.map((t) => t.key)).toEqual(["1", "2", "3", "4", "9"]);
    // "cco  1 Remote Control  2 Sessions  3 Monitor  4 Settings  9 New Session ": the tab 9 starts after the four views'.
    const at = "cco  1 Remote Control  2 Sessions  3 Monitor  4 Settings  ".length + 1;
    expect(tabActionAt(at, DEFAULT_SETTINGS, "chat", undefined, RC_VIEWER_TABS)).toBe("new-session");
    expect(tabAt(at, DEFAULT_SETTINGS, "chat", undefined, RC_VIEWER_TABS)).toBeUndefined();
    expect(tabActionAt(6, DEFAULT_SETTINGS, "chat", undefined, RC_VIEWER_TABS)).toBeUndefined();
  });

  it("offers a new session in a session's folder, greyed out once the folder is gone, never for a remote one", () => {
    const option = (s: RcViewerSituation) => rcViewerOptions(s).options.find((o) => o.id === "new");
    expect(option({ ...base, newSession: { remoteControl: false } })?.detail).toBe("~/p, in a new Claude Code window");
    expect(option({ ...base, newSession: { remoteControl: true } })?.detail).toBe("~/p, in a new Claude Code window, connected to claude.ai");
    expect(option({ ...base, newSession: { remoteControl: false }, folderMissing: true })?.disabled).toBe("its folder is gone");
    expect(option({ ...base, state: "ended", newSession: { remoteControl: false } })).toBeDefined();
    expect(option({ ...base, remote: { control: true }, newSession: { remoteControl: false } })).toBeUndefined();
    // Never the one selected at first.
    const { options, initial } = rcViewerOptions({ ...base, newSession: { remoteControl: false } });
    expect(options[initial]!.id).toBe("prompt");
  });
});

describe("starting a new session from the Remote Control Viewer", () => {
  const size = { columns: 140, rows: 30 };
  const spawned: { cmd: string; args: string[] }[] = [];
  const real = { ...proc };
  const env = { ...process.env };
  let cwd: string;
  let config: string;
  beforeAll(() => {
    proc.spawn = ((cmd: string, args: string[]) => {
      spawned.push({ cmd, args });
      return { unref: () => {}, on: () => {} };
    }) as never;
  });
  afterAll(() => Object.assign(proc, real));
  beforeEach(() => {
    spawned.length = 0;
    process.env.WT_SESSION = "x";
    delete process.env.TMUX;
    delete process.env.WEZTERM_PANE;
    // A config folder of its own with the plugin installed: starting there runs no claude plugin commands.
    config = mkdtempSync(join(tmpdir(), "cco-new-session-config-"));
    process.env.CLAUDE_CONFIG_DIR = config;
    mkdirSync(join(config, "plugins"), { recursive: true });
    writeFileSync(join(config, "plugins", "installed_plugins.json"), JSON.stringify({ plugins: { "cco@cc-outline": [{ scope: "user" }] } }));
    cwd = mkdtempSync(join(tmpdir(), "cco-new-session-project-"));
    mkdirSync(projectDir(cwd), { recursive: true });
    const ts = new Date().toISOString();
    writeFileSync(
      join(projectDir(cwd), "s-a.jsonl"),
      [
        { type: "user", uuid: "u", timestamp: ts, cwd, message: { role: "user", content: "prompt of a" } },
        { type: "assistant", uuid: "a", timestamp: ts, cwd, message: { id: "m", role: "assistant", content: [{ type: "text", text: "Answer of a." }], stop_reason: "end_turn" } },
      ]
        .map((e) => JSON.stringify(e))
        .join("\n") + "\n",
    );
    setOwnSettings("rcViewer");
  });
  afterEach(() => {
    setOwnSettings(undefined);
    for (const v of ["WT_SESSION", "TMUX", "WEZTERM_PANE", "CLAUDE_CONFIG_DIR"]) {
      if (env[v] === undefined) delete process.env[v];
      else process.env[v] = env[v];
    }
  });

  const render = () => renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} />, size);
  const wt = () => spawned.find((c) => c.cmd === "wt")?.args;

  it("shows 9 New Session after the views' tabs, set off from the status by a line", async () => {
    const view = render();
    await until(() => view.frame().includes("Answer of a."));
    expect(view.frame().split("\n")[0]).toMatch(/4 Settings {2}9 New Session {2}│ .*working/);
    view.unmount();
  });

  it("Ctrl+N offers the selected session's folder first and starts claude there in a new window", async () => {
    const view = render();
    await until(() => view.frame().includes("Answer of a."));
    await view.press("\u000e");
    await until(() => view.frame().includes("Start a new session where?"));
    expect(view.frame()).toContain("the selected session's folder");
    expect(view.frame()).toContain("Another folder…");
    await view.press("1");
    await until(() => wt() !== undefined);
    const args = wt()!;
    expect(args.slice(0, 3)).toEqual(["-w", "new", "new-tab"]);
    expect(args[args.indexOf("-d") + 1]).toBe(cwd);
    expect(args.slice(-5, -1)).toEqual(["--config-dir", config, "--", "--session-id"]);
    // Once its Claude Code runs, the new session is selected: the chat leaves the other one's answer.
    mkdirSync(join(config, "sessions"), { recursive: true });
    writeFileSync(join(config, "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: args.at(-1), status: "idle", cwd }));
    await until(() => !view.frame().includes("Answer of a."));
    expect(view.frame()).not.toContain("Answer of a.");
    view.unmount();
  });

  it("starts it with --remote-control while the setting remoteControl is on", async () => {
    updateSettings({ remoteControl: true });
    const view = render();
    await until(() => view.frame().includes("Answer of a."));
    await view.press("9");
    await until(() => view.frame().includes("connected to claude.ai"));
    await view.press("1");
    await until(() => wt() !== undefined);
    expect(wt()!.at(-1)).toBe("--remote-control");
    expect(wt()!.at(-3)).toBe("--session-id");
    view.unmount();
  });

  it("creates a typed folder that does not exist, after asking", async () => {
    const target = join(cwd, "fresh", "project");
    const view = render();
    await until(() => view.frame().includes("Answer of a."));
    await view.press("9");
    await until(() => view.frame().includes("Another folder…"));
    await view.press("2");
    await until(() => view.frame().includes("Start a new session in which folder?"));
    // The selected session's folder is filled in, selected: ^U clears it, the path is pasted.
    await view.press("\u0015");
    await view.press(`\u001b[200~${target}\u001b[201~`);
    await until(() => view.frame().includes("project"));
    await view.press("\r");
    await until(() => view.frame().includes("Create this folder?"));
    expect(existsSync(target)).toBe(false);
    await view.press("\r");
    await until(() => wt() !== undefined);
    expect(existsSync(target)).toBe(true);
    expect(wt()![wt()!.indexOf("-d") + 1]).toBe(target);
    rmSync(join(cwd, "fresh"), { recursive: true, force: true });
    view.unmount();
  });

  it("the Enter dialog's option starts one at once in the session's folder", async () => {
    const view = render();
    await until(() => view.frame().includes("Answer of a."));
    await view.press("\r");
    await until(() => view.frame().includes("Start a new session in this folder"));
    // Its digit, as the dialog shows it.
    const line = view.frame().split("\n").find((l) => l.includes("Start a new session in this folder"))!;
    const digit = /(\d) +Start a new session/.exec(line)?.[1];
    await view.press(digit ?? "1");
    await until(() => wt() !== undefined);
    expect(wt()![wt()!.indexOf("-d") + 1]).toBe(cwd);
    view.unmount();
  });
});
