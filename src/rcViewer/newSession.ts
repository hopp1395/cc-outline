import { statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import type { ChoiceOption } from "../tui/resumeChoice.js";

/** How many project folders the new session's choice offers: one digit each, the ninth is "Another folder…". */
export const MAX_NEW_SESSION_FOLDERS = 8;

const samePath = (a: string, b: string) => (process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));

/**
 * The folders a new session can start in: the selected session's first (if it still exists), then the projects worked in last, each
 * once, at most `MAX_NEW_SESSION_FOLDERS`.
 */
export function newSessionFolders(selected: string | undefined, recent: string[], exists: (dir: string) => boolean): string[] {
  const folders: string[] = selected && exists(selected) ? [selected] : [];
  for (const dir of recent) if (!folders.some((f) => samePath(f, dir))) folders.push(dir);
  return folders.slice(0, MAX_NEW_SESSION_FOLDERS);
}

/** The id of the option that asks for a folder's path. */
export const OTHER_FOLDER = "other";

/** The options of the folder choice: `folders` by their index (`label` shows a path, `tilde`), then "Another folder…". */
export function newSessionFolderOptions(folders: string[], selected: string | undefined, label: (dir: string) => string): ChoiceOption[] {
  return [
    ...folders.map((dir, i) => ({
      id: String(i),
      label: label(dir),
      detail: selected && samePath(selected, dir) ? "the selected session's folder" : basename(dir),
    })),
    { id: OTHER_FOLDER, label: "Another folder…", detail: "type its path; one that does not exist is created" },
  ];
}

/** A typed folder: where it is and whether it exists, or why it can't be one. */
export type TypedFolder = { dir: string; exists: boolean } | { error: string };

/**
 * The folder `text` names: quotes around it dropped, `~` for the home folder, a relative path from the home folder. It exists, is
 * missing (to be created), or is a file.
 */
export function resolveFolder(text: string, home = homedir(), stat: (path: string) => { isDirectory(): boolean } | undefined = statOf): TypedFolder {
  const typed = text.trim().replace(/^"(.*)"$/, "$1").trim();
  if (!typed) return { error: "type a folder's path" };
  const expanded = typed === "~" ? home : /^~[\\/]/.test(typed) ? join(home, typed.slice(2)) : typed;
  const dir = isAbsolute(expanded) ? resolve(expanded) : resolve(home, expanded);
  const found = stat(dir);
  if (!found) return { dir, exists: false };
  if (!found.isDirectory()) return { error: "that is a file, not a folder" };
  return { dir, exists: true };
}

function statOf(path: string) {
  try {
    return statSync(path);
  } catch {
    return undefined;
  }
}
