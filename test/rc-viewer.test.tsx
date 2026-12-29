import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { renderInk, tick, until } from "./helpers/ink.js";
import { stripVTControlCharacters } from "node:util";
import { TIMING } from "../src/timing.js";
import { formatAge, pendingText, rcViewerEntries, rcViewerState, nextWaiting, runningStandIn, updateFresh, type FreshIdle, type RcViewerEntry, type SeenStates } from "../src/rcViewer/state.js";
import { claimRcViewer, runningRcViewer, rcViewerFile, rcViewerStartFile } from "../src/rcViewer/registry.js";
import { forgetOpens } from "../src/openGuard.js";
import { MouseContext } from "../src/tui/mouse.js";
import { openRcViewer } from "../src/open.js";
import { DEFAULT_SETTINGS, defaultSettings, isViewShown, RC_VIEWER_KEYS, rcViewerCutoff, rcViewerReadSince, rcViewerSettingsFile, readMainSettings, readSettings, setOwnSettings, updateSettings } from "../src/settings.js";
import { claudeDir, projectDir } from "../src/transcript/locate.js";
import type { SessionSummary } from "../src/transcript/sessions.js";
import type { RunningSession } from "../src/transcript/trash.js";
import { RcViewerApp } from "../src/tui/RcViewerApp.js";
import { matchesRequest } from "../src/tui/RcViewerView.js";
import { rcViewerOptions, type RcViewerSituation } from "../src/rcViewer/actions.js";
import { rcViewerRowLabel, SessionsView } from "../src/tui/SessionsView.js";
import { proc } from "../src/proc.js";
import { remote, UPLOAD_SCOPE } from "../src/remote/api.js";
import { readDraft, saveDraft } from "../src/promptDraft.js";
import { SESSIONS_SCOPE } from "../src/remote/credentials.js";
import { readRcViewerRequest } from "../src/rcViewer/registry.js";
import { rcViewerLayout } from "../src/tui/layout.js";
import { RC_VIEWER_RESET_ACTIONS, RC_VIEWER_ROWS, settingsEntries } from "../src/tui/SettingsView.js";
import type { Update } from "../src/tui/useUpdate.js";

const NOW = Date.parse("2026-10-16T12:00:00Z");
const DAY_START = Date.parse("2026-10-16T00:00:00Z");
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
const summary = (id: string, minutesAgo: number, extra: Partial<SessionSummary> = {}): SessionSummary => ({
  id,
  path: `/p/${id}.jsonl`,
  prompts: [{ text: `work ${id}` }],
  plans: [],
  files: [],
  modified: at(minutesAgo),
  ...extra,
});
const run = (activity?: RunningSession["activity"]): RunningSession => ({ pid: 1, activity });

describe("Remote Control Viewer state", () => {
  it("tells waiting, working, idle and ended apart, for this machine's sessions and remote ones", () => {
    expect(rcViewerState(summary("a", 1), run("waiting"))).toBe("waiting");
    expect(rcViewerState(summary("a", 1), run("busy"))).toBe("busy");
    expect(rcViewerState(summary("a", 1), run("idle"))).toBe("idle");
    // Before Claude Code wrote a status, a running session counts as idle.
    expect(rcViewerState(summary("a", 1), run())).toBe("idle");
    expect(rcViewerState(summary("a", 1))).toBe("ended");
    const remote = (workerStatus: string, connectionStatus = "connected") => summary("r", 1, { remote: { loaded: false, workerStatus, connectionStatus } });
    expect(rcViewerState(remote("requires_action"))).toBe("waiting");
    expect(rcViewerState(remote("running"))).toBe("busy");
    expect(rcViewerState(remote("idle"))).toBe("idle");
    expect(rcViewerState(remote("idle", "disconnected"))).toBe("ended");
  });

  it("lists what runs and what ran today, waiting first (the longest waiting on top), the others newest first", () => {
    const sessions = [
      summary("old", 60 * 24),
      summary("ended", 30),
      summary("idle-old", 50),
      summary("idle-new", 5),
      summary("busy", 40),
      summary("wait-new", 2),
      summary("wait-old", 20),
      summary("running-yesterday", 60 * 30),
    ];
    const running = new Map([
      ["idle-old", run("idle")],
      ["idle-new", run("idle")],
      ["busy", run("busy")],
      ["wait-new", run("waiting")],
      ["wait-old", run("waiting")],
      ["running-yesterday", run("idle")],
    ]);
    const seen: SeenStates = new Map();
    const entries = rcViewerEntries(sessions, running, (s) => s.id, seen, NOW, DAY_START);
    expect(entries.map((e) => `${e.state}:${e.key}`)).toEqual([
      "waiting:wait-old",
      "waiting:wait-new",
      "busy:busy",
      "idle:idle-new",
      "idle:idle-old",
      "idle:running-yesterday",
      "ended:ended",
    ]);
    // First seen: since its last write.
    expect(entries.find((e) => e.key === "wait-old")!.since).toBe(NOW - 20 * 60_000);
  });

  it("reaches back as far as its range says: today and the days from midnight, the 24 hours rolling", () => {
    const now = new Date(2026, 9, 16, 0, 30).getTime();
    const midnight = (daysBack: number) => new Date(2026, 9, 16 - daysBack).getTime();
    expect(rcViewerCutoff("today", now)).toBe(midnight(0));
    expect(rcViewerCutoff("24h", now)).toBe(now - 24 * 3600_000);
    expect(rcViewerCutoff("3d", now)).toBe(midnight(2));
    expect(rcViewerCutoff("7d", now)).toBe(midnight(6));
    expect(rcViewerCutoff("30d", now)).toBe(midnight(29));
    // The read starts at a midnight, so it moves once a day; the rolling 24 hours read yesterday's too.
    expect(rcViewerReadSince("24h", now)).toBe(midnight(1));
    expect(rcViewerReadSince("7d", now)).toBe(midnight(6));
    // Half an hour after midnight yesterday evening's session is gone with today, but not with the 24 hours.
    const yesterday = [summary("evening", 60)];
    expect(rcViewerEntries(yesterday, new Map(), (s) => s.id, new Map(), NOW, NOW - 30 * 60_000)).toEqual([]);
    expect(rcViewerEntries(yesterday, new Map(), (s) => s.id, new Map(), NOW, NOW - 24 * 3600_000).map((e) => e.key)).toEqual(["evening"]);
  });

  it("keeps since when a session is in its state, and starts anew when it changes", () => {
    const seen: SeenStates = new Map();
    const sessions = [summary("a", 10)];
    rcViewerEntries(sessions, new Map([["a", run("busy")]]), (s) => s.id, seen, NOW, DAY_START);
    const later = NOW + 60_000;
    expect(rcViewerEntries(sessions, new Map([["a", run("busy")]]), (s) => s.id, seen, later, DAY_START)[0]!.since).toBe(NOW - 10 * 60_000);
    expect(rcViewerEntries(sessions, new Map([["a", run("waiting")]]), (s) => s.id, seen, later, DAY_START)[0]!.since).toBe(later);
    // One no longer listed is forgotten.
    rcViewerEntries([], new Map(), (s) => s.id, seen, later, DAY_START);
    expect(seen.size).toBe(0);
  });

  it("stands in for a running session that was not read, names short ages and finds the next one waiting", () => {
    expect(runningStandIn("x", { pid: 2, name: "fix the build", cwd: "/w" }, "/p/x.jsonl", "/acc")).toMatchObject({ id: "x", name: "fix the build", cwd: "/w", account: "/acc", prompts: [] });
    expect([formatAge(5_000), formatAge(3 * 60_000), formatAge(2 * 3600_000), formatAge(50 * 3600_000)]).toEqual(["5s", "3m", "2h", "2d"]);
    const entries = rcViewerEntries(
      [summary("w1", 9), summary("b", 1), summary("w2", 5)],
      new Map([["w1", run("waiting")], ["b", run("busy")], ["w2", run("waiting")]]),
      (s) => s.id,
      new Map(),
      NOW,
      DAY_START,
    );
    expect(nextWaiting(entries, 0)).toBe(1);
    expect(nextWaiting(entries, 1)).toBe(0);
    expect(nextWaiting(entries.slice(2), 0)).toBeUndefined();
  });

  it("puts an idle session waiting for a background shell or a wakeup in Pending, after the working ones", () => {
    const shell: RunningSession = { pid: 1, activity: "idle", shell: true };
    const started = NOW - 60 * 60_000;
    const wakeup = (inMinutes: number, setMinutesAgo = 5) => ({ wakeup: { at: NOW + inMinutes * 60_000, set: NOW - setMinutesAgo * 60_000 } });
    expect(rcViewerState(summary("a", 1), shell)).toBe("pending");
    expect(rcViewerState(summary("a", 1, wakeup(10)), { ...run("idle"), started })).toBe("pending");
    // Waiting for the user and working come first; a wakeup set by a Claude Code that ended died with it.
    expect(rcViewerState(summary("a", 1, wakeup(10)), { ...run("waiting"), shell: true })).toBe("waiting");
    expect(rcViewerState(summary("a", 1, wakeup(10)), run("busy"))).toBe("busy");
    expect(rcViewerState(summary("a", 1, wakeup(10, 90)), { ...run("idle"), started })).toBe("idle");
    expect(rcViewerState(summary("a", 1, wakeup(10)))).toBe("ended");

    const sessions = [summary("idle", 1), summary("sh-old", 30), summary("sh-new", 3), summary("wake-late", 2, wakeup(30)), summary("wake-soon", 20, wakeup(5)), summary("busy", 9)];
    const running = new Map<string, RunningSession>([
      ["idle", run("idle")],
      ["sh-old", shell],
      ["sh-new", shell],
      ["wake-late", { ...run("idle"), started }],
      ["wake-soon", { ...shell, started }],
      ["busy", run("busy")],
    ]);
    const entries = rcViewerEntries(sessions, running, (s) => s.id, new Map(), NOW, DAY_START);
    // The wakeup due first on top, then those waiting for a shell, newest first.
    expect(entries.map((e) => `${e.state}:${e.key}`)).toEqual(["busy:busy", "pending:wake-soon", "pending:wake-late", "pending:sh-new", "pending:sh-old", "idle:idle"]);
    const time = (ms: number) => `${String(new Date(ms).getHours()).padStart(2, "0")}:${String(new Date(ms).getMinutes()).padStart(2, "0")}`;
    expect(entries.slice(1, 4).map((e) => pendingText(e, NOW))).toEqual([time(NOW + 5 * 60_000), time(NOW + 30 * 60_000), "sh"]);
    // Due and not fired yet.
    expect(pendingText(entries[1]!, NOW + 6 * 60_000)).toBe(`! ${time(NOW + 5 * 60_000)}`);
  });
});

