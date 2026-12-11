import { Text, useInput } from "ink";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import stringWidth from "string-width";
import { parseDiff } from "../git/diff.js";
import {
  fileContent,
  fileDiff,
  readChanges,
  recentCommits,
  type BranchStatus,
  type Commit,
  type FileChange,
  type FileContent,
} from "../git/git.js";
import { gitDirs, gitOperation, repoInfo, repoLive, shortUrl, shownRemote, type RepoInfo, type RepoLive } from "../git/info.js";
import { findRepos, nestedPaths, REPO_DEPTH, withoutNested, type Repo } from "../git/repos.js";
import { addedLines, renderDiff, renderFile, type RenderedDiff } from "../render/diff.js";
import {
  bold,
  handleNavigation,
  List,
  EntryText,
  previewHeader,
  rule,
  ruleTail,
  Screen,
  markFooter,
  markKeys,
  Star,
  wrapPath,
  sidewaysKey,
  type Layout,
} from "./layout.js";
import { ruleText } from "./days.js";
import { bodyHeightBelow,fitHeader, Preview } from "./Preview.js";
import { haystack } from "../filter.js";
import { useFocused } from "./focus.js";
import { useFavorites } from "./useFavorites.js";
import { useOnReload } from "./reload.js";
import { TIMING } from "../timing.js";
import { useListFilter } from "./useListFilter.js";
import { usePositions } from "./usePositions.js";
import { useSetting } from "./useSetting.js";
import { openInDefaultApp } from "../open.js";
import { doubleClicks, useCtrlEnter } from "./openKey.js";
import { isLoadMore, LOAD_MORE, LoadMoreRow, type LoadMore } from "./loadMore.js";

interface Props {
  cwd: string;
  layout: Layout;
  active: boolean;
  /** Reports whether the whole-file view is open, so it can show over the whole pane. */
  onFileOpen?: (open: boolean) => void;
  /** The filter dialog opened or closed. */
  onTyping?: (typing: boolean) => void;
}

const STATUS_COLOR: Record<string, string> = {
  M: "yellow",
  A: "green",
  "?": "green",
  D: "red",
  R: "blue",
  C: "blue",
  U: "magenta",
};

const STATUS_ANSI: Record<string, string> = { yellow: "33", green: "32", red: "31", blue: "34", magenta: "35" };

const STATUS_LABEL: Record<string, string> = {
  M: "modified",
  A: "added",
  "?": "untracked",
  D: "deleted",
  R: "renamed",
  C: "copied",
  U: "conflict",
};

/** What was read of a repository. */
export interface RepoState {
  files: FileChange[];
  branch?: BranchStatus;
  /** git failed in it. */
  error?: string;
  /** A git operation in progress (`gitOperation`), shown in the separator and the header. */
  operation?: string;
}

/** What a repository entry's preview shows besides its state, read while it is selected. */
export interface RepoDetails {
  info?: RepoInfo;
  live?: RepoLive;
}

/**
 * An entry of the list: a changed file of a repository, or (`file` undefined)
 * the one entry of a repository without changes. `key` is its path from the
 * base (`tools/bar/src/x.ts`; a file of the base's repository by its own path,
 * as before there were several), which positions and marks are stored under.
 */
export interface GitEntry {
  repo: Repo;
  file?: FileChange;
  key: string;
}

type Item = GitEntry | LoadMore;

const LOAD_MORE_KEY = "load-more";
const keyOf = (item: Item) => (isLoadMore(item) ? LOAD_MORE_KEY : item.key);
const isEntry = (item: Item | undefined): item is GitEntry => item !== undefined && !isLoadMore(item);

/** The key of a file of `repo`: its path from the base. */
export const fileKey = (repo: Repo, path: string) => (repo.rel ? `${repo.rel}/${path}` : path);
/** The key of a repository's entry, the separator above its files. */
export const repoKey = (repo: Repo) => `repo:${repo.rel}`;

/** How many repositories are read without load more, with every poll; the others every `SLOW_EVERY` polls. */
export const REPO_LIMIT = 10;

/**
 * The list's entries: per repository its own entry (drawn as the separator,
 * with the last commits as its preview), then its changed files, then load more while repositories past `REPO_LIMIT` are
 * not read. A repository not read yet has no entries.
 */
export function gitEntries(repos: Repo[], states: Record<string, RepoState>, loadAll: boolean): Item[] {
  const items: Item[] = [];
  for (const repo of loadAll ? repos : repos.slice(0, REPO_LIMIT)) {
    const state = states[repo.root];
    if (!state) continue;
    items.push({ repo, key: repoKey(repo) });
    for (const file of state.files) items.push({ repo, file, key: fileKey(repo, file.path) });
  }
  const unread = repos.slice(REPO_LIMIT).some((r) => !states[r.root]);
  if (repos.length > REPO_LIMIT && (!loadAll || unread)) items.push(LOAD_MORE);
  return items;
}

