import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { focusSessionViewer, RC_VIEWER_WINDOW, openRcViewer, openSessionViewer, viewerCommand } from "../src/open.js";
import { proc } from "../src/proc.js";
import { rcViewerStartFile } from "../src/rcViewer/registry.js";
import { removeStaleSessionViewers, runningSessionViewers, sessionViewersDir, viewersOf, type SessionViewerInfo } from "../src/sessionViewers.js";
import { readSettings, setSessionViewer, updateSettings } from "../src/settings.js";
import { claudeDir, projectDir, writeJson } from "../src/transcript/locate.js";
import { App } from "../src/tui/App.js";
import type { Layout } from "../src/tui/layout.js";
import { ProgressProvider } from "../src/tui/ProgressDialog.js";
import { renderInk, until } from "./helpers/ink.js";

const spawned: { cmd: string; args: string[] }[] = [];
const real = { ...proc };
beforeAll(() => {
  proc.spawn = ((cmd: string, args: string[]) => {
    spawned.push({ cmd, args });
    return { unref: () => {} };
  }) as never;
});
afterAll(() => {
  Object.assign(proc, real);
});

const saved = { ...process.env };
beforeEach(() => {
  spawned.length = 0;
  for (const v of ["TMUX", "TMUX_PANE", "WT_SESSION", "WT_PROFILE_ID"]) delete process.env[v];
  process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), "cco-viewers-"));
});
afterEach(() => {
  process.env = { ...saved };
  rmSync(sessionViewersDir(), { recursive: true, force: true });
  rmSync(rcViewerStartFile(), { force: true });
});

/** A registration as `registerSessionViewer` writes it, for process `pid`. */
function registered(pid: number, info: Partial<SessionViewerInfo>) {
  mkdirSync(sessionViewersDir(), { recursive: true });
  writeJson(join(sessionViewersDir(), `${pid}.json`), { pid, started: Date.now(), ...info });
}
/** A pid no process has. */
const DEAD = 2 ** 30;

describe("the session viewers' registrations", () => {
  it("lists the running ones, ignoring dead ones until they are cleaned up", () => {
    registered(process.pid, { sessionId: "s1", configDir: claudeDir(), window: "cco-view-1" });
    registered(DEAD, { sessionId: "s1" });
    writeFileSync(join(sessionViewersDir(), "junk.json"), "not json");
    expect(runningSessionViewers().map((o) => o.pid)).toEqual([process.pid]);
    expect(removeStaleSessionViewers()).toBe(2);
    expect(runningSessionViewers()).toHaveLength(1);
  });

  it("matches a session along its chain and in its config folder, and a remote one by its id", () => {
    const all: SessionViewerInfo[] = [
      { pid: 1, sessionId: "old", configDir: "/c/a", started: 1 },
      { pid: 2, sessionId: "new", configDir: "/c/b", started: 2 },
      { pid: 3, remoteId: "cse_1", started: 3 },
    ];
    expect(viewersOf(all, { ids: ["new", "old"], configDir: "/c/a" }).map((o) => o.pid)).toEqual([1]);
    expect(viewersOf(all, { ids: ["new"], configDir: "/c/b" }).map((o) => o.pid)).toEqual([2]);
    expect(viewersOf(all, { remoteId: "cse_1" }).map((o) => o.pid)).toEqual([3]);
  });
});

describe("opening the Remote Control Viewer", () => {
  it("opens it in its own window, brings the one that runs to the front, and leaves it to the command without a terminal", () => {
    process.env.WT_SESSION = "x";
    expect(openRcViewer()).toBe("opened the Remote Control Viewer in a new window");
    expect(spawned[0]).toEqual({
      cmd: "wt",
      args: ["-w", RC_VIEWER_WINDOW, "new-tab", "--title", "cco rc-viewer", process.execPath, expect.stringMatching(/cli\.js$/), "rc-viewer", "--config-dir", claudeDir(), "--window", RC_VIEWER_WINDOW],
    });
    expect(openRcViewer({ pid: 7, window: RC_VIEWER_WINDOW })).toBe("brought the Remote Control Viewer to the front");
    expect(spawned[1]).toEqual({ cmd: "wt", args: ["-w", RC_VIEWER_WINDOW, "focus-tab", "-t", "0"] });
    expect(openRcViewer({ pid: 7 })).toBe("the Remote Control Viewer runs already (pid 7), in a terminal of its own");
    // The one it started is starting still: no second one.
    expect(openRcViewer()).toBe("the Remote Control Viewer is starting");
    rmSync(rcViewerStartFile(), { force: true });
    delete process.env.WT_SESSION;
    expect(openRcViewer()).toBeUndefined();
  });
});