describe("asking the Remote Control Viewer for a session", () => {
  it("finds a session of this machine by an id of its chain in its config folder, a remote one by its id", () => {
    const local = summary("new", 1, { continues: ["old"] });
    expect(matchesRequest(local, { id: "old", configDir: claudeDir() })).toBe(true);
    expect(matchesRequest(local, { id: "new", configDir: "/elsewhere" })).toBe(false);
    expect(matchesRequest({ ...local, account: "/elsewhere" }, { id: "new", configDir: "/elsewhere" })).toBe(true);
    const remote = summary("cse_1", 1, { remote: { loaded: false } });
    expect(matchesRequest(remote, { id: "cse_1", remote: true })).toBe(true);
    expect(matchesRequest(local, { id: "new", remote: true })).toBe(false);
  });

  it("names in the Sessions row whether it runs and how many wait", () => {
    expect(rcViewerRowLabel(0)).toBe("⊞ Remote Control Viewer");
    expect(rcViewerRowLabel(2)).toBe("⊞ Remote Control Viewer · ⚠2 waiting");
  });
});

describe("Remote Control Viewer layout", () => {
  it("gives the sessions their column and the turns and chat what is left, after a border", () => {
    const { layout, aside } = rcViewerLayout(150, 30, "normal", "narrow");
    expect(aside).toBe(40);
    expect(layout.columns).toBe(150);
    expect(layout.listWidth + 3 + layout.previewWidth).toBe(150 - 42);
    expect(rcViewerLayout(150, 30, "hidden", "narrow").aside).toBe(0);
    expect(rcViewerLayout(150, 30, "full", "narrow").aside).toBe(150);
  });
});

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), "cco-rc-viewer-"));
});
afterEach(() => {
  setOwnSettings(undefined);
  process.env.CLAUDE_CONFIG_DIR = saved;
});

describe("the Remote Control Viewer's settings", () => {
  it("are its own, taken from the project's viewer at the first start", () => {
    updateSettings({ showTools: "full", remoteApi: true });
    setOwnSettings("rcViewer");
    expect(readSettings()).toMatchObject({ showTools: "full", remoteApi: true, rcViewerSessionsWidth: "normal" });
    updateSettings({ showTools: "off", rcViewerTurnsWidth: "wide", remoteControl: true });
    const own = JSON.parse(readFileSync(rcViewerSettingsFile(), "utf8"));
    expect(own).toMatchObject({ showTools: "off", rcViewerTurnsWidth: "wide" });
    expect(own).not.toHaveProperty("remoteControl");
    expect(readMainSettings()).toMatchObject({ showTools: "full", remoteControl: true, rcViewerTurnsWidth: DEFAULT_SETTINGS.rcViewerTurnsWidth });
    // Only its three views, whatever the project's viewer hides.
    updateSettings({ viewSessions: false });
    expect(isViewShown(readSettings(), "git")).toBe(false);
    expect(isViewShown(readSettings(), "chat")).toBe(true);
    expect(isViewShown(readSettings(), "sessions")).toBe(true);
  });

  it("keep what its Sessions view lists apart, every project at first, also where an older version wrote its file", () => {
    updateSettings({ sessionsRange: "30d", sessionsFolders: "this", pinnedSessions: false });
    // An older version's file, without the Sessions settings: they come from the project's viewer, the folders its own.
    mkdirSync(dirname(rcViewerSettingsFile()), { recursive: true });
    writeFileSync(rcViewerSettingsFile(), JSON.stringify({ showTools: "full" }));
    setOwnSettings("rcViewer");
    expect(readSettings()).toMatchObject({ showTools: "full", sessionsFolders: "all", sessionsRange: "30d", pinnedSessions: false });
    expect(defaultSettings().sessionsFolders).toBe("all");
    updateSettings({ sessionsRange: "today", sessionsFolders: "other" });
    expect(readSettings()).toMatchObject({ sessionsRange: "today", sessionsFolders: "other" });
    expect(readMainSettings()).toMatchObject({ sessionsRange: "30d", sessionsFolders: "this" });
    // Its first start writes every project too.
    rmSync(rcViewerSettingsFile());
    expect(readSettings().sessionsFolders).toBe("all");
    expect(JSON.parse(readFileSync(rcViewerSettingsFile(), "utf8"))).toMatchObject({ sessionsFolders: "all", sessionsRange: "30d" });
  });

  it("lists only its own settings, its widths among them, and its two resets", () => {
    setOwnSettings("rcViewer");
    const update = { state: { kind: "none" }, releases: [] } as unknown as Update;
    const entries = settingsEntries(update, undefined, true);
    const keys = entries.flatMap((e) => ("key" in e ? [e.key] : []));
    expect(keys.sort()).toEqual([...RC_VIEWER_KEYS].sort());
    expect(RC_VIEWER_ROWS.every((r) => keys.includes(r.key))).toBe(true);
    expect(entries.filter((e) => "id" in e)).toEqual(RC_VIEWER_RESET_ACTIONS);
  });
});

describe("Remote Control Viewer registration", () => {
  afterAll(() => rmSync(rcViewerFile(), { force: true }));

  it("records the running Remote Control Viewer, one per machine", () => {
    expect(runningRcViewer()).toBeUndefined();
    claimRcViewer({ configDir: claudeDir() });
    expect(runningRcViewer()).toMatchObject({ pid: process.pid });
  });

  it("ignores a registration not touched for long, whose pid another program got", () => {
    // The parent process lives, as the program would that got the pid of a killed Remote Control Viewer.
    mkdirSync(dirname(rcViewerFile()), { recursive: true });
    writeFileSync(rcViewerFile(), JSON.stringify({ pid: process.ppid, started: Date.now() - 3_600_000 }));
    expect(runningRcViewer()).toMatchObject({ pid: process.ppid });
    const old = new Date(Date.now() - 3_600_000);
    utimesSync(rcViewerFile(), old, old);
    expect(runningRcViewer()).toBeUndefined();
  });
});