/** The separator of a repository: its path from the base (the base's own by its folder name), its branch and an operation in progress. */
export function repoLabel(repo: Repo, base: string, branch: BranchStatus | undefined, operation?: string): string {
  const name = repo.rel || basename(base) || base;
  const label = branch ? `${name} · ${branch.branch ?? "(detached)"}` : name;
  return operation ? `${label} · ${operation}` : label;
}

/** What the header's rule names: what Enter switches to. */
function headerRuleLabel(isFile: boolean, showFile: boolean): string {
  return isFile ? (showFile ? "↵ diff" : "↵ whole file") : "↵ open folder";
}

/**
 * Full path of the file above its diff, like the prompt above a chat answer.
 * The rule names what Enter switches to.
 */
function fileHeader(file: FileChange, path: string, width: number, showFile: boolean, right: string[] = []): string[] {
  const color = STATUS_ANSI[STATUS_COLOR[file.status]] ?? "39";
  const counts = file.added !== undefined ? ` · +${file.added} -${file.removed}` : "";
  const details = [(STATUS_LABEL[file.status] ?? file.status) + counts + (showFile ? " · whole file" : " · diff")];
  if (file.oldPath) details.push(`from ${file.oldPath}`);
  const header = previewHeader(path, width, {
    marker: `\u001b[${color}m${file.status}\u001b[39m `,
    style: bold,
    details,
    wrap: wrapPath,
  });
  return [...header.slice(0, -1), rule(width, headerRuleLabel(true, showFile), right)];
}

/**
 * The folder of a repository above its preview, with the operation in progress,
 * its branch, upstream and when it was last fetched (`never fetched` only with an upstream).
 */
export function repoHeader(
  repo: Repo,
  state: RepoState | undefined,
  live: RepoLive | undefined,
  width: number,
  right: string[] = [],
): string[] {
  const details: string[] = [];
  const branch = state?.branch;
  const parts: string[] = [];
  if (state?.operation) parts.push(bright(state.operation));
  if (branch) {
    const name = branch.branch ?? "(detached)";
    parts.push(branch.upstream ? `${name} ↑${branch.ahead} ↓${branch.behind}` : name);
    if (branch.upstream) parts.push(branch.upstream);
  }
  if (live?.fetched) parts.push(live.staleFetch ? bright(`fetched ${live.fetched}`) : `fetched ${live.fetched}`);
  else if (live && branch?.upstream) parts.push(bright("never fetched"));
  if (parts.length > 0) details.push(parts.join(" · "));
  const header = previewHeader(repo.root, width, { marker: "  ", style: bold, details, wrap: wrapPath });
  return [...header.slice(0, -1), rule(width, headerRuleLabel(false, false), right)];
}

/** When git was read and is read next: a read running since `startedAt`, else the last one's duration and the next one's start. */
export interface PollTimes {
  startedAt?: number;
  lastMs?: number;
  nextAt?: number;
}

/**
 * The texts for the right end of the header's rule, longest first, of which the first that fits
 * shows: `⟳ git in 18 s · last 6.2 s`, then `⟳ 18 s`; while git reads, `⟳ reading git… 3 s`, then `⟳ git…`.
 */
export function pollTexts(times: PollTimes, now: number): string[] {
  if (times.startedAt !== undefined) {
    return [`⟳ reading git… ${Math.max(0, Math.floor((now - times.startedAt) / 1000))} s`, "⟳ git…"];
  }
  if (times.nextAt === undefined) return [];
  const left = `${Math.max(0, Math.ceil((times.nextAt - now) / 1000))} s`;
  const last = times.lastMs !== undefined ? ` · last ${(times.lastMs / 1000).toFixed(1)} s` : "";
  return [`⟳ git in ${left}${last}`, `⟳ ${left}`];
}

const dim = (s: string) => `\u001b[2m${s}\u001b[22m`;
const yellow = (s: string) => `\u001b[33m${s}\u001b[39m`;
/** Yellow and not dim, also inside a dim line. */
const bright = (s: string) => `\u001b[22m${yellow(s)}\u001b[2m`;
/** `1234567` → `1 234 567`. */
const grouped = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ");

