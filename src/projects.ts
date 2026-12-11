import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { claudeDir, inClaudeDir } from "./transcript/locate.js";

/** How much of a transcript's start is read for its folder: the first entries name it. */
const HEAD_BYTES = 64 * 1024;

/** The folder a transcript's session ran in: the first `cwd` of its first entries. */
function cwdOf(file: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const buffer = Buffer.alloc(HEAD_BYTES);
    const read = readSync(fd, buffer, 0, HEAD_BYTES, 0);
    for (const line of buffer.subarray(0, read).toString("utf8").split("\n")) {
      try {
        const cwd = (JSON.parse(line) as { cwd?: unknown }).cwd;
        if (typeof cwd === "string" && cwd) return cwd;
      } catch {
        // an incomplete line at the end of what was read
      }
    }
  } catch {
    // gone or unreadable
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return undefined;
}

/**
 * The project folders of this config folder's sessions that still exist, the one worked in last first: each project's newest
 * transcript names its folder (`~/.claude/projects/<slug>` cannot be turned back into it). For choosing where imported sessions go.
 */
export function knownProjectFolders(): string[] {
  return projectFolderTimes().map((f) => f.cwd);
}

const samePath = (a: string, b: string) => (process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));

/**
 * The project folders of the sessions of every config folder in `configDirs` that still exist, the one worked in last first, each
 * once: where a new session can start (the Remote Control Viewer's 9 and Ctrl+N).
 */
export function recentProjectFolders(configDirs: string[]): string[] {
  const all = configDirs.flatMap((dir) => inClaudeDir(dir, projectFolderTimes)).sort((a, b) => b.at - a.at);
  const folders: string[] = [];
  for (const { cwd } of all) if (!folders.some((f) => samePath(f, cwd))) folders.push(cwd);
  return folders;
}

/** `knownProjectFolders` with the time of each one's newest transcript (epoch ms). */
function projectFolderTimes(): { cwd: string; at: number }[] {
  const root = join(claudeDir(), "projects");
  let slugs: string[];
  try {
    slugs = readdirSync(root);
  } catch {
    return [];
  }
  const found: { cwd: string; at: number }[] = [];
  for (const slug of slugs) {
    const dir = join(root, slug);
    let newest: { file: string; at: number } | undefined;
    try {
      for (const name of readdirSync(dir)) {
        if (!name.endsWith(".jsonl")) continue;
        const at = statSync(join(dir, name)).mtimeMs;
        if (!newest || at > newest.at) newest = { file: join(dir, name), at };
      }
    } catch {
      continue;
    }
    const cwd = newest && cwdOf(newest.file);
    if (cwd && newest && existsSync(cwd)) found.push({ cwd, at: newest.at });
  }
  return found.sort((a, b) => b.at - a.at);
}
