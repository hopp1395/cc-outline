import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { archiveFolders } from "../src/export/archive.js";
import { ZipWriter } from "../src/export/zip.js";
import { globalPositionsFile, readPositions, savePositions } from "../src/positions.js";
import { knownProjectFolders } from "../src/projects.js";
import { DEFAULT_SETTINGS } from "../src/settings.js";
import { claudeDir, positionsFile, projectDir } from "../src/transcript/locate.js";
import type { SessionSummary } from "../src/transcript/sessions.js";
import { sessionsListHides } from "../src/tui/SessionsView.js";
import { importFolderOptions } from "../src/tui/useSessionArchive.js";

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = mkdtempSync(join(tmpdir(), "cco-rc-sessions-"));
});
afterEach(() => {
  process.env.CLAUDE_CONFIG_DIR = saved;
});

/** A transcript of `cwd`'s project, last written `minutes` ago. */
function transcript(cwd: string, id: string, minutes: number) {
  mkdirSync(projectDir(cwd), { recursive: true });
  const file = join(projectDir(cwd), `${id}.jsonl`);
  writeFileSync(file, `{"type":"summary"}\n${JSON.stringify({ type: "user", uuid: "u", timestamp: new Date().toISOString(), cwd, message: { role: "user", content: "hi" } })}\n`);
  const at = new Date(Date.now() - minutes * 60_000);
  utimesSync(file, at, at);
}

describe("importing in the Remote Control Viewer", () => {
  it("knows the project folders of this config folder that exist, the one worked in last first", () => {
    const a = mkdtempSync(join(tmpdir(), "cco-rc-project-a-"));
    const b = mkdtempSync(join(tmpdir(), "cco-rc-project-b-"));
    transcript(a, "s1", 60);
    transcript(a, "s2", 30);
    transcript(b, "s3", 10);
    // A project whose folder is gone is not offered.
    transcript(join(tmpdir(), "cco-rc-project-gone"), "s4", 5);
    expect(knownProjectFolders()).toEqual([b, a]);
  });

  it("offers the folders the archive's sessions ran in first, then the projects, a gone one greyed out", () => {
    const options = importFolderOptions(["/gone/proj", "/work/a"], ["/work/b", "/work/a"], (dir) => dir !== "/gone/proj");
    expect(options.map((o) => [o.id, o.detail, o.disabled])).toEqual([
      ["0", "where its sessions ran", "this folder is not on this machine"],
      ["1", "where its sessions ran", undefined],
      ["2", "b", undefined],
    ]);
    // At most nine, one digit each.
    expect(importFolderOptions([], Array.from({ length: 12 }, (_, i) => `/p${i}`), () => true)).toHaveLength(9);
  });

  it("reads the folders an archive's sessions ran in from their backups", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "cco-rc-zip-")), "export.zip");
    const zip = new ZipWriter(file);
    await zip.add("one-backup/manifest.json", JSON.stringify({ cwd: "/work/a" }));
    await zip.add("two-backup/manifest.json", JSON.stringify({ cwd: "/work/a" }));
    await zip.add("three-backup/manifest.json", JSON.stringify({ cwd: "/work/b" }));
    zip.close();
    expect(archiveFolders(file)).toEqual(["/work/a", "/work/b"]);
    expect(archiveFolders(join(tmpdir(), "no-such-archive.zip"))).toEqual([]);
  });
});

describe("the Remote Control Viewer's Sessions", () => {
  it("keeps its positions for all projects, apart from each project's", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cco-rc-positions-"));
    savePositions(cwd, "rcViewerSessions", { selected: "s1", scroll: {} });
    savePositions(cwd, "sessions", { selected: "s2", scroll: {} });
    expect(readPositions(join(tmpdir(), "elsewhere"), "rcViewerSessions").selected).toBe("s1");
    expect(JSON.parse(readFileSync(globalPositionsFile(), "utf8"))).toEqual({ rcViewerSessions: { selected: "s1", scroll: {} } });
    expect(JSON.parse(readFileSync(positionsFile(cwd), "utf8")).sessions.selected).toBe("s2");
    expect(globalPositionsFile().startsWith(claudeDir())).toBe(true);
  });

  it("says why its list hides a session: the filter or the range", () => {
    const cwd = mkdtempSync(join(tmpdir(), "cco-rc-hides-"));
    const now = new Date().toISOString();
    const s = { id: "s1", path: join(projectDir(cwd), "s1.jsonl"), cwd, start: now, end: now, prompts: [{ text: "hi", timestamp: now }], plans: [], files: [] } as unknown as SessionSummary;
    const settings = { ...DEFAULT_SETTINGS, sessionsFolders: "all" as const };
    expect(sessionsListHides(s, settings, claudeDir(), [], tmpdir())).toBeUndefined();
    expect(sessionsListHides(s, { ...settings, sessionsFolders: "this" }, claudeDir(), [], tmpdir())).toBe("the filter of Sessions (a) hides it");
    const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
    const older = { ...s, start: old, end: old, prompts: [{ text: "hi", timestamp: old }] } as SessionSummary;
    expect(sessionsListHides(older, settings, claudeDir(), [], tmpdir())).toBe("it is older than the range of Sessions (Settings)");
    // Running, it is listed all the same.
    expect(sessionsListHides(older, settings, claudeDir(), [], tmpdir(), { pid: 1, activity: "idle" })).toBeUndefined();
  });
});