describe("the Remote Control Viewer's three columns", () => {
  const size = { columns: 140, rows: 24 };
  let cwd: string;
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "cco-rc-viewer-project-"));
    mkdirSync(projectDir(cwd), { recursive: true });
    setOwnSettings("rcViewer");
  });

  /** A session whose prompt was `minutes` ago, with Claude's answer. */
  function session(id: string, title: string, minutes: number, answer: string) {
    const ts = new Date(Date.now() - minutes * 60_000).toISOString();
    const file = join(projectDir(cwd), `${id}.jsonl`);
    writeFileSync(
      file,
      [
        { type: "user", uuid: `${id}-u`, timestamp: ts, cwd, message: { role: "user", content: `prompt of ${title}` } },
        { type: "assistant", uuid: `${id}-a`, timestamp: ts, cwd, message: { id: `${id}-m`, role: "assistant", content: [{ type: "text", text: answer }], stop_reason: "end_turn" } },
        { type: "custom-title", customTitle: title, sessionId: id },
      ]
        .map((e) => JSON.stringify(e))
        .join("\n") + "\n",
    );
    return file;
  }

  /** Registers `id` as run by a Claude Code (this process, so it counts as alive) with `status`. */
  function running(id: string, status: string, pid = process.pid) {
    mkdirSync(join(claudeDir(), "sessions"), { recursive: true });
    writeFileSync(join(claudeDir(), "sessions", `${pid}.json`), JSON.stringify({ pid, sessionId: id, status, cwd }));
  }

  it("groups the sessions by what they need, shows the selected one's turns and chat, and moves the keys between the columns", async () => {
    session("s-ended", "finished work", 30, "All done here.");
    session("s-wait", "needs an answer", 10, "Shall I go on?");
    const long = session("s-long", `a long title ${"that goes on ".repeat(8)}to its end`, 40, "Long answer.");
    utimesSync(long, new Date(Date.now() - 40 * 60_000), new Date(Date.now() - 40 * 60_000));
    const old = session("s-old", "yesterday's work", 60 * 30, "Old answer.");
    utimesSync(old, new Date(Date.now() - 30 * 3600_000), new Date(Date.now() - 30 * 3600_000));
    running("s-wait", "waiting");
    const view = renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} />, size);
    // Waits for the rows, not the chat: until its transcript is read, the running session stands in under its id.
    await until(() => view.frame().includes("cco-rc-view… needs an answer") && view.frame().includes("finished work"));
    const frame = view.frame();
    const rows = frame.split("\n");
    const waitingRow = rows.findIndex((l) => l.includes("── Waiting"));
    const endedRow = rows.findIndex((l) => l.includes("── Ended"));
    expect(waitingRow).toBeGreaterThan(0);
    expect(endedRow).toBeGreaterThan(waitingRow);
    // Its ⚠ blinks: in the off phase a space stands in its place.
    // The folder first (cut to 12 columns), then the title; the age right-aligned at the column's border.
    expect(rows[waitingRow + 1]).toMatch(/[⚠ ] cco-rc-view… needs an answer +\d+[smhd]│/);
    expect(rows[endedRow + 1]).toMatch(/∅ cco-rc-view… finished work +\d+[smhd]│/);
    const ageEnd = (row: string) => row.search(/[smhd]│/);
    expect(ageEnd(rows[waitingRow + 1]!)).toBe(ageEnd(rows[endedRow + 1]!));
    // A title too long for the column is cut before the age, the folder stays.
    const longRow = rows.find((l) => l.includes("a long title"))!;
    expect(longRow).toMatch(/∅ cco-rc-view… a long title .*… +\d+[smhd]│/);
    expect(ageEnd(longRow)).toBe(ageEnd(rows[endedRow + 1]!));
    expect(frame).not.toContain("yesterday's work");
    expect(frame).toContain("1 Remote Control");
    expect(frame).toContain("⚠ 1 waiting");
    // The waiting session is selected first: its turn and Claude's answer show beside it.
    await until(() => view.frame().includes("Shall I go on?"));
    expect(view.frame()).toContain("prompt of needs an answer");
    expect(view.frame()).toContain("←→ sessions");

    // ↓ selects the ended session; its chat follows.
    await view.press("\u001b[B");
    await until(() => view.frame().includes("All done here."));
    expect(view.frame()).toContain("All done here.");
    // → moves the keys to its turns, → again to the chat.
    await view.press("\u001b[C");
    await until(() => view.frame().includes("←→ turns"));
    expect(view.frame()).toContain("←→ turns");
    await view.press("\u001b[C");
    await until(() => view.frame().includes("←→ chat"));
    expect(view.frame()).toContain("↑↓ scroll");
    // n goes back to the session waiting for the user, in the sessions column.
    await view.press("n");
    await until(() => view.frame().includes("Shall I go on?"));
    expect(view.frame()).toContain("←→ sessions");
    view.unmount();
    rmSync(join(claudeDir(), "sessions"), { recursive: true, force: true });
  });

  it("lists sessions waiting for a background shell or a wakeup under Pending, with ◔ and what they wait for in the age's place", async () => {
    session("s-shell", "watching the build", 10, "I'll watch it.");
    const wake = session("s-wake", "looping", 5, "Back in a while.");
    const at = Date.now() + 20 * 60_000;
    const set = new Date(Date.now() - 4 * 60_000).toISOString();
    appendFileSync(
      wake,
      [
        { type: "assistant", uuid: "w-a", timestamp: set, cwd, message: { id: "w-m", role: "assistant", content: [{ type: "tool_use", id: "w1", name: "ScheduleWakeup", input: { delaySeconds: 1200, prompt: "go on" } }] } },
        { type: "user", uuid: "w-r", timestamp: set, cwd, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "w1", content: "Next wakeup scheduled" }] }, toolUseResult: { scheduledFor: at } },
      ]
        .map((e) => JSON.stringify(e))
        .join("\n") + "\n",
    );
    running("s-shell", "shell");
    mkdirSync(join(claudeDir(), "sessions"), { recursive: true });
    writeFileSync(join(claudeDir(), "sessions", `${process.ppid}.json`), JSON.stringify({ pid: process.ppid, sessionId: "s-wake", status: "idle", cwd, startedAt: Date.now() - 3600_000 }));
    const view = renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} />, size);
    await until(() => view.frame().includes("── Pending") && view.frame().includes("looping") && view.frame().includes("watching the build"));
    const rows = view.frame().split("\n");
    const pendingRow = rows.findIndex((l) => l.includes("── Pending"));
    const time = `${String(new Date(at).getHours()).padStart(2, "0")}:${String(new Date(at).getMinutes()).padStart(2, "0")}`;
    expect(rows[pendingRow + 1]).toMatch(new RegExp(`◔ cco-rc-view… looping +${time}│`));
    expect(rows[pendingRow + 2]).toMatch(/◔ cco-rc-view… watching the build +sh│/);
    view.unmount();
    rmSync(join(claudeDir(), "sessions"), { recursive: true, force: true });
  });

  it("lists the ended sessions of its range and names it in the Ended heading", async () => {
    session("s-today", "today's work", 30, "Done today.");
    const old = session("s-old", "yesterday's work", 60 * 30, "Old answer.");
    utimesSync(old, new Date(Date.now() - 30 * 3600_000), new Date(Date.now() - 30 * 3600_000));
    updateSettings({ rcViewerRange: "3d" });
    try {
      const view = renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} />, size);
      await until(() => view.frame().includes("yesterday's work") && view.frame().includes("today's work"));
      expect(view.frame()).toContain("── Ended · 3 days");
      expect(view.frame()).toContain("2 in 3 days");
      // Back to today: yesterday's session goes, the heading says no range.
      updateSettings({ rcViewerRange: "today" });
      await until(() => !view.frame().includes("yesterday's work"));
      expect(view.frame()).toMatch(/── Ended(?! ·)/);
      expect(view.frame()).toContain("1 today");
      view.unmount();
    } finally {
      updateSettings({ rcViewerRange: "today" });
    }
  });

  it("has a Sessions view (2) of every project, and shows a session there from Remote Control and back", async () => {
    // Written in the same millisecond, the order would be the file system's: a's transcript is made older.
    const a = session("s-a", "first work", 30, "Answer of a.");
    utimesSync(a, new Date(Date.now() - 30 * 60_000), new Date(Date.now() - 30 * 60_000));
    session("s-b", "second work", 10, "Answer of b.");
    const view = renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} />, size);
    await until(() => view.frame().includes("Answer of b."));
    expect(view.frame()).toContain("2 Sessions");
    expect(view.frame()).toContain("4 Settings");
    // Enter on the newest: its dialog ends with Sessions' options and "Show it in Sessions" (9), after "Start a new session in this folder".
    await view.press("\r");
    await until(() => view.frame().includes("Show it in Sessions"));
    expect(view.frame()).toContain("Open its folder");
    expect(view.frame()).toContain("Import sessions…");
    expect(view.frame()).toContain("Start a new session in this folder");
    await view.press("9");
    // Sessions, of every project, with it selected and its preview beside it.
    await until(() => view.frame().includes("⊞ Remote Control") && view.frame().includes("Changed files"));
    expect(view.frame()).toContain("2 sessions · all");
    expect(view.frame()).toContain("claude --resume s-b");
    // ↓ selects the older one; k shows it in Remote Control.
    await view.press("\u001b[B");
    await until(() => view.frame().includes("claude --resume s-a"));
    await view.press("k");
    await until(() => view.frame().includes("Answer of a."));
    expect(view.frame()).toContain("←→ sessions");
    // 4: Settings, with Sessions' settings among the Remote Control Viewer's own.
    await view.press("4");
    await until(() => view.frame().includes("Reset"));
    view.unmount();
  });

  it("selects the session it was opened for, once the list has it", async () => {
    session("s-a", "first work", 30, "Answer of a.");
    session("s-b", "second work", 10, "Answer of b.");
    const view = renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} select={{ id: "s-a", configDir: claudeDir() }} />, size);
    await until(() => view.frame().includes("Answer of a."));
    expect(view.frame()).toContain("Answer of a.");
    view.unmount();
  });
});

const guard = TIMING.openGuard;