describe("opening a session viewer", () => {
  it("opens a window of its own each time in Windows Terminal, and brings one to the front", () => {
    process.env.WT_SESSION = "x";
    expect(openSessionViewer({ sessionId: "s1", cwd: "W:\\repo" }, "👁 orders", "cco-view-ab")).toBe("opened in a new window");
    expect(spawned[0]).toEqual({
      cmd: "wt",
      args: ["-w", "cco-view-ab", "new-tab", "--title", "👁 orders", process.execPath, expect.stringMatching(/cli\.js$/), "watch", "--session", "s1", "--cwd", "W:\\repo", "--config-dir", claudeDir(), "--window", "cco-view-ab"],
    });
    openSessionViewer({ remoteId: "cse_1" }, "👁 ◈ x", "cco-view-cd");
    expect(spawned[1]!.args).toEqual(expect.arrayContaining(["watch", "--remote", "cse_1", "--window", "cco-view-cd"]));
    expect(focusSessionViewer("cco-view-ab")).toBe(true);
    expect(spawned[2]).toEqual({ cmd: "wt", args: ["-w", "cco-view-ab", "focus-tab", "-t", "0"] });
  });

  it("opens a tmux window, and without a terminal leaves it to the command", () => {
    process.env.TMUX = "/tmp/tmux";
    openSessionViewer({ sessionId: "s1", cwd: "/repo" }, "x", "cco-view-ab");
    expect(spawned[0]!.args.slice(0, 3)).toEqual(["new-window", "-n", "cco-view-ab"]);
    expect(spawned[0]!.args[3]).toContain("'watch' '--session' 's1'");
    delete process.env.TMUX;
    expect(openSessionViewer({ sessionId: "s1", cwd: "/repo" }, "x", "w")).toBeUndefined();
    expect(focusSessionViewer("w")).toBe(false);
    expect(viewerCommand({ sessionId: "s1", cwd: "C:\\My Repo" }, "win32")).toBe('cco watch --session s1 --cwd "C:\\My Repo"');
    expect(viewerCommand({ sessionId: "s1", cwd: "/repo", configDir: "/home/x/.claude-work" }, "linux")).toBe("cco watch --session s1 --cwd /repo --config-dir /home/x/.claude-work");
  });
});