/** The lines above a repository's changes: remote and kind, tag and stashes, the identity commits are made with. */
export function repoInfoLines(info: RepoInfo | undefined, live: RepoLive | undefined, upstream: string | undefined): string[] {
  const lines: string[] = [];
  const first: string[] = [];
  const remote = info && shownRemote(info.remotes, upstream);
  if (remote) first.push(dim(shortUrl(remote.url) + (info.remotes.length > 1 ? ` +${info.remotes.length - 1}` : "")));
  for (const kind of info?.kinds ?? []) first.push(dim(kind));
  if (first.length > 0) lines.push(first.join(dim(" · ")));
  const second: string[] = [];
  if (live?.describe) second.push(dim(live.describe));
  if (live?.stashes) second.push(yellow(`${live.stashes} stash${live.stashes === 1 ? "" : "es"}`));
  if (second.length > 0) lines.push(second.join(dim(" · ")));
  if (info) {
    const { name, email } = info.user;
    lines.push(email ? dim(name ? `${name} <${email}>` : `<${email}>`) : yellow("no user.email"));
  }
  return lines;
}

const message = (text: string): RenderedDiff => ({ lines: [dim(text)], hunkStarts: [], gutterWidth: 0 });

/** The most commits a repository's preview lists; one more is read to tell whether there are older ones. */
export const COMMIT_LIMIT = 100;

/**
 * The preview of a repository: its details (`repoInfoLines`), its changes in one line, and its
 * last commits (up to `COMMIT_LIMIT`, of `COMMIT_LIMIT + 1` read; of `total` when it is known).
 */
export function repoLines(state: RepoState | undefined, commits: Commit[] | undefined, details?: RepoDetails): string[] {
  if (state?.error) return [`\u001b[31mgit: ${state.error}\u001b[39m`];
  const info = repoInfoLines(details?.info, details?.live, state?.branch?.upstream);
  const total = details?.live?.commitCount;
  const files = state?.files ?? [];
  const added = files.reduce((n, f) => n + (f.added ?? 0), 0);
  const removed = files.reduce((n, f) => n + (f.removed ?? 0), 0);
  const lines = [
    ...info,
    ...(info.length > 0 ? [""] : []),
    files.length === 0
      ? dim("No changes")
      : `${files.length} file${files.length === 1 ? "" : "s"} · \u001b[32m+${added}\u001b[39m \u001b[31m-${removed}\u001b[39m`,
  ];
  if (commits === undefined) return lines;
  if (commits.length === 0) return [...lines, "", dim("No commits yet")];
  const shown = commits.slice(0, COMMIT_LIMIT);
  const older = commits.length > COMMIT_LIMIT ? [dim("older commits: ") + yellow("git log")] : [];
  const of = total !== undefined && total > shown.length ? ` of ${grouped(total)}` : "";
  return [
    ...lines,
    "",
    `Last ${shown.length}${of} commit${shown.length === 1 && !of ? "" : "s"}:`,
    ...shown.map((c) => `${yellow(c.hash)}  ${dim(c.when)}  ${c.subject}`),
    ...older,
  ];
}

/** The preview of load more: how many repositories are read and what Enter does. */
function loadMoreLines(total: number, base: string, loading: boolean): string[] {
  return [
    `The list shows the first ${REPO_LIMIT} of the ${total} repositories in ${base} and the folders below.`,
    "",
    loading
      ? "Reading the others…"
      : `Enter or a click reads the other ${total - REPO_LIMIT}, until the viewer restarts. They are read again every 10 s, the one of the selected entry every 2 s.`,
  ];
}

function renderContent(
  content: FileContent | undefined,
  diffText: string,
  path: string,
  width: number,
  wrap: boolean,
): RenderedDiff {
  if (!content) return message("Loading…");
  if (content.kind === "deleted") return message("File was deleted; there is no content after the change.");
  if (content.kind === "binary") return message("Binary file");
  return renderFile(content.text, path, width, addedLines(parseDiff(diffText)), wrap);
}

/**
 * Branch with outgoing (↑, to push) and incoming (↓, to pull) commit counts.
 * Counts appear only with an upstream; incoming ones are as of the last fetch.
 */
function BranchInfo({ status, bold }: { status?: BranchStatus; bold: boolean }) {
  if (!status) return null;
  const count = (arrow: string, n: number, color: string) =>
    n > 0 ? (
      <Text color={color} bold={bold}>
        {` ${arrow}${n}`}
      </Text>
    ) : (
      <Text>{` ${arrow}${n}`}</Text>
    );
  return (
    <>
      <Text color="cyan">{status.branch ?? "(detached)"}</Text>
      {status.upstream && (
        <>
          {count("↑", status.ahead, "yellow")}
          {count("↓", status.behind, "magenta")}
        </>
      )}
      {" · "}
    </>
  );
}

/**
 * The pause between the end of one poll and the start of the next is `TIMING.gitPoll` (5 s) at
 * least, and at least this many times as long as the last poll took: in a large repository a
 * `git status` takes seconds and keeps several cores busy, so the view reads it at most a quarter
 * of the time instead of without a break.
 */