describe("opening the Remote Control Viewer from Sessions", () => {
  const spawned: { cmd: string; args: string[] }[] = [];
  const real = { ...proc };
  const env = { ...process.env };
  const size = { columns: 120, rows: 24 };
  const layout = { columns: 120, rows: 24, listWidth: 40, previewWidth: 77, bodyHeight: 20 };
  beforeAll(() => {
    proc.spawn = ((cmd: string, args: string[]) => {
      spawned.push({ cmd, args });
      return { unref: () => {}, on: () => {} };
    }) as never;
  });
  afterAll(() => Object.assign(proc, real));
  afterEach(() => {
    for (const v of ["WT_SESSION", "TMUX"]) if (env[v] === undefined) delete process.env[v];
    rmSync(rcViewerFile(), { force: true });
    rmSync(rcViewerStartFile(), { force: true });
    TIMING.openGuard = guard;
    forgetOpens();
  });

  it("reaches the Remote Control Viewer's row above the list with ↑ and opens it with Enter, and k opens it from anywhere", async () => {
    process.env.WT_SESSION = "x";
    delete process.env.TMUX;
    const cwd = mkdtempSync(join(tmpdir(), "cco-rc-viewer-sessions-"));
    mkdirSync(projectDir(cwd), { recursive: true });
    writeFileSync(join(projectDir(cwd), "s1.jsonl"), JSON.stringify({ type: "user", uuid: "u1", timestamp: new Date().toISOString(), cwd, message: { role: "user", content: "only work" } }) + "\n");
    spawned.length = 0;
    const view = renderInk(<SessionsView cwd={cwd} layout={layout} visible active />, size);
    await until(() => view.frame().includes("only work"));
    expect(view.frame().split("\n")[1]).toContain("⊞ Remote Control Viewer");
    await view.press("\u001b[A");
    await until(() => view.frame().includes("↵ Remote Control Viewer"));
    expect(view.frame()).toContain("The Remote Control Viewer: one window");
    await view.press("\r");
    await until(() => spawned.length > 0);
    expect(spawned[0]!.args).toEqual(expect.arrayContaining(["rc-viewer", "--window", "cco-rc-viewer"]));
    // ↓ goes back to the list; k opens it too, once the one started is no longer starting.
    await view.press("\u001b[B");
    await until(() => !view.frame().includes("↵ Remote Control Viewer"));
    await view.press("k");
    await until(() => view.frame().includes("the Remote Control Viewer is starting"));
    expect(spawned).toHaveLength(1);
    rmSync(rcViewerStartFile(), { force: true });
    await view.press("k");
    await until(() => spawned.length > 1);
    expect(spawned[1]!.args).toContain("rc-viewer");
    view.unmount();
  });

  it("opens one Remote Control Viewer for a double click on its row", async () => {
    process.env.WT_SESSION = "x";
    delete process.env.TMUX;
    TIMING.openGuard = 60_000;
    const cwd = mkdtempSync(join(tmpdir(), "cco-rc-viewer-double-"));
    mkdirSync(projectDir(cwd), { recursive: true });
    writeFileSync(join(projectDir(cwd), "s1.jsonl"), JSON.stringify({ type: "user", uuid: "u1", timestamp: new Date().toISOString(), cwd, message: { role: "user", content: "only work" } }) + "\n");
    spawned.length = 0;
    const view = renderInk(<SessionsView cwd={cwd} layout={layout} visible active />, size, { wrap: (e) => <MouseContext.Provider value={true}>{e}</MouseContext.Provider> });
    await until(() => view.frame().includes("only work"));
    const row = view.frame().split("\n").findIndex((l) => l.includes("Remote Control Viewer"));
    await view.click(20, row + 1);
    await view.click(20, row + 1);
    await until(() => view.frame().includes("opened the Remote Control Viewer in a new window"));
    expect(spawned.filter((s) => s.args.includes("rc-viewer"))).toHaveLength(1);
    view.unmount();
  });

  it("asks a running Remote Control Viewer to select the session, and brings it to the front", () => {
    process.env.WT_SESSION = "x";
    claimRcViewer({ window: "cco-rc-viewer" });
    spawned.length = 0;
    expect(openRcViewer(runningRcViewer(), { id: "s1", configDir: claudeDir() })).toBe("brought the Remote Control Viewer to the front");
    expect(readRcViewerRequest()).toMatchObject({ id: "s1", configDir: claudeDir() });
    expect(spawned[0]!.args).toEqual(["-w", "cco-rc-viewer", "focus-tab", "-t", "0"]);
  });
});

describe("the Remote Control Viewer's Enter dialog", () => {
  const rename = { way: "keys" as const, detail: "types /rename into its Claude Code" };
  const base: RcViewerSituation = { state: "idle", running: { pid: 1, activity: "idle" }, terminal: true, viewers: 0, command: "claude --resume s1", rename };
  const ids = (s: RcViewerSituation) => rcViewerOptions(s).options.map((o) => o.id);
  const first = (s: RcViewerSituation) => {
    const { options, initial } = rcViewerOptions(s);
    return options[initial]!.id;
  };

  it("offers to make an idle session of this machine steerable, without selecting it", () => {
    expect(ids({ ...base, canSteer: true })).toEqual(["switch", "prompt", "steer", "viewer", "folder", "rename", "export", "import", "copy", "sessions"]);
    expect(first({ ...base, canSteer: true })).toBe("prompt");
    // Only while it is idle, and only where it can be typed into.
    expect(ids({ ...base, state: "busy", canSteer: true })).not.toContain("steer");
    const blocked = rcViewerOptions({ ...base, canSteer: true, promptBlocked: "no tmux: cco cannot type into it" });
    expect(blocked.options.find((o) => o.id === "steer")?.disabled).toBe("no tmux: cco cannot type into it");
  });

  it("offers a session of this machine its terminal, a prompt and, while Claude works, stopping it", () => {
    expect(ids(base)).toEqual(["switch", "prompt", "viewer", "folder", "rename", "export", "import", "copy", "sessions"]);
    expect(first(base)).toBe("prompt");
    // Working: its terminal comes first, so a slip of Enter stops nothing.
    const busy = { ...base, state: "busy" as const, running: { pid: 1, activity: "busy" as const } };
    expect(ids(busy)).toEqual(["switch", "prompt", "interrupt", "viewer", "folder", "rename", "export", "import", "copy", "sessions"]);
    expect(first(busy)).toBe("switch");
    // Waiting: its question or permission is answered in its terminal.
    const waiting = { ...base, state: "waiting" as const, promptBlocked: "Claude waits for you in its terminal" };
    expect(first(waiting)).toBe("switch");
    expect(rcViewerOptions(waiting).options.find((o) => o.id === "prompt")?.disabled).toBe("Claude waits for you in its terminal");
    // A background session has no tab to bring to the front.
    const bg = { ...base, running: { pid: 1, activity: "idle" as const, kind: "bg" as const, jobId: "j1" } };
    expect(rcViewerOptions(bg).options[0]!.disabled).toBe("a background session has no tab: claude attach j1");
    // An idle one that cannot be typed into (no tmux) falls back to its terminal.
    expect(first({ ...base, promptBlocked: "no tmux: cco cannot type into it" })).toBe("switch");
  });

  it("continues an ended session in a new window, or views it when its folder is gone", () => {
    const ended = { ...base, state: "ended" as const, running: undefined };
    expect(ids(ended)).toEqual(["window", "viewer", "folder", "rename", "export", "import", "copy", "sessions"]);
    expect(first(ended)).toBe("window");
    expect(first({ ...ended, folderMissing: true })).toBe("viewer");
    expect(first({ ...ended, terminal: false })).toBe("viewer");
  });

  it("answers a waiting session of this machine connected to claude.ai there, its terminal next", () => {
    const pending = { requestId: "r1", toolName: "Bash", toolUseId: "t1", input: { command: "ls" }, suggestions: [], needsInteraction: true, sequence: 1 };
    const waiting = { ...base, state: "waiting" as const, bridge: { control: true, pending } };
    expect(ids(waiting)).toEqual(["answer", "switch", "prompt", "viewer", "folder", "rename", "export", "import", "copy", "sessions"]);
    expect(first(waiting)).toBe("answer");
    // Steer remote off: answered in its terminal.
    expect(first({ ...waiting, bridge: { control: false, pending } })).toBe("switch");
    // Not waiting: as any session of this machine, prompts go through claude.ai.
    const idle = rcViewerOptions({ ...base, bridge: { control: true } });
    expect(idle.options.find((o) => o.id === "prompt")?.detail).toBe("in the line below the chat, through claude.ai");
  });

  it("answers what a remote session waits for, and sends nothing while steer remote is off", () => {
    const pending = { requestId: "r1", toolName: "Bash", toolUseId: "t1", input: { command: "ls" }, suggestions: [], needsInteraction: true, sequence: 1 };
    const remote: RcViewerSituation = { state: "waiting", remote: { control: true, pending }, terminal: true, viewers: 0, command: "https://claude.ai/code/x", rename };
    expect(ids(remote)).toEqual(["answer", "prompt", "interrupt", "viewer", "rename", "copy", "sessions"]);
    expect(first(remote)).toBe("answer");
    expect(rcViewerOptions(remote).options[0]!.label).toBe("Allow or deny Bash");
    const off = { ...remote, remote: { control: false, pending } };
    expect(first(off)).toBe("viewer");
    expect(rcViewerOptions(off).options[0]!.disabled).toContain("steer remote is off");
    expect(first({ ...remote, state: "idle", remote: { control: true } })).toBe("prompt");
    expect(ids({ ...remote, state: "ended", remote: { control: true } })).toEqual(["viewer", "rename", "copy", "sessions"]);
  });

  it("ends with what Sessions offers too, and shows a session in Sessions unless its list hides it", () => {
    const accounts = { ...base, accounts: ["b@x"], folder: "~/proj" };
    expect(ids(accounts)).toEqual(["switch", "prompt", "account", "viewer", "folder", "rename", "export", "import", "copy", "sessions"]);
    const option = (s: RcViewerSituation, id: string) => rcViewerOptions(s).options.find((o) => o.id === id)!;
    expect(option(accounts, "folder").detail).toBe("~/proj");
    expect(option(accounts, "import").detail).toBe("from a cco-session-export zip into a project you choose");
    // Another account's: what works on this account's folder is greyed out.
    expect(option({ ...accounts, foreign: true }, "export").disabled).toBe("only for sessions of this account");
    expect(option(base, "sessions")).toMatchObject({ label: "Show it in Sessions", disabled: undefined });
    expect(option({ ...base, sessionsHidden: "the filter of Sessions (a) hides it" }, "sessions").disabled).toBe("the filter of Sessions (a) hides it");
  });

  it("offers renaming as renamePlan says, greyed out with its reason", () => {
    const option = (s: RcViewerSituation) => rcViewerOptions(s).options.find((o) => o.id === "rename")!;
    expect(option(base)).toMatchObject({ label: "Rename it", detail: "types /rename into its Claude Code" });
    expect(option({ ...base, rename: { detail: "on claude.ai", disabled: "steer remote is off (Settings of a viewer)" } }).disabled).toBe("steer remote is off (Settings of a viewer)");
  });
});

