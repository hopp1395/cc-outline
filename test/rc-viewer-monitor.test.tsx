import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderInk, until } from "./helpers/ink.js";
import type { Account } from "../src/account.js";
import { accountsByRecency, ofAccount, ResponseIndex } from "../src/monitor/responses.js";
import { rcViewerFile, rcViewerStartFile } from "../src/rcViewer/registry.js";
import { DEFAULT_SETTINGS, readMainSettings, readSettings, setOwnSettings, updateSettings } from "../src/settings.js";
import { favoritesFile, inClaudeDir, positionsFile, projectDir } from "../src/transcript/locate.js";
import { RC_VIEWER_STATE, RcViewerApp } from "../src/tui/RcViewerApp.js";

const size = { columns: 140, rows: 30 };
const saved = { ...process.env };
let own: string;
let other: string;

beforeEach(() => {
  own = mkdtempSync(join(tmpdir(), "cco-rc-monitor-own-"));
  other = mkdtempSync(join(tmpdir(), "cco-rc-monitor-other-"));
  process.env.CLAUDE_CONFIG_DIR = own;
});
afterEach(() => {
  setOwnSettings(undefined);
  rmSync(rcViewerFile(), { force: true });
  rmSync(rcViewerStartFile(), { force: true });
  process.env = { ...saved };
});

/** A transcript in config folder `dir` with one answer of `tokens` tokens by `model`, `ago` ms ago. */
function answer(dir: string, id: string, ago: number, model = "claude-opus-5-5", tokens = 400) {
  inClaudeDir(dir, () => {
    const cwd = join(tmpdir(), "cco-rc-monitor-project");
    mkdirSync(projectDir(cwd), { recursive: true });
    const start = Date.now() - ago;
    const path = join(projectDir(cwd), `${id}.jsonl`);
    writeFileSync(
      path,
      [
        { type: "user", uuid: `${id}-u`, timestamp: new Date(start).toISOString(), cwd, message: { role: "user", content: `prompt ${id}` } },
        {
          type: "assistant",
          uuid: `${id}-a`,
          timestamp: new Date(start + 5000).toISOString(),
          cwd,
          message: { id: `${id}-m`, model, role: "assistant", usage: { output_tokens: tokens }, content: [{ type: "text", text: `answer ${id}` }], stop_reason: "end_turn" },
        },
      ]
        .map((e) => JSON.stringify(e) + "\n")
        .join(""),
    );
    const written = new Date(start + 5000);
    utimesSync(path, written, written);
  });
}

const account = (dir: string, email: string): Account => ({ dir, email, file: join(dir, ".claude.json") });

describe("ResponseIndex over several config folders", () => {
  it("reads each folder's transcripts and marks their responses with it", async () => {
    answer(own, "mine", 120_000);
    answer(other, "theirs", 60_000);
    const data = await new ResponseIndex(() => [own, other]).scan();
    expect(data.responses.map((r) => r.account).sort()).toEqual([own, other].sort());
    expect(accountsByRecency(data)).toEqual([other, own]);
    expect(ofAccount(data, own).responses).toHaveLength(1);
    expect(ofAccount(data, undefined).responses).toHaveLength(2);
    // Without folders: this process's only, unmarked.
    const mine = await new ResponseIndex().scan();
    expect(mine.responses).toHaveLength(1);
    expect(mine.responses[0]!.account).toBeUndefined();
  });
});

describe("the Remote Control Viewer's Monitor", () => {
  const app = () =>
    renderInk(<RcViewerApp accounts={{ accounts: [account(own, "anna@example.com"), account(other, "bert@example.com")], multiple: true, own }} />, size);

  it("is its third tab: every account together, a picks one, the table marks each response's account", async () => {
    setOwnSettings("rcViewer");
    answer(own, "mine", 120_000, "claude-opus-5-5");
    answer(other, "theirs", 60_000, "claude-sonnet-5-5");
    const view = app();
    await until(() => view.frame().includes("1 Remote Control"));
    expect(view.frame()).toContain("3 Monitor");
    expect(view.frame()).toContain("4 Settings");
    await view.press("3");
    await until(() => view.frame().includes("2 responses"));
    expect(view.frame()).toContain("2 accounts");
    expect(view.frame()).toContain("all accounts · all models");
    expect(view.frame()).toContain("a all");
    // The table: a column with each response's account (its initial without an avatar).
    await view.press("\r");
    await until(() => view.frame().includes("Acct"));
    expect(view.frame()).toMatch(/ A +opus-5-5/);
    expect(view.frame()).toMatch(/ B +sonnet-5-5/);
    // a: the account used last first, then the other, then all again; one alone needs no column.
    await view.press("a");
    await until(() => view.frame().includes("bert@example.com · all models"));
    expect(view.frame()).toContain("1 responses");
    expect(view.frame()).not.toContain("Acct");
    expect(view.frame()).toContain("sonnet-5-5");
    expect(view.frame()).not.toContain("opus-5-5");
    await view.press("a");
    await until(() => view.frame().includes("anna@example.com · all models"));
    await view.press("a");
    await until(() => view.frame().includes("all accounts · all models"));
    // Tab goes round its views (Monitor, Settings, Remote Control), 4 is Settings.
    await view.press("\u001b");
    await until(() => view.frame().includes("Overall (100 = usual speed and wait)"));
    await view.press("\t");
    await until(() => view.frame().includes("Reset"));
    await view.press("\t");
    await until(() => view.frame().includes("act on it"));
    await view.press("4");
    await until(() => view.frame().includes("Reset"));
    view.unmount();
  });

  it("keeps its range, list width and marked days for itself", async () => {
    updateSettings({ monitorRange: "30d", monitorListWidth: "wide" });
    setOwnSettings("rcViewer");
    // The first start takes the project's viewer's values, which stay apart from then on.
    expect(readSettings()).toMatchObject({ monitorRange: "30d", monitorListWidth: "wide" });
    answer(own, "mine", 60_000);
    const view = app();
    await until(() => view.frame().includes("1 Remote Control"));
    await view.press("3");
    await until(() => view.frame().includes("1 responses"));
    await view.press("<");
    await expect.poll(() => readSettings().monitorListWidth).toBe("normal");
    await view.press(" ");
    await expect.poll(() => existsSync(favoritesFile(RC_VIEWER_STATE))).toBe(true);
    view.unmount();
    await expect.poll(() => existsSync(positionsFile(RC_VIEWER_STATE))).toBe(true);
    setOwnSettings(undefined);
    expect(readMainSettings()).toMatchObject({ monitorRange: "30d", monitorListWidth: "wide" });
    setOwnSettings("rcViewer");
    // Its Settings list them in the Monitor's group.
    const settings = app();
    await until(() => settings.frame().includes("1 Remote Control"));
    await settings.press("4");
    await until(() => settings.frame().includes("Reset"));
    expect(settings.frame()).toMatch(/Monitor[\s\S]*list width/);
    settings.unmount();
    updateSettings({ monitorRange: DEFAULT_SETTINGS.monitorRange, monitorListWidth: DEFAULT_SETTINGS.monitorListWidth });
  });
});