const POLL_PAUSE_FACTOR = 3;
/** The repositories past `REPO_LIMIT` are read every second poll (10 s). */
const SLOW_EVERY = 2;
/** The folders are searched for repositories every sixth poll (30 s). */
const DISCOVER_EVERY = 6;
/** Columns moved per Alt+←/→ when lines are not wrapped. */
const HSCROLL_STEP = 8;

async function readRepo(repo: Repo, repos: Repo[]): Promise<RepoState> {
  try {
    const [{ files, branch }, operation] = await Promise.all([
      readChanges(repo.root),
      gitDirs(repo.root).then((dirs) => (dirs ? gitOperation(dirs) : undefined)),
    ]);
    const state: RepoState = { files: withoutNested(files, nestedPaths(repo, repos)), branch };
    if (operation) state.operation = operation;
    return state;
  } catch (err) {
    return { files: [], error: (err as Error).message.split("\n")[0] };
  }
}

export function GitView({ cwd, layout, active, onFileOpen, onTyping }: Props) {
  const { listWidth, previewWidth, bodyHeight, headerHeight = bodyHeight, listHeight = bodyHeight } = layout;
  const [nested] = useSetting("gitNestedRepos");
  // The repositories found (null: none), the folder they were searched from, and what was read of each.
  const [repos, setRepos] = useState<Repo[] | null>();
  const [base, setBase] = useState(cwd);
  const [states, setStates] = useState<Record<string, RepoState>>({});
  // Load more: all repositories are read, until the viewer restarts.
  const [loadAll, setLoadAll] = useState(false);
  // Selection and each file's scroll position survive switching files and restarting the viewer.
  const positions = usePositions(cwd, "git");
  const [selectedKey, setSelectedKey] = useState<string | undefined>(positions.selected);
  const [diffText, setDiffText] = useState("");
  const [showFile, setShowFile] = useState(false);
  const [wrap, setWrap] = useSetting("wrap");
  const focused = useFocused();
  const [hscroll, setHscroll] = useState(0);
  const [content, setContent] = useState<FileContent>();
  // The last commits and details of the selected repository entry, with the root they were read from.
  const [selectedRepo, setSelectedRepo] = useState<{ root: string; commits: Commit[]; head?: string } & RepoDetails>();
  const selectedRepoRef = useRef(selectedRepo);
  selectedRepoRef.current = selectedRepo;
  const [error, setError] = useState<string>();
  // Marked entries of the project, by key.
  const favorites = useFavorites(cwd, "files");
  const [flash, setFlash] = useState<string>();
  const [isDoubleClick] = useState(() => doubleClicks());
  const showFileRef = useRef(showFile);
  showFileRef.current = showFile;

  const items = useMemo(() => gitEntries(repos ?? [], states, loadAll), [repos, states, loadAll]);
  const shownRepos = repos ? (loadAll ? repos : repos.slice(0, REPO_LIMIT)) : [];
  // Every repository shown has been read: only then a selection that is gone moves on.
  const ready = repos === null || (repos !== undefined && shownRepos.every((r) => states[r.root]));
  const selectedIndex = Math.max(0, items.findIndex((e) => keyOf(e) === selectedKey));
  const labelOf = (repo: Repo) => repoLabel(repo, base, states[repo.root]?.branch, states[repo.root]?.operation);
  // An entry is found by its path from the base, so also by its repository's; its details are the path it was renamed from, its status and branch.
  const filter = useListFilter({
    items,
    text: (e) =>
      isLoadMore(e)
        ? { list: "", details: "" }
        : e.file
          ? { list: e.key, details: haystack([e.file.oldPath, STATUS_LABEL[e.file.status], labelOf(e.repo)]) }
          : // The separator stays while its name or one of its files matches.
            { list: haystack([labelOf(e.repo), ...(states[e.repo.root]?.files ?? []).map((f) => fileKey(e.repo, f.path))]), details: "" },
    selected: selectedIndex,
    select: (i) => select(i),
    layout,
    onTyping,
    keep: (e) => isLoadMore(e),
    marked: (e) => isEntry(e) && e.file !== undefined && favorites.isMarked(e.key),
    restoreCopy: positions.pinned ? (e) => keyOf(e) === positions.selected : undefined,
  });
  const picked = filter.none ? undefined : items[selectedIndex];
  const current = isEntry(picked) ? picked : undefined;
  const onLoadMore = isLoadMore(picked);
  const currentFile = current?.file;
  const currentState = current && states[current.repo.root];

  // The refresh keeps the selected entry, also the one restored before the list was read.
  const currentRef = useRef(current);
  currentRef.current = current;
  const reposRef = useRef<Repo[] | null | undefined>(undefined);
  const loadAllRef = useRef(loadAll);
  loadAllRef.current = loadAll;
  useEffect(() => {
    if (selectedKey !== LOAD_MORE_KEY) positions.select(selectedKey, undefined, filter.copySelected);
  }, [selectedKey, filter.copySelected]);
  // The refresh running, which another one waits for instead of starting a second.
  const running = useRef<Promise<void> | undefined>(undefined);
  // The timer at the right of the header's rule, counted down once a second while the view is shown.
  const [pollTimes, setPollTimes] = useState<PollTimes>({});
  const [, setNow] = useState(() => Date.now());
  // Reads at once and plans the next poll from its end (the click on the timer, F5); undefined while hidden.
  const pollNow = useRef<(() => Promise<void>) | undefined>(undefined);

  /**
   * Reads the repositories: with `discover` it searches for them first, with `all`
   * it reads every one shown, else only the first `REPO_LIMIT` and the selected one's.
   */
  const refresh = useCallback(
    async (opts: { discover?: boolean; all?: boolean }) => {
      if (running.current) return running.current;
      const start = Date.now();
      setPollTimes((t) => ({ ...t, startedAt: start }));
      const run = load(opts);
      running.current = run;
      try {
        await run;
      } finally {
        running.current = undefined;
        setPollTimes((t) => ({ lastMs: Date.now() - start, nextAt: t.nextAt }));
      }
    },
    [cwd, nested],
  );

  /**
   * Reads a repository's last commits and what changes often (`repoLive`), with `withInfo` also what
   * rarely does (`repoInfo`, else kept from before), if it is still the selected entry once they
   * arrive; unchanged ones keep the preview as it is. Without `withInfo`, commits, `describe` and
   * the commit count are kept while HEAD is still `head`.
   */
  const readSelectedRepo = async (root: string, withInfo: boolean, head?: string) => {
    const dirs = await gitDirs(root);
    const prior = selectedRepoRef.current;
    const same = !withInfo && head !== undefined && prior?.root === root && prior.head === head ? prior : undefined;
    const [commits, live, info] = await Promise.all([
      same ? same.commits : recentCommits(root, COMMIT_LIMIT + 1),
      repoLive(root, dirs, undefined, same?.live),
      withInfo ? repoInfo(root, dirs) : undefined,
    ]);
    const entry = currentRef.current;
    if (!entry || entry.file || entry.repo.root !== root) return;
    setSelectedRepo((prev) => {
      const next = { root, commits, head, live, info: info ?? (prev?.root === root ? prev.info : undefined) };
      return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
    });
  };

  const load = async ({ discover, all }: { discover?: boolean; all?: boolean }) => {
    let list = reposRef.current;
    if (discover || list === undefined) {
      const found = await findRepos(cwd, nested);
      list = found.repos.length > 0 ? found.repos : null;
      if (JSON.stringify(list) !== JSON.stringify(reposRef.current)) {
        reposRef.current = list;
        setRepos(list);
      }
      setBase(found.base);
    }
    if (!list) return;
    const shown = loadAllRef.current ? list : list.slice(0, REPO_LIMIT);
    const selectedRoot = currentRef.current?.repo.root;
    const targets = shown.filter((r, i) => all || i < REPO_LIMIT || r.root === selectedRoot);
    const read = await Promise.all(targets.map(async (r) => [r.root, await readRepo(r, list)] as const));
    setStates((prev) => {
      let next = prev;
      for (const [root, state] of read) {
        if (JSON.stringify(prev[root]) === JSON.stringify(state)) continue;
        if (next === prev) next = { ...prev };
        next[root] = state;
      }
      return next;
    });
    // The selected file may have changed again since it was shown, a selected repository got new commits.
    const entry = currentRef.current;
    const state = entry && read.find(([root]) => root === entry.repo.root)?.[1];
    if (entry && !entry.file) await readSelectedRepo(entry.repo.root, discover === true, state?.branch?.head);
    const file = entry?.file && state?.files.find((f) => f.path === entry.file!.path);
    if (!entry || !file) return setError(undefined);
    try {
      setDiffText(await fileDiff(entry.repo.root, file));
      if (showFileRef.current) {
        const next = await fileContent(entry.repo.root, file);
        setContent((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
      }
      setError(undefined);
    } catch (err) {
      setError((err as Error).message.split("\n")[0]);
    }
  };

  // A selection that is gone (committed, reverted, a repository removed) moves to the first entry;
  // after load more, to the first one of the repositories read since.
  useEffect(() => {
    if (!ready || items.some((e) => keyOf(e) === selectedKey)) return;
    const after = selectedKey === LOAD_MORE_KEY && repos ? repos[REPO_LIMIT]?.root : undefined;
    const next = items.find((e) => isEntry(e) && e.repo.root === after) ?? items.find(isEntry);
    setSelectedKey(next ? keyOf(next) : undefined);
  }, [ready, items, selectedKey]);

  // F5: the repositories are searched again (e.g. after git init or a clone), then all are read.
  useOnReload(({ done }) => {
    let cancelled = false;
    void (async () => {
      try {
        await running.current;
        if (!cancelled) await (pollNow.current ? pollNow.current() : refresh({ discover: true, all: true }));
      } finally {
        // Also when it failed: F5 is refused while a reload runs.
        done();
      }
    })();
    return () => {
      cancelled = true;
    };
  });

  // Poll only while visible; Claude edits files between prompts, so this keeps the view current.
  // The next poll is planned once the last one is done, so slow reads never run back to back.
  useEffect(() => {
    if (!active) return;
    let tick = 0;
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    const poll = async (opts: { discover?: boolean; all?: boolean }) => {
      clearTimeout(timer);
      setPollTimes((t) => ({ ...t, nextAt: undefined }));
      const start = Date.now();
      try {
        await refresh(opts);
      } finally {
        if (!stopped) {
          tick++;
          const pause = Math.max(TIMING.gitPoll, POLL_PAUSE_FACTOR * (Date.now() - start));
          setPollTimes((t) => ({ ...t, nextAt: Date.now() + pause }));
          timer = setTimeout(() => void poll({ discover: tick % DISCOVER_EVERY === 0, all: tick % SLOW_EVERY === 0 }), pause);
        }
      }
    };
    pollNow.current = () => poll({ discover: true, all: true });
    void poll({ discover: true, all: true });
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      stopped = true;
      pollNow.current = undefined;
      clearTimeout(timer);
      clearInterval(clock);
    };
  }, [active, refresh]);

  /** The click on the timer: reads git at once like F5, unless it reads already. */
  const onRuleClick = (col: number) => {
    if (col < previewWidth - stringWidth(ruleTail(previewWidth, ruleLabel, timerTexts))) return;
    if (!running.current) void pollNow.current?.();
  };

  // Load the diff as soon as the selection changes instead of waiting for the next poll.
  useEffect(() => {
    if (!current || !currentFile) return setDiffText("");
    let cancelled = false;
    fileDiff(current.repo.root, currentFile).then(
      (text) => !cancelled && setDiffText(text),
      (err: Error) => !cancelled && setError(err.message.split("\n")[0]),
    );
    return () => {
      cancelled = true;
    };
  }, [current?.key]);

  // The whole file is only read while that view is open.
  useEffect(() => {
    setContent(undefined);
    if (!current || !currentFile || !showFile) return;
    let cancelled = false;
    fileContent(current.repo.root, currentFile).then(
      (c) => !cancelled && setContent(c),
      (err: Error) => !cancelled && setError(err.message.split("\n")[0]),
    );
    return () => {
      cancelled = true;
    };
  }, [current?.key, showFile]);

  // A repository entry shows its last commits and details, read at once when it is selected and again with each refresh.
  const repoRoot = current && !currentFile ? current.repo.root : undefined;
  const repoRead = repoRoot && selectedRepo?.root === repoRoot ? selectedRepo : undefined;
  const commits = repoRead?.commits;
  useEffect(() => {
    if (repoRoot) void readSelectedRepo(repoRoot, true);
  }, [repoRoot]);

  // The whole file closes when the selection is no file.
  useEffect(() => {
    if (showFile && !currentFile && ready) toggleFile(false);
  }, [showFile, currentFile, ready]);

  const ruleLabel = headerRuleLabel(currentFile !== undefined, showFile);
  const timerTexts = pollTexts(pollTimes, Date.now());
  const header = useMemo(() => {
    if (!current) return [];
    const full = currentFile
      ? fileHeader(currentFile, current.key, previewWidth, showFile, timerTexts)
      : repoHeader(current.repo, currentState, repoRead?.live, previewWidth, timerTexts);
    const fitted = fitHeader(full, headerHeight);
    // Keep the labelled rule even when the header had to be shortened.
    return fitted.length < full.length ? [...fitted.slice(0, -1), full.at(-1)!] : fitted;
  }, [current, currentFile, currentState, repoRead?.live, previewWidth, headerHeight, showFile, timerTexts.join("|")]);
  const rendered = useMemo(() => {
    if (onLoadMore && repos) return { ...message(""), lines: loadMoreLines(repos.length, base, loadAll) };
    if (!current) return message("");
    if (!currentFile) return { ...message(""), lines: repoLines(currentState, commits, repoRead) };
    return showFile
      ? renderContent(content, diffText, currentFile.path, previewWidth, wrap)
      : renderDiff(parseDiff(diffText), currentFile.path, previewWidth, wrap);
  }, [diffText, content, current?.key, currentState, repoRead, onLoadMore, repos, base, loadAll, previewWidth, showFile, wrap]);
  const viewport = bodyHeightBelow(header, bodyHeight);
  // The diff and the whole file of a file each keep their own position.
  const scroll = positions.scroll(current && (showFile ? `${current.key}#file` : current.key), rendered.lines.length, viewport);

  // How far unwrapped lines can be shifted until the longest one ends at the right edge.
  const maxHscroll = useMemo(
    () => (wrap ? 0 : Math.max(0, ...rendered.lines.map((l) => stringWidth(l))) - previewWidth),
    [rendered, wrap, previewWidth],
  );
  const shift = (delta: number) => setHscroll((h) => Math.max(0, Math.min(maxHscroll, h + delta)));

  const select = (index: number) => {
    const item = items[Math.max(0, Math.min(items.length - 1, index))];
    if (!item || keyOf(item) === selectedKey) return;
    setSelectedKey(keyOf(item));
    setHscroll(0);
  };
  const toggleFile = (open: boolean) => {
    setShowFile(open);
    onFileOpen?.(open);
    setHscroll(0);
  };
  /** Load more: the repositories past the first ones are read from now on. */
  const loadMore = () => {
    if (loadAll) return;
    setLoadAll(true);
    loadAllRef.current = true;
    void (async () => {
      await running.current;
      await refresh({ all: true });
    })();
  };
  /** Selects the next or previous marked entry. */
  const jumpMark = (dir: 1 | -1) => {
    const target = filter.nextMark(dir);
    if (target !== undefined) select(target);
  };
  const notify = (msg: string) => {
    setFlash(msg);
    setTimeout(() => setFlash(undefined), 2000);
  };
  /** Opens the selected file as it is now in the app the system uses for it, or the folder of a repository without changes. */
  const openExternal = () => {
    if (!current) return;
    const target = currentFile ? join(current.repo.root, currentFile.path) : current.repo.root;
    const name = currentFile ? current.key : current.repo.rel || basename(base);
    if (!existsSync(target)) return notify(`${name} no longer exists`);
    openInDefaultApp(target);
    notify(`opened ${name}`);
  };
  const jumpHunk = (dir: 1 | -1) => {
    const starts = rendered.hunkStarts;
    // Once scrolled, the first row is the "▲ more" indicator, so the first readable line is one further down.
    const top = scroll.scroll > 0 ? scroll.scroll + 1 : 0;
    const target = dir === 1 ? starts.find((s) => s > top) : [...starts].reverse().find((s) => s < top);
    // Scroll one line less so the hunk header lands below the indicator.
    if (target !== undefined) scroll.set(Math.max(0, target - 1));
  };

  useInput(
    (input, key) => {
      if (filter.handleKey(input, key)) return;
      // Checked first because plain ↑/↓ switch files.
      const mark = markKeys(input, key);
      if (mark === "toggle") {
        if (!currentFile) return;
        if (favorites.isMarked(current!.key)) filter.unmarking(selectedIndex);
        return favorites.toggle(current!.key);
      }
      if (mark) return jumpMark(mark);
      const sideways = sidewaysKey(key);
      if (sideways) return shift(sideways * HSCROLL_STEP);
      if (input === "w") {
        setWrap((w) => !w);
        return setHscroll(0);
      }
      const nav = { ...filter.nav, scroll, page: viewport - 2 };
      if (handleNavigation(input, key, nav)) return;
      if (key.return && onLoadMore) return loadMore();
      if (key.return && current) return openExternal();
      if (key.escape && showFile) return toggleFile(false);
      if (input === "]") return jumpHunk(1);
      if (input === "[") return jumpHunk(-1);
    },
    { isActive: active && !filter.open },
  );
  useCtrlEnter(() => currentFile && toggleFile(!showFile), active && !filter.open);

  const entries = items.filter(isEntry);
  const changed = entries.filter((e) => e.file);
  const markedCount = changed.filter((e) => favorites.isMarked(e.key)).length;
  const totals = changed.reduce((acc, e) => [acc[0] + (e.file!.added ?? 0), acc[1] + (e.file!.removed ?? 0)], [0, 0]);
  // Files only: the entries of repositories without changes are none.
  const isFile = (i: number) => isEntry(items[i]) && (items[i] as GitEntry).file !== undefined;
  const fileCount = filter.shown ? `${filter.shown.filter(isFile).length}/${changed.length}` : String(changed.length);

  let preview;
  if (repos === null)
    preview = (
      <Text dimColor>
        {nested ? `No git repository in ${cwd} or up to ${REPO_DEPTH} levels below` : `${cwd} is not inside a git repository`}
      </Text>
    );
  else if (error && currentFile) preview = <Text color="red">git: {error}</Text>;
  else if (filter.none) preview = <Text dimColor>No file matches the filter</Text>;
  else if (!current && !onLoadMore) preview = <Text dimColor>{repos === undefined ? "Loading…" : "Working tree clean"}</Text>;
  else
    preview = (
      <Preview
        onWheel={(d) => scroll.by(d)}
        header={header}
        lines={rendered.lines}
        scroll={scroll.scroll}
        width={previewWidth}
        height={bodyHeight}
        hscroll={Math.min(hscroll, maxHscroll)}
        frozen={rendered.gutterWidth}
        pinned={showFile ? [] : rendered.hunkStarts}
        onRuleClick={onRuleClick}
      />
    );

  const readMore = repos ? repos.slice(REPO_LIMIT).filter((r) => states[r.root]).length : 0;
  return (
    <>
    <Screen
      layout={layout}
      mode="git"
      status={
        <Text dimColor={!focused}>
          <BranchInfo status={currentState?.branch} bold={focused} />
          {repos && repos.length > 1 && `${repos.length} repos · `}
          {fileCount} files · <Text color="green">+{totals[0]}</Text> <Text color="red">-{totals[1]}</Text>
          {current && ` · ${scroll.position}`}
          {markedCount > 0 && <Text color="yellow"> · ★ {markedCount}</Text>}
          {!wrap && hscroll > 0 && ` · → ${Math.min(hscroll, maxHscroll)} cols`}
        </Text>
      }
      list={
        <List
          onPick={select}
          onClick={(i) => {
            if (isLoadMore(items[i])) return loadMore();
            if (isDoubleClick(i)) openExternal();
          }}
          items={items}
          shown={filter.shown}
          pinned={filter.pinned}
          filter={filter.banner}
          selected={selectedIndex}
          height={listHeight}
          empty={filter.empty ?? (repos === undefined || !ready ? "Loading…" : "No changes")}
          itemKey={keyOf}
          render={(e, isSelected, pinnedCopy) => {
            if (isLoadMore(e)) return <LoadMoreRow progress={loadAll && repos ? { done: readMore, total: repos.length - REPO_LIMIT } : undefined} />;
            // A repository's entry is its separator.
            if (!e.file)
              return (
                // An operation in progress (rebase, merge…) makes the separator yellow, so it shows from afar.
                <Text dimColor={!isSelected && !states[e.repo.root]?.operation} color={states[e.repo.root]?.operation ? "yellow" : undefined}>
                  <EntryText text={ruleText(labelOf(e.repo), listWidth)} width={listWidth} selected={isSelected} active={active} />
                </Text>
              );
            const marked = favorites.isMarked(e.key);
            // A pinned copy stands apart from its repository's separator, so it names the repository.
            const prefix = pinnedCopy && e.repo.rel ? `${e.repo.rel}/` : "";
            const f = e.file;
            const counts = f.added !== undefined ? ` +${f.added} -${f.removed}` : "";
            const nameWidth = Math.max(4, listWidth - 2 - counts.length - (marked ? 2 : 0));
            return (
              <>
                {marked && <Star />}
                <Text color={STATUS_COLOR[f.status]}>{f.status} </Text>
                <EntryText text={prefix + f.path} width={nameWidth} selected={isSelected} active={active} />
                <Text dimColor>{counts}</Text>
              </>
            );
          }}
        />
      }
      preview={preview}
      footer={flash ?? [
        ...(items.length > 0 ? [{ text: "↑↓ file", priority: 4 }] : []),
        { text: "PgUp/Dn scroll", priority: 1 },
        ...(wrap ? [] : [{ text: "Alt←→ side", priority: 4 }]),
        // A repository's separator has no diff of its own: no whole file, no hunks, no mark.
        ...(currentFile || showFile ? [{ text: "^↵ file", on: showFile }] : []),
        ...(onLoadMore ? [{ text: "↵ more", priority: 1 }] : current ? [{ text: "↵ open", priority: 1 }] : []),
        ...markFooter(currentFile !== undefined && favorites.isMarked(current?.key), markedCount, currentFile !== undefined),
        ...filter.footer,
        ...(currentFile ? [{ text: showFile ? "[/] change" : "[/] hunk" }] : []),
        { text: "w wrap", on: wrap, priority: 2 },
        { text: "F5 git", priority: 2 },
      ]}
    />
    {filter.dialog}
    </>
  );
}