describe("the Remote Control Viewer's prompt line", () => {
  const size = { columns: 140, rows: 30 };
  // tmux types: each send-keys is recorded with its pane; this process runs in %1, its parent in %2.
  const sent: { pane: string; keys: string[] }[] = [];
  const real = { ...proc };
  const saved = { ...process.env };
  let cwd: string;
  beforeAll(() => {
    proc.execFile = ((cmd: string, args: string[], _opts: object, done: (err: Error | null, stdout: string) => void) => {
      if (cmd === "tmux" && args[0] === "list-panes") done(null, `${process.pid} %1\n${process.ppid} %2\n`);
      else if (cmd === "tmux" && args[0] === "send-keys") {
        sent.push({ pane: args[2]!, keys: args.slice(3) });
        done(null, "");
      } else done(new Error("not faked"), "");
    }) as never;
  });
  afterAll(() => Object.assign(proc, real));
  beforeEach(() => {
    sent.length = 0;
    process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), "cco-rc-viewer-prompt-"));
    process.env.TMUX = "/tmp/tmux";
    process.env.TMUX_PANE = "%9";
    cwd = mkdtempSync(join(tmpdir(), "cco-rc-viewer-prompt-project-"));
    mkdirSync(projectDir(cwd), { recursive: true });
    setOwnSettings("rcViewer");
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  /** A session whose prompt was `minutes` ago, run idle by the Claude Code `pid`. */
  function idleSession(id: string, title: string, minutes: number, pid: number) {
    const ts = new Date(Date.now() - minutes * 60_000).toISOString();
    const file = join(projectDir(cwd), `${id}.jsonl`);
    writeFileSync(
      file,
      [
        { type: "user", uuid: `${id}-u`, timestamp: ts, cwd, message: { role: "user", content: `prompt of ${title}` } },
        { type: "assistant", uuid: `${id}-a`, timestamp: ts, cwd, message: { id: `${id}-m`, role: "assistant", content: [{ type: "text", text: `answer of ${title}` }], stop_reason: "end_turn" } },
        { type: "custom-title", customTitle: title, sessionId: id },
      ]
        .map((e) => JSON.stringify(e))
        .join("\n") + "\n",
    );
    mkdirSync(join(claudeDir(), "sessions"), { recursive: true });
    writeFileSync(join(claudeDir(), "sessions", `${pid}.json`), JSON.stringify({ pid, sessionId: id, status: "idle", cwd }));
    // The list sorts by the last write: the newer one on top.
    utimesSync(file, new Date(ts), new Date(ts));
  }

  it("types /remote-control into an idle session to make it steerable", async () => {
    updateSettings({ remoteApi: true, remoteControl: true });
    idleSession("s-a", "first work", 5, process.pid);
    const view = renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} />, size);
    await until(() => view.frame().includes("answer of first work"));
    await view.press("\r");
    await until(() => view.frame().includes("Make it steerable (Remote Control)"));
    await view.press("3");
    await expect.poll(() => sent.length, { timeout: 3000 }).toBe(2);
    expect(sent).toEqual([
      { pane: "%1", keys: ["-l", "/remote-control"] },
      { pane: "%1", keys: ["Enter"] },
    ]);
    view.unmount();
    updateSettings({ remoteApi: false, remoteControl: false });
  });

  it("asks what to do on Enter, sends to the selected session and keeps each one's draft", async () => {
    idleSession("s-a", "first work", 5, process.pid);
    idleSession("s-b", "second work", 10, process.ppid);
    const view = renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} />, size);
    await until(() => view.frame().includes("answer of first work") && view.frame().includes("second work"));
    expect(view.frame()).toContain("Space or a click: write a prompt");

    // Enter on the idle session: the dialog, writing a prompt selected; Enter gives the line the keys.
    await view.press("\r");
    await until(() => view.frame().includes("What to do with this session?"));
    expect(view.frame()).toContain("Bring its terminal to the front");
    await view.press("\r");
    await until(() => view.frame().includes("^J new line"));
    await view.press("hello a");
    await view.press("\r");
    await expect.poll(() => sent.length, { timeout: 3000 }).toBe(2);
    expect(sent).toEqual([
      { pane: "%1", keys: ["-l", "hello a"] },
      { pane: "%1", keys: ["Enter"] },
    ]);

    // A draft for the first session stays with it: the second one's line starts empty and sends to its own pane.
    await until(() => !view.frame().includes("hello a"));
    // With text, Esc would ask for a second to clear it: Tab gives the keys to the chat.
    await view.press("draft of a");
    await view.press("\t");
    await until(() => view.frame().includes("Space or a click") && view.frame().includes("draft of a"));
    await view.press("\u001b[D");
    await view.press("\u001b[D");
    await until(() => view.frame().includes("←→ sessions"));
    await view.press("\u001b[B");
    await until(() => view.frame().includes("answer of second work"));
    expect(view.frame()).not.toContain("draft of a");
    // Space from the sessions column gives the line the keys.
    await view.press(" ");
    await until(() => view.frame().includes("^J new line"));
    await view.press("hello b");
    await view.press("\r");
    await expect.poll(() => sent.length, { timeout: 3000 }).toBe(4);
    expect(sent.slice(2)).toEqual([
      { pane: "%2", keys: ["-l", "hello b"] },
      { pane: "%2", keys: ["Enter"] },
    ]);

    // Back on the first session, its draft is there again.
    await view.press("\u001b");
    await until(() => view.frame().includes("Space or a click"));
    await view.press("\u001b[D");
    await view.press("\u001b[D");
    await until(() => view.frame().includes("←→ sessions"));
    await view.press("\u001b[A");
    await until(() => view.frame().includes("draft of a"));
    // A click on the line gives it the keys too.
    await view.click(10, size.rows - 2);
    await until(() => view.frame().includes("^J new line"));
    expect(view.frame()).toContain("draft of a");
    view.unmount();
  });

  it("keeps the keys in a locked prompt line: clicks select, a double click asks, Tab stays, Alt+L unlocks", async () => {
    idleSession("s-a", "first work", 5, process.pid);
    idleSession("s-b", "second work", 10, process.ppid);
    updateSettings({ promptLock: true });
    const view = renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} />, size);
    // Locked from the start: the line has the keys, its frame shows the lock, the help line says how to unlock.
    await until(() => view.frame().includes("answer of first work") && view.frame().includes("^J new line"));
    expect(view.frame()).toContain("─ 🔒 ─");
    expect(view.frame()).toContain("Alt+l lock");
    // Tab and Esc on the empty line do not leave it, and its key help offers no way out.
    await view.press("\u001b");
    await view.press("\t");
    expect(view.frame()).toContain("^J new line");
    expect(view.frame()).not.toContain("Esc chat");
    // A click on the other session selects it; the keys stay in the line, which sends to it.
    const row = view.frame().split("\n").findIndex((l) => l.includes("second work"));
    await view.click(20, row + 1);
    await until(() => view.frame().includes("answer of second work"));
    expect(view.frame()).toContain("^J new line");
    await view.press("hello b");
    await view.press("\r");
    await expect.poll(() => sent.length, { timeout: 3000 }).toBe(2);
    expect(sent).toEqual([
      { pane: "%2", keys: ["-l", "hello b"] },
      { pane: "%2", keys: ["Enter"] },
    ]);
    // A double click opens what Enter offers; closed, the keys are the line's again.
    await view.click(20, row + 1);
    await view.click(20, row + 1);
    await until(() => view.frame().includes("What to do with this session?"));
    await view.press("\u001b");
    await until(() => !view.frame().includes("What to do with this session?") && view.frame().includes("^J new line"));
    // Alt+L unlocks: the lock goes, and Tab gives the keys to the chat again.
    await view.press("\u001bl");
    await until(() => !view.frame().includes("🔒"));
    expect(readSettings().promptLock).toBe(false);
    await view.press("\t");
    await until(() => view.frame().includes("Space or a click"));
    // l outside the line locks it again, and the keys go back to it.
    await view.press("l");
    await until(() => view.frame().includes("🔒") && view.frame().includes("^J new line"));
    view.unmount();
    updateSettings({ promptLock: false });
  });

  it("switches the views with a click on the top bar while the prompt line is locked, and gives it the keys back", async () => {
    idleSession("s-a", "first work", 5, process.pid);
    updateSettings({ promptLock: true });
    const view = renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} />, size);
    const clickTab = (label: string) => view.click(view.frame().split("\n")[0]!.indexOf(label) + 1, 1);
    await until(() => view.frame().includes("answer of first work") && view.frame().includes("^J new line"));
    await view.press("my draft");
    await clickTab("4 Settings");
    await until(() => !view.frame().includes("my draft"));
    expect(view.frame()).not.toContain("my draft");
    // The other view has the keys: 1 goes back, where the locked line has them again, the draft kept.
    await view.press("1");
    await until(() => view.frame().includes("my draft") && view.frame().includes("^J new line"));
    await view.press("!");
    await until(() => view.frame().includes("my draft!"));
    expect(view.frame()).toContain("my draft!");
    await clickTab("9 New Session");
    await until(() => !view.frame().includes("^J new line"));
    expect(view.frame()).not.toContain("^J new line");
    view.unmount();
    updateSettings({ promptLock: false });
  });

  it("keeps the filter being typed when 9 New Session is clicked", async () => {
    idleSession("s-a", "first work", 5, process.pid);
    const view = renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} />, size);
    const clickTab = (label: string) => view.click(view.frame().split("\n")[0]!.indexOf(label) + 1, 1);
    await until(() => view.frame().includes("answer of first work"));
    await clickTab("4 Settings");
    await until(() => view.frame().includes("^F filter"));
    await view.press("\u0006");
    await until(() => view.frame().includes("Enter keep"));
    await view.press("lock");
    await until(() => view.frame().includes("› lock"));
    await clickTab("9 New Session");
    const kept = () => /⌕ +lock ·/.test(view.frame()) && !view.frame().includes("Enter keep") && view.frame().includes("Start a new session");
    await until(kept);
    expect(kept()).toBe(true);
    view.unmount();
  });

  it("selects the sessions with Shift and the turns with Ctrl from the line, which keeps the keys", async () => {
    idleSession("s-a", "first work", 5, process.pid);
    idleSession("s-b", "second work", 10, process.ppid);
    // An ended session below them: it takes no prompt.
    const ts = new Date(Date.now() - 20 * 60_000).toISOString();
    const ended = join(projectDir(cwd), "s-c.jsonl");
    writeFileSync(
      ended,
      [
        { type: "user", uuid: "s-c-u", timestamp: ts, cwd, message: { role: "user", content: "prompt of ended work" } },
        { type: "assistant", uuid: "s-c-a", timestamp: ts, cwd, message: { id: "s-c-m", role: "assistant", content: [{ type: "text", text: "answer of ended work" }], stop_reason: "end_turn" } },
        { type: "custom-title", customTitle: "ended work", sessionId: "s-c" },
      ]
        .map((e) => JSON.stringify(e))
        .join("\n") + "\n",
    );
    utimesSync(ended, new Date(ts), new Date(ts));
    // A second turn in the first session.
    const file = join(projectDir(cwd), "s-a.jsonl");
    const turn = (n: string, prompt: string, answer: string) => {
      const now = new Date().toISOString();
      appendFileSync(
        file,
        [
          { type: "user", uuid: `s-a-u${n}`, timestamp: now, cwd, message: { role: "user", content: prompt } },
          { type: "assistant", uuid: `s-a-a${n}`, timestamp: now, cwd, message: { id: `s-a-m${n}`, role: "assistant", content: [{ type: "text", text: answer }], stop_reason: "end_turn" } },
        ]
          .map((e) => JSON.stringify(e))
          .join("\n") + "\n",
      );
    };
    turn("2", "go on", "went on");
    const view = renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} />, size);
    await until(() => view.frame().includes("went on") && view.frame().includes("ended work"));
    await view.press(" ");
    await until(() => view.frame().includes("^J new line"));
    expect(view.frame()).toContain("⇧↑↓ session  ^↑↓ turn  Alt↑↓ scroll");

    // Ctrl+↑: the turn before, the keys still in the line; Ctrl+End the newest, Ctrl+Home the first.
    await view.press("\u001b[1;5A");
    await until(() => view.frame().includes("answer of first work"));
    expect(view.frame()).not.toContain("went on");
    expect(view.frame()).toContain("^J new line");
    await view.press("\u001b[1;5F");
    await until(() => view.frame().includes("went on"));
    await view.press("\u001b[1;5H");
    await until(() => view.frame().includes("answer of first work"));

    // A prompt sent from an older turn: the chat follows the newest again, where its answer comes.
    await view.press("next");
    await view.press("\r");
    await expect.poll(() => sent.length, { timeout: 3000 }).toBe(2);
    expect(sent[0]).toEqual({ pane: "%1", keys: ["-l", "next"] });
    turn("3", "next", "the next answer");
    await until(() => view.frame().includes("the next answer"));

    // Shift+↓: the next session, the keys still in the line, with that session's draft.
    await view.press("draft of a");
    await view.press("\u001b[1;2B");
    await until(() => view.frame().includes("answer of second work"));
    expect(view.frame()).toContain("^J new line");
    expect(view.frame()).not.toContain("draft of a");
    // The ended one (Shift+End: the last) takes no prompt: the line says why and keeps the keys, typing goes nowhere.
    await view.press("\u001b[1;2F");
    await until(() => view.frame().includes("answer of ended work"));
    expect(view.frame()).toContain("not running: Enter continues it in a new window");
    expect(view.frame()).toContain("Tab chat  ⇧↑↓ session  ^↑↓ turn  Alt↑↓ scroll");
    await view.press("zz");
    await view.press("\u001b[1;2A");
    await until(() => view.frame().includes("answer of second work") && view.frame().includes("^J new line"));
    expect(view.frame()).not.toContain("zz");
    await view.press("\u001b[1;2H");
    await until(() => view.frame().includes("draft of a"));
    expect(view.frame()).toContain("^J new line");
    view.unmount();
  });

  it("selects the sessions with Shift and the turns with Ctrl from every column", async () => {
    idleSession("s-a", "first work", 5, process.pid);
    idleSession("s-b", "second work", 10, process.ppid);
    const now = new Date().toISOString();
    appendFileSync(
      join(projectDir(cwd), "s-a.jsonl"),
      [
        { type: "user", uuid: "s-a-u2", timestamp: now, cwd, message: { role: "user", content: "go on" } },
        { type: "assistant", uuid: "s-a-a2", timestamp: now, cwd, message: { id: "s-a-m2", role: "assistant", content: [{ type: "text", text: "went on" }], stop_reason: "end_turn" } },
      ]
        .map((e) => JSON.stringify(e))
        .join("\n") + "\n",
    );
    const view = renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} />, size);
    await until(() => view.frame().includes("went on") && view.frame().includes("second work"));
    // The sessions column has the keys: Ctrl+↑ the turn before, the keys staying there.
    expect(view.frame()).toContain("^↑↓ turn");
    await view.press("\u001b[1;5A");
    await until(() => view.frame().includes("answer of first work"));
    expect(view.frame()).toContain("←→ sessions");
    // Shift+↓ there: the next session, as ↓.
    await view.press("\u001b[1;2B");
    await until(() => view.frame().includes("answer of second work"));
    // The turns column: Shift+↑ the session before, the keys staying in the turns.
    await view.press("\u001b[C");
    await until(() => view.frame().includes("←→ turns"));
    // Back in the first session, its turn selected before.
    await view.press("\u001b[1;2A");
    await until(() => view.frame().includes("answer of first work"));
    expect(view.frame()).toContain("←→ turns");
    // The chat column: Ctrl+↓ the turn after, Shift+↓ the next session.
    await view.press("\u001b[C");
    await until(() => view.frame().includes("←→ chat"));
    await view.press("\u001b[1;5B");
    await until(() => view.frame().includes("went on"));
    expect(view.frame()).toContain("←→ chat");
    await view.press("\u001b[1;2B");
    await until(() => view.frame().includes("answer of second work"));
    expect(view.frame()).toContain("←→ chat");
    view.unmount();
  });

  it("gives the columns' keys with Alt from the line and every column, the keys staying where they are", async () => {
    idleSession("s-a", "first work", 5, process.pid);
    idleSession("s-b", "second work", 10, process.ppid);
    const view = renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} />, size);
    await until(() => view.frame().includes("answer of first work") && view.frame().includes("second work"));
    const tools = readSettings().showTools;

    // The sessions column: Alt+t steps the chat's tools, Alt+o lists its attachments (none).
    await view.press("\u001bt");
    await expect.poll(() => readSettings().showTools).not.toBe(tools);
    await view.press("\u001bt");
    await view.press("\u001bt");
    await expect.poll(() => readSettings().showTools).toBe(tools);
    // The chat's notice shows in the help line though the sessions column has the keys, which stay there.
    await view.press("\u001bo");
    await until(() => view.frame().includes("no attachments in this turn"));
    await view.press("\u001b[B");
    await until(() => view.frame().includes("answer of second work"));
    await view.press("\u001b[A");
    await until(() => view.frame().includes("answer of first work"));

    // The prompt line: the key help says so; Alt+o and Alt+n act, an unused Alt key types nothing, the keys stay.
    await view.press(" ");
    await until(() => view.frame().includes("^J new line"));
    expect(view.frame()).toContain("Alt+key view keys");
    await view.press("ab");
    await view.press("\u001bn");
    await until(() => view.frame().includes("no session waits for you"));
    await view.press("\u001bx");
    await view.press("\u001b1");
    await view.press("c");
    await until(() => view.frame().includes("abc"));
    expect(view.frame()).toContain("^J new line");
    await view.press("\u001bt");
    await expect.poll(() => readSettings().showTools).not.toBe(tools);

    // Ctrl+F: the chat's filter takes the keys while open (nothing goes into the line), then the line has them again.
    await view.press("\u0006");
    await until(() => view.frame().includes("Filter"));
    await view.press("zq");
    await view.press("\u001b");
    await until(() => !view.frame().includes("Filter"));
    await view.press("d");
    await until(() => view.frame().includes("abcd"));
    expect(view.frame()).not.toContain("zq");
    expect(view.frame()).toContain("^J new line");
    updateSettings({ showTools: tools });
    view.unmount();
  });

  it("stops Claude with Esc once the prompt is in its transcript, before the session's state says it works", async () => {
    idleSession("s-a", "first work", 5, process.pid);
    const file = join(projectDir(cwd), "s-a.jsonl");
    const ts = new Date().toISOString();
    appendFileSync(file, JSON.stringify({ type: "user", uuid: "s-a-u2", timestamp: ts, cwd, message: { role: "user", content: "just sent" } }) + "\n");
    const view = renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} />, size);
    await until(() => view.frame().includes("just sent"));
    await view.press(" ");
    await until(() => view.frame().includes("Esc stop Claude"));
    await view.press("\u001b");
    await expect.poll(() => sent, { timeout: 3000 }).toEqual([{ pane: "%1", keys: ["Escape"] }]);
    view.unmount();
  });

  it("opens the prompt editor with e and hands its prompt to the line, images of this machine as their paths", async () => {
    idleSession("s-a", "first work", 5, process.pid);
    const shot = join(cwd, "shot.png");
    writeFileSync(shot, "png");
    saveDraft("s-a", { text: "look at [Image #1]", images: [{ n: 1, path: shot, source: "png", bytes: 3, at: Date.now() }] });
    const view = renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} />, size);
    await until(() => view.frame().includes("answer of first work"));
    await view.press("e");
    await until(() => view.frame().includes("Prompt for Claude Code · first work"));
    expect(view.frame()).toContain("Into the prompt line (Enter sends); images as paths.");
    // It lies over the sessions and the turns: the chat stays in sight beside it.
    const answerRow = view.frame().split("\n").find((l) => l.includes("answer of first work"));
    expect(answerRow).toMatch(/^│.*│.*answer of first work/);
    // q is a letter of the prompt here, not quitting.
    await view.press("q");
    await view.press("\u0013");
    await until(() => !view.frame().includes("Prompt for Claude Code") && view.frame().includes("^J new line"));
    expect(view.frame()).toContain(`look at "${shot}"q`);
    expect(view.frame()).not.toContain("go along");
    await view.press("\r");
    await expect.poll(() => sent.length, { timeout: 3000 }).toBe(2);
    expect(sent[0]).toEqual({ pane: "%1", keys: ["-l", `look at "${shot}"q`] });
    // Handed over, the editor's draft is gone.
    expect(readDraft("s-a").text).toBe("");
    view.unmount();
  });

  it("scrolls the chat beside the prompt editor with the wheel, but not from over the editor", async () => {
    idleSession("s-a", "long work", 5, process.pid);
    // A long answer: the chat shows its start.
    const file = join(projectDir(cwd), "s-a.jsonl");
    const answer = Array.from({ length: 80 }, (_, i) => `row ${i + 1}`).join("\n\n");
    writeFileSync(file, readFileSync(file, "utf8").replace("answer of long work", answer.replace(/\n/g, "\\n")));
    const view = renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} />, size);
    const firstRow = () => view.frame().split("\n").find((l) => /\brow \d+\b/.test(l))?.match(/\brow (\d+)/)?.[1];
    // It shows the answer's end, as it follows the live session.
    await until(() => view.frame().includes("row 80"));
    await view.press("e");
    await until(() => view.frame().includes("Prompt for Claude Code · long work"));
    const atEnd = firstRow();
    // The wheel over the editor moves nothing of the chat; right of it, the chat scrolls.
    await view.press("\u001b[<64;10;10M");
    await tick(30);
    expect(firstRow()).toBe(atEnd);
    await view.press("\u001b[<64;100;10M");
    await until(() => Number(firstRow()) < Number(atEnd));
    expect(view.frame()).toContain("Prompt for Claude Code · long work");
    view.unmount();
  });
});