describe("a viewer of one session", () => {
  const layout: Layout = { columns: 110, rows: 24, listWidth: 40, previewWidth: 67, bodyHeight: 20 };
  const cwd = join(tmpdir(), "cco-observed-project");
  beforeEach(() => setSessionViewer(true));
  afterEach(() => setSessionViewer(false));

  const write = (lines: object[]) => {
    mkdirSync(projectDir(cwd), { recursive: true });
    writeFileSync(join(projectDir(cwd), "s1.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  };
  const prompt = { type: "user", uuid: "u1", timestamp: new Date().toISOString(), cwd, message: { role: "user", content: "watch me work" } };
  const titled = { type: "custom-title", customTitle: "Orders", sessionId: "s1" };

  it("shows the session's chat and its settings only, with its title, and has no keys to move or restart", async () => {
    write([prompt, titled]);
    const app = renderInk(<App cwd={cwd} sessionId="s1" initialMode="chat" />, layout, {
      wrap: (e) => <ProgressProvider layout={layout}>{e}</ProgressProvider>,
    });
    await until(() => app.frame().includes("watch me work"));
    const top = app.frame().split("\n")[0]!;
    expect(top).not.toContain("observing");
    expect(top).toContain("Orders");
    expect(top).toContain(" 1 Chat ");
    expect(top).toContain(" 6 Settings ");
    expect(top).not.toContain("Sessions");
    // A session that runs nowhere: no "Claude is working" for its unfinished turn.
    expect(app.frame()).not.toContain("Claude is working");
    await app.press("i");
    await until(() => app.frame().includes("reload this view"));
    expect(app.frame()).not.toContain("restart the viewer");
    expect(app.frame()).not.toContain("move: right");
    app.unmount();
  });

  it("shows Claude working while the session runs in a Claude Code", async () => {
    write([prompt]);
    mkdirSync(join(claudeDir(), "sessions"), { recursive: true });
    writeFileSync(join(claudeDir(), "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "s1", status: "busy" }));
    const app = renderInk(<App cwd={cwd} sessionId="s1" initialMode="chat" />, layout, {
      wrap: (e) => <ProgressProvider layout={layout}>{e}</ProgressProvider>,
    });
    await until(() => app.frame().includes("Claude is working"));
    app.unmount();
  });

  it("selects the turn before or after with Ctrl+↑↓ while the prompt line has the keys", async () => {
    process.env.TMUX = "/tmp/tmux";
    const ts = new Date().toISOString();
    const answer = (n: string, text: string) => ({ type: "assistant", uuid: `a${n}`, timestamp: ts, cwd, message: { id: `m${n}`, role: "assistant", content: [{ type: "text", text }], stop_reason: "end_turn" } });
    write([prompt, answer("1", "answer one"), { ...prompt, uuid: "u2", message: { role: "user", content: "go on" } }, answer("2", "went on")]);
    mkdirSync(join(claudeDir(), "sessions"), { recursive: true });
    writeFileSync(join(claudeDir(), "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "s1", status: "idle" }));
    const app = renderInk(<App cwd={cwd} sessionId="s1" initialMode="chat" />, layout, {
      wrap: (e) => <ProgressProvider layout={layout}>{e}</ProgressProvider>,
    });
    await until(() => app.frame().includes("went on"));
    await app.press("\t");
    await until(() => app.frame().includes("^J new line"));
    expect(app.frame()).toContain("^↑↓ turn  Alt↑↓ scroll");
    // One session only: nothing to switch to, and Shift+↑ does nothing.
    expect(app.frame()).not.toContain("⇧↑↓ session");
    await app.press("\u001b[1;2A");
    await app.press("\u001b[1;5A");
    await until(() => app.frame().includes("answer one"));
    expect(app.frame()).not.toContain("went on");
    expect(app.frame()).toContain("^J new line");
    await app.press("\u001b[1;5B");
    await until(() => app.frame().includes("went on"));
    // Back in the chat: Ctrl+↑ selects the turn before there too, like ↑.
    await app.press("\t");
    await until(() => !app.frame().includes("^J new line"));
    await app.press("\u001b[1;5A");
    await until(() => app.frame().includes("answer one"));
    app.unmount();
  });

  it("keeps the keys in a locked prompt line from the start, and Alt+L or l unlocks and locks it", async () => {
    process.env.TMUX = "/tmp/tmux";
    write([prompt, { type: "assistant", uuid: "a1", timestamp: new Date().toISOString(), cwd, message: { id: "m1", role: "assistant", content: [{ type: "text", text: "answer one" }], stop_reason: "end_turn" } }]);
    mkdirSync(join(claudeDir(), "sessions"), { recursive: true });
    writeFileSync(join(claudeDir(), "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "s1", status: "idle" }));
    updateSettings({ promptLock: true });
    const app = renderInk(<App cwd={cwd} sessionId="s1" initialMode="chat" />, layout, {
      wrap: (e) => <ProgressProvider layout={layout}>{e}</ProgressProvider>,
    });
    await until(() => app.frame().includes("answer one") && app.frame().includes("^J new line"));
    expect(app.frame()).toContain("─ 🔒 ─");
    expect(app.frame()).toContain("Alt+l lock");
    // Tab does not leave the locked line.
    await app.press("\t");
    expect(app.frame()).toContain("^J new line");
    // A click on a tab switches the view all the same; back in the chat the line has the keys.
    await app.click(app.frame().split("\n")[0]!.indexOf("Settings") + 1, 1);
    await until(() => !app.frame().includes("answer one"));
    expect(app.frame()).not.toContain("answer one");
    await app.press("\t");
    await until(() => app.frame().includes("answer one") && app.frame().includes("^J new line"));
    expect(app.frame()).toContain("^J new line");
    // Alt+L unlocks it (the keys stay until Tab), l in the chat locks it again.
    await app.press("\u001bl");
    await until(() => !app.frame().includes("🔒"));
    await app.press("\t");
    await until(() => !app.frame().includes("^J new line"));
    await app.press("l");
    await until(() => app.frame().includes("🔒") && app.frame().includes("^J new line"));
    app.unmount();
    updateSettings({ promptLock: false });
  });

  it("gives the chat's keys with Alt and its filter with Ctrl+F from the prompt line, which gets the keys back", async () => {
    process.env.TMUX = "/tmp/tmux";
    const ts = new Date().toISOString();
    write([prompt, { type: "assistant", uuid: "a1", timestamp: ts, cwd, message: { id: "m1", role: "assistant", content: [{ type: "text", text: "answer one" }], stop_reason: "end_turn" } }]);
    mkdirSync(join(claudeDir(), "sessions"), { recursive: true });
    writeFileSync(join(claudeDir(), "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "s1", status: "idle" }));
    const app = renderInk(<App cwd={cwd} sessionId="s1" initialMode="chat" />, layout, {
      wrap: (e) => <ProgressProvider layout={layout}>{e}</ProgressProvider>,
    });
    await until(() => app.frame().includes("answer one"));
    const tools = readSettings().showTools;
    await app.press("\t");
    await until(() => app.frame().includes("^J new line"));
    await app.press("ab");
    // Alt+t: the chat's tools; Alt+x and Alt+1 type nothing.
    await app.press("\u001bt");
    await expect.poll(() => readSettings().showTools).not.toBe(tools);
    await app.press("\u001bx");
    await app.press("\u001b1");
    await app.press("c");
    await until(() => app.frame().includes("abc"));
    // Ctrl+F: the filter has the keys while open, then the line again.
    await app.press("\u0006");
    await until(() => app.frame().includes("Filter"));
    await app.press("zq");
    await app.press("\u001b");
    await until(() => !app.frame().includes("Filter"));
    await app.press("d");
    await until(() => app.frame().includes("abcd"));
    expect(app.frame()).not.toContain("zq");
    expect(app.frame()).toContain("^J new line");
    updateSettings({ showTools: tools });
    app.unmount();
  });
});