describe("answering a remote session in the Remote Control Viewer", () => {
  const size = { columns: 140, rows: 34 };
  const capture = readFileSync(join(import.meta.dirname, "fixtures", "remote-capture.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { kind: string; data: Record<string, unknown> });
  // The recorded session while its question (#34) waits: its events up to then, and its list entry.
  const events = capture.filter((c) => c.kind === "event" && Number(c.data.sequence_num) <= 34).map((c) => c.data);
  const entry = capture.find((c) => c.kind === "session" && c.data.worker_status === "requires_action")!.data;
  const realFetch = remote.fetch;
  const saved = { ...process.env };
  let posted: Record<string, unknown>[];
  beforeEach(() => {
    const dir = (process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), "cco-rc-viewer-remote-")));
    writeFileSync(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "t", expiresAt: Date.now() + 3_600_000, scopes: [SESSIONS_SCOPE] } }));
    writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "me@example.com", organizationUuid: "org-1" } }));
    setOwnSettings("rcViewer");
    updateSettings({ remoteApi: true, remoteControl: true });
    posted = [];
    remote.fetch = async (url, init) => {
      if (init.method === "POST") {
        posted.push(JSON.parse(String(init.body)).events[0].payload);
        return new Response("{}", { status: 200 });
      }
      const body = url.includes("/events") ? { data: [...events].reverse() } : { data: [entry] };
      return new Response(JSON.stringify(body), { status: 200 });
    };
  });
  afterEach(() => {
    updateSettings({ remoteApi: false, remoteControl: false });
    remote.fetch = realFetch;
    process.env = { ...saved };
  });

  it("answers a session of this machine connected to claude.ai (⇄) through claude.ai, its chat read from its transcript", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "cco-rc-viewer-bridge-"));
    mkdirSync(projectDir(cwd), { recursive: true });
    const ts = new Date().toISOString();
    writeFileSync(
      join(projectDir(cwd), "s-local.jsonl"),
      [
        { type: "user", uuid: "l-u", timestamp: ts, cwd, message: { role: "user", content: "ask me a colour" } },
        { type: "bridge-session", sessionId: "s-local", bridgeSessionId: String(entry.id) },
        { type: "custom-title", customTitle: "local twin", sessionId: "s-local" },
      ]
        .map((e) => JSON.stringify(e))
        .join("\n") + "\n",
    );
    mkdirSync(join(claudeDir(), "sessions"), { recursive: true });
    writeFileSync(join(claudeDir(), "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "s-local", status: "waiting", cwd }));
    const view = renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} />, size);
    // Listed once, as the session of this machine; its question comes from claude.ai.
    await until(() => view.frame().includes("local twin") && view.frame().includes("Welche Farbe magst du?"));
    expect(view.frame()).not.toContain("rc-test");
    // Marked as answered here.
    expect(view.frame()).toMatch(/[⚠ ] ⇄ cco-rc-view… local twin/);
    await until(() => view.frame().includes("ask me a colour"));
    expect(view.frame()).toContain("ask me a colour");
    await view.press("\r");
    await until(() => view.frame().includes("What to do with this session?"));
    expect(view.frame()).toContain("›  Answer Claude's question");
    expect(view.frame()).toContain("Bring its terminal to the front");
    await view.press("\r");
    await until(() => view.frame().includes("Claude asks ·"));
    await view.press(" ");
    await view.press("\r");
    await expect.poll(() => posted.length).toBe(1);
    expect(posted[0]).toMatchObject({ type: "control_response", response: { response: { updatedInput: { answers: { "Welche Farbe magst du?": "Blau" } } } } });
    view.unmount();
  });

  it("never sends a prompt to a session of this machine (⇄) through claude.ai, also where keys do not reach it", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "cco-rc-viewer-bridge-bg-"));
    mkdirSync(projectDir(cwd), { recursive: true });
    const ts = new Date().toISOString();
    writeFileSync(
      join(projectDir(cwd), "s-bg.jsonl"),
      [
        { type: "user", uuid: "b-u", timestamp: ts, cwd, message: { role: "user", content: "work in the background" } },
        { type: "assistant", uuid: "b-a", timestamp: ts, cwd, message: { id: "b-m", role: "assistant", content: [{ type: "text", text: "done in the background" }], stop_reason: "end_turn" } },
        { type: "bridge-session", sessionId: "s-bg", bridgeSessionId: String(entry.id) },
        { type: "custom-title", customTitle: "bg twin", sessionId: "s-bg" },
      ]
        .map((e) => JSON.stringify(e))
        .join("\n") + "\n",
    );
    mkdirSync(join(claudeDir(), "sessions"), { recursive: true });
    // A background session: no terminal to type into, so claude.ai would be the only way.
    writeFileSync(join(claudeDir(), "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "s-bg", status: "idle", cwd, kind: "bg", jobId: "j1" }));
    const idle = { ...entry, worker_status: "idle" };
    remote.fetch = async (url, init) => {
      if (init.method === "POST") {
        posted.push(JSON.parse(String(init.body)).events[0].payload);
        return new Response("{}", { status: 200 });
      }
      return new Response(JSON.stringify(url.includes("/events") ? { data: [] } : { data: [idle] }), { status: 200 });
    };
    const view = renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} />, size);
    await until(() => view.frame().includes("bg twin") && view.frame().includes("done in the background"));
    // The line says why, in place of sending through claude.ai.
    await view.press("i");
    await until(() => view.frame().includes("background session: claude attach j1"));
    await view.press("hello");
    await view.press("\r");
    await tick(50);
    expect(posted).toEqual([]);
    view.unmount();
  });

  it("lists it as waiting, and Enter answers its question in the prompt line's place", async () => {
    const view = renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} />, size);
    await until(() => view.frame().includes("── Waiting") && view.frame().includes("Welche Farbe magst du?"));
    expect(view.frame()).toContain("⚠ 1 waiting");
    await view.press("\r");
    await until(() => view.frame().includes("What to do with this session?"));
    expect(view.frame()).toContain("›  Answer Claude's question");
    await view.press("\r");
    await until(() => view.frame().includes("Claude asks ·"));
    await view.press(" ");
    await view.press("\r");
    await expect.poll(() => posted.length).toBe(1);
    expect(posted[0]).toMatchObject({
      type: "control_response",
      response: { subtype: "success", response: { behavior: "allow", updatedInput: { answers: { "Welche Farbe magst du?": "Blau" } } } },
    });
    view.unmount();
  });

  it("uploads the prompt editor's images to a remote session and sends them along with the prompt", async () => {
    // The session idle, before its question: the prompt line takes a prompt.
    const idle = capture.filter((c) => c.kind === "event" && Number(c.data.sequence_num) <= 31).map((c) => c.data);
    const uploaded: File[] = [];
    remote.fetch = async (url, init) => {
      if (url.endsWith("/api/oauth/file_upload")) {
        uploaded.push((init.body as FormData).get("file") as File);
        return new Response(JSON.stringify({ success: true, file_uuid: "f-1" }), { status: 201 });
      }
      if (init.method === "POST") {
        posted.push(JSON.parse(String(init.body)).events[0].payload);
        return new Response("{}", { status: 200 });
      }
      const body = url.includes("/events") ? { data: [...idle].reverse() } : { data: [{ ...entry, worker_status: "idle", last_event_at: new Date().toISOString() }] };
      return new Response(JSON.stringify(body), { status: 200 });
    };
    writeFileSync(join(claudeDir(), ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "t", expiresAt: Date.now() + 3_600_000, scopes: [SESSIONS_SCOPE, UPLOAD_SCOPE] } }));
    const shot = join(claudeDir(), "shot.png");
    writeFileSync(shot, "png");
    saveDraft(String(entry.id), { text: "what is [Image #1]?", images: [{ n: 1, path: shot, source: "png", bytes: 3, at: Date.now() }, { n: 2, path: shot, source: "png", bytes: 3, at: Date.now() }] });
    const view = renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} />, size);
    await until(() => view.frame().includes("rc-test") && view.frame().includes("Space or a click"));
    await view.press("e");
    await until(() => view.frame().includes("Prompt for Claude Code · ◈ rc-test"));
    expect(view.frame()).toContain("Into the prompt line (Enter sends); images uploaded.");
    await view.press("\u0013");
    await until(() => !view.frame().includes("Prompt for Claude Code") && view.frame().includes("^J new line"));
    // The placeholder stays in the text; only the image it names goes along.
    expect(view.frame()).toContain("what is [Image #1]?");
    expect(view.frame()).toContain("⎘ [Image #1] go along");
    await view.press("\r");
    await expect.poll(() => posted.length).toBe(1);
    expect(uploaded.map((f) => f.name)).toEqual(["shot.png"]);
    expect(posted[0]).toMatchObject({ type: "user", message: { content: "what is [Image #1]?" }, file_attachments: [{ file_uuid: "f-1", file_name: "shot.png", is_image: true }] });
    await until(() => !view.frame().includes("go along"));
    view.unmount();
  });
});

describe("sessions that just finished", () => {
  const entry = (key: string, state: RcViewerEntry["state"], since = 0): RcViewerEntry => ({ key, state, since, session: summary(key, 1) });
  const times = { long: 600_000, short: 3000 };
  const states = (pairs: [string, RcViewerEntry["state"]][]) => new Map(pairs);

  it("blink once the Remote Control Viewer saw them go from working or waiting to idle, not at its start", () => {
    const empty: FreshIdle = new Map();
    // At the start nothing was seen before: an idle session is not fresh.
    expect(updateFresh(empty, new Map(), [entry("a", "idle")], NOW, undefined, true, times)).toBe(empty);
    const fresh = updateFresh(empty, states([["a", "busy"], ["b", "waiting"], ["c", "idle"]]), [entry("a", "idle"), entry("b", "idle"), entry("c", "idle")], NOW, undefined, true, times);
    expect([...fresh.keys()]).toEqual(["a", "b"]);
    expect(fresh.get("a")).toEqual({ until: NOW + 600_000, short: false });
    // One selected in the focused Remote Control Viewer as it finishes blinks a moment only; unfocused, it counts as unseen.
    expect(updateFresh(empty, states([["a", "busy"]]), [entry("a", "idle")], NOW, "a", true, times).get("a")).toEqual({ until: NOW + 3000, short: true });
    expect(updateFresh(empty, states([["a", "busy"]]), [entry("a", "idle")], NOW, "a", false, times).get("a")?.short).toBe(false);
    // Working again, or gone from the list: no longer fresh.
    expect(updateFresh(fresh, states([["a", "idle"], ["b", "idle"]]), [entry("a", "busy")], NOW, undefined, true, times).size).toBe(0);
  });

  it("blink as well when they finished with a background shell or a wakeup left (pending), and stay fresh as that ends", () => {
    const empty: FreshIdle = new Map();
    const fresh = updateFresh(empty, states([["a", "busy"]]), [entry("a", "pending")], NOW, undefined, true, times);
    expect([...fresh.keys()]).toEqual(["a"]);
    expect(updateFresh(fresh, states([["a", "pending"]]), [entry("a", "idle")], NOW, undefined, true, times)).toBe(fresh);
    expect(nextWaiting([entry("b", "busy"), entry("a", "pending")], 0, (e) => e.key === "a")).toBe(1);
  });

  it("are where n goes after the waiting ones, the one finished first first", () => {
    const entries = [entry("w", "waiting", 5), entry("b", "busy"), entry("late", "idle", 30), entry("early", "idle", 10), entry("old", "idle", 1)];
    const fresh = (e: RcViewerEntry) => e.key === "late" || e.key === "early";
    expect(nextWaiting(entries, 1, fresh)).toBe(0);
    expect(nextWaiting(entries, 0, fresh)).toBe(3);
    expect(nextWaiting(entries, 3, fresh)).toBe(2);
    expect(nextWaiting(entries, 2, fresh)).toBe(0);
    expect(nextWaiting(entries.slice(1), 0)).toBeUndefined();
  });
});

describe("blinking marks", () => {
  /** Whether `mark` showed and was gone again in the frames written, in step with the blink. */
  const blinked = (frames: string[], line: (f: string) => string | undefined, mark: string) => {
    const seen = frames.map(line).filter((l): l is string => l !== undefined);
    return seen.some((l) => l.includes(mark)) && seen.some((l) => !l.includes(mark));
  };

  it("show a waiting session's ⚠ on and off in the Remote Control Viewer", async () => {
    setOwnSettings("rcViewer");
    const cwd = mkdtempSync(join(tmpdir(), "cco-rc-viewer-blink-"));
    mkdirSync(projectDir(cwd), { recursive: true });
    const ts = new Date().toISOString();
    writeFileSync(
      join(projectDir(cwd), "s-w.jsonl"),
      [
        { type: "user", uuid: "w-u", timestamp: ts, cwd, message: { role: "user", content: "go" } },
        { type: "custom-title", customTitle: "asks you", sessionId: "s-w" },
      ]
        .map((e) => JSON.stringify(e))
        .join("\n") + "\n",
    );
    mkdirSync(join(claudeDir(), "sessions"), { recursive: true });
    writeFileSync(join(claudeDir(), "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "s-w", status: "waiting", cwd }));
    const view = renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} />, { columns: 120, rows: 20 });
    await until(() => view.frame().includes("asks you"));
    await tick(4 * TIMING.blink);
    const row = (f: string) => f.split("\n").find((l) => l.includes("asks you"));
    expect(blinked(view.frames, row, "⚠ cco-rc-view… asks you")).toBe(true);
    view.unmount();
    rmSync(join(claudeDir(), "sessions"), { recursive: true, force: true });
  });

  it("show a session that finishes while the Remote Control Viewer watches with its ● on and off, but not one idle at its start", async () => {
    setOwnSettings("rcViewer");
    const cwd = mkdtempSync(join(tmpdir(), "cco-rc-viewer-fresh-"));
    mkdirSync(projectDir(cwd), { recursive: true });
    const write = (id: string, title: string) =>
      writeFileSync(
        join(projectDir(cwd), `${id}.jsonl`),
        [
          { type: "user", uuid: `${id}-u`, timestamp: new Date().toISOString(), cwd, message: { role: "user", content: "go" } },
          { type: "custom-title", customTitle: title, sessionId: id },
        ]
          .map((e) => JSON.stringify(e))
          .join("\n") + "\n",
      );
    write("s-run", "finishes now");
    write("s-idle", "idle before");
    const sessions = join(claudeDir(), "sessions");
    mkdirSync(sessions, { recursive: true });
    // Two live pids: this process and its parent.
    const status = (pid: number, id: string, s: string) => writeFileSync(join(sessions, `${pid}.json`), JSON.stringify({ pid, sessionId: id, status: s, cwd }));
    status(process.pid, "s-run", "busy");
    status(process.ppid, "s-idle", "idle");
    const view = renderInk(<RcViewerApp accounts={{ accounts: [], multiple: false, own: claudeDir() }} />, { columns: 120, rows: 20 });
    await until(() => view.frame().includes("finishes now") && view.frame().includes("idle before"));
    const plain = (f: string) => stripVTControlCharacters(f);
    const row = (title: string) => (f: string) => plain(f).split("\n").find((l) => l.includes(title));
    await tick(4 * TIMING.blink);
    expect(blinked(view.frames, row("idle before"), "● cco-rc-view… idle before")).toBe(false);
    status(process.pid, "s-run", "idle");
    await until(() => plain(view.frame()).split("\n").findIndex((l) => l.includes("── Idle")) < plain(view.frame()).split("\n").findIndex((l) => l.includes("finishes now")));
    const from = view.frames.length;
    await tick(4 * TIMING.blink);
    expect(blinked(view.frames.slice(from), row("finishes now"), "● cco-rc-view… finishes now")).toBe(true);
    view.unmount();
    rmSync(sessions, { recursive: true, force: true });
  });
});
