import { homedir } from "node:os";
import { basename } from "node:path";
import { Text } from "ink";
import stringWidth from "string-width";
import { detectTerminal, TERMINAL_NAMES } from "../open.js";
import { ownSettingsFile } from "../settings.js";
import { AUTHOR, LICENSE, VERSION } from "../version.js";
import { paneSwitchKey } from "./focus.js";
import { Dialog, type Layout, type Mode } from "./layout.js";
import { RC_VIEWER_LEGEND, legendLines, LEGENDS } from "./legend.js";

/** The dialog's pages: the keys of the view, or what the marks of its list mean. */
export type InfoPage = "keys" | "legend";

interface Props {
  layout: Layout;
  mode: Mode;
  cwd: string;
  /** Transcript of the shown session. */
  path?: string;
  /** Git repository root; null outside a repository, undefined while unknown. */
  gitRoot?: string | null;
  /** A viewer of one session (`--session`, `--remote`): only the chat and its settings, and it does not move or restart. */
  oneSession?: boolean;
  /** The page shown; ← → and Tab switch. */
  page?: InfoPage;
  /** The Remote Control Viewer (`cco rc-viewer`): its three columns in place of the chat, and its two views. */
  rcViewer?: boolean;
  /** Whether `e` opens the prompt editor: only beside a Claude Code the focus can go back to. */
  editor?: boolean;
}

/** Keys all lists share; each view lists them first. */
const LIST_KEYS = (entry: string): [string, string][] => [
  ["↑↓", `previous / next ${entry}`],
  ["Home End g G", `first / last ${entry}`],
  ["Space", `mark ${entry} ★`],
  ["⇧↑↓", "previous / next marked"],
  ["^F", "filter the list (again: clear)"],
  ["PgUp PgDn", "scroll by page"],
  ["Alt↑↓", "scroll by line"],
  ["Alt Home End", "top / bottom"],
];

const COMMON_KEYS: [string, string][] = [
  ["1 – 6", "chat / changes / plan / sessions / monitor / settings"],
  ["Tab → ⇧Tab ←", "next / previous view"],
  ["click wheel", "select, open a link / scroll"],
  ["F5 ^R", "reload this view"],
  ["p", "move: right / left / window"],
  ["r", "restart the viewer"],
  ["e", "write a prompt for Claude Code"],
  ["i", "this info"],
  ["q", "quit"],
];

/** Keys of each view, shown in two columns. */
const KEYS: Record<Mode, [string, string][]> = {
  chat: [
    ...LIST_KEYS("turn"),
    ["s", "newest / oldest first"],
    ["↵", "full prompt"],
    ["Alt End", "jump to bottom"],
    ["f", "follow mode"],
    ["t", "tools: off / compact / full"],
    ["h", "thinking"],
    ["w", "wrap lines"],
    ["Alt←→", "scroll sideways"],
    ["c", "copy Markdown"],
    ["o", "list images and screenshots"],
    ["a A", "next / previous subagent"],
    ...COMMON_KEYS,
  ],
  git: [
    ...LIST_KEYS("file"),
    ["^↵", "whole file / diff"],
    ["↵ 2×click", "open in its app"],
    ["[ ]", "previous / next hunk"],
    ["w", "wrap lines"],
    ["Alt←→", "scroll sideways"],
    ...COMMON_KEYS,
  ],
  plan: [
    ...LIST_KEYS("plan"),
    ["s", "newest / oldest first"],
    ["↵", "changes to previous"],
    ["w", "wrap lines"],
    ["Alt←→", "scroll sideways"],
    ["c", "copy the plan"],
    ...COMMON_KEYS,
  ],
  sessions: [
    ...LIST_KEYS("session"),
    ["↵", "resume, move, export, import…"],
    ["c", "copy resume command"],
    ["d Del", "move to trash"],
    ["u", "undo / restore"],
    ["T", "trash on / off"],
    ["a", "all projects / this one"],
    ["x X", "delete / empty trash"],
    ["k ↑ top", "the Remote Control Viewer: open / to the front"],
    ...COMMON_KEYS,
  ],
  settings: [
    ...LIST_KEYS("setting"),
    ["↵", "next value / update"],
    ["r", "back to the default"],
    ["R", "reset all"],
    ...COMMON_KEYS.filter(([k]) => k !== "r"),
  ],
  monitor: [
    ...LIST_KEYS("day"),
    ["↵", "chart / table of responses"],
    ["v", "overall / speed / wait / responses"],
    ["m", "model"],
    ...COMMON_KEYS,
  ],
  todo: [
    ...LIST_KEYS("list"),
    ["↵ esc", "items / back to the lists"],
    ["↵ in items", "send the item to Claude"],
    ["␣ x o", "done, on to the next / same / open"],
    ["␣ ⇧↑↓ s ^F", "in the lists: mark ★ / next marked / order / filter"],
    ["a m d", "add, edit, delete"],
    ["J K", "move the item down, up"],
    ["m d", "rename, delete the list"],
    ["T in Chat", "to-do list from the answer"],
    ...COMMON_KEYS,
  ],
  accounts: [
    ...LIST_KEYS("account"),
    ["↵ s", "actions / order: email → folder → last used"],
    ["d T", "to the trash / trash on, off"],
    ["u x X", "undo, restore / delete / empty trash"],
    ...COMMON_KEYS,
  ],
};

/** In every view of the Remote Control Viewer: a new session (also a click on the tab 9). */
const RC_VIEWER_NEW_KEY: [string, string] = ["^N 9", "everywhere: start a new session"];

/** The keys of the Remote Control Viewer's three columns. */
const RC_VIEWER_INFO_KEYS: [string, string][] = [
  ["← →", "column: sessions / turns / chat"],
  ["↑↓", "previous / next in the column"],
  ["Home End", "first / last"],
  ["n", "next waiting / just finished"],
  ["↵", "sessions: what to do with it"],
  ["␣ click", "write a prompt (Tab back, Esc Esc clear)"],
  ["Alt+l", "lock the prompt line: the keys stay there 🔒"],
  ["⇧ ^ Alt ↑↓", "everywhere: session / turn / answer"],
  ["Alt+key ^F", "everywhere: a column's key (Alt+t tools)"],
  ["e", "prompt editor, with images (into the prompt line)"],
  ["↵ (turns)", "full prompt"],
  ["PgUp PgDn", "scroll the chat"],
  ["< > |", "width of the column's list"],
  ["u", "whose usage windows (or a click on them)"],
  ["t h w", "tools / thinking / wrap"],
  ["c", "copy Markdown"],
  ["a A", "next / previous subagent"],
  ["o", "list images and screenshots"],
  ["1 – 4 Tab", "Remote Control / sessions / monitor / settings"],
  RC_VIEWER_NEW_KEY,
  ["click wheel", "select, focus a column / scroll"],
  ["F5 ^R", "reload"],
  ["r", "restart with the version installed"],
  ["i", "this info"],
  ["q", "quit"],
];
/** The Remote Control Viewer's three views, in place of the six. */
const RC_VIEWER_VIEW_KEYS: [string, string] = ["1 – 4 Tab", "Remote Control / sessions / monitor / settings"];
/** In the Remote Control Viewer's Sessions, k and the row above the list show the session in its Remote Control view. */
const RC_VIEWER_SESSIONS_K: [string, string] = ["k ↑ top", "show it in Remote Control (1)"];
/** Its Monitor reads every account: a picks one. */
const RC_VIEWER_ACCOUNT_KEY: [string, string] = ["a", "account"];

/** The keys a viewer of one session does not have. */
const VIEWER_KEYS = new Set(["Tab → ⇧Tab ←", "p", "r"]);
/** Its two views, in place of the six. */
const VIEWER_VIEW_KEYS: [string, string] = ["1 6 ← →", "chat / settings"];
/** From its prompt line, Alt with a chat key does what the key does (`CHAT_ALT_KEYS`), Ctrl+F filters. */
const VIEWER_ALT_KEY: [string, string] = ["Alt+key ^F", "from the prompt line: the chat's key"];
const VIEWER_LOCK_KEY: [string, string] = ["Alt+l", "lock the prompt line: the keys stay there 🔒"];

const VIEW_TITLES: Record<Mode, string> = { chat: "Chat", git: "Changes", plan: "Plan", sessions: "Sessions", settings: "Settings", monitor: "Monitor", accounts: "Accounts", todo: "Todo" };

const MAX_WIDTH = 78;
const LABEL_WIDTH = 11;
const KEY_WIDTH = 13;

/** Replaces the home directory with ~. */
function tilde(path: string): string {
  const home = homedir();
  return path.toLowerCase().startsWith(home.toLowerCase()) ? "~" + path.slice(home.length) : path;
}

/** Keeps the end of `text`, which is the telling part of a path. */
function truncateStart(text: string, width: number): string {
  if (stringWidth(text) <= width) return text;
  let out = "";
  for (const ch of [...text].reverse()) {
    if (stringWidth(ch + out) > width - 1) break;
    out = ch + out;
  }
  return "…" + out;
}

function terminalName(): string {
  const terminal = detectTerminal();
  return terminal ? TERMINAL_NAMES[terminal] : "other";
}

/**
 * Modal box centred over the view: version, what is being shown, where the
 * data comes from, and the keys of the current view; on its second page, what
 * the marks of the view's list mean.
 */
export function InfoDialog({ layout, mode, cwd, path, gitRoot, oneSession = false, page = "keys", rcViewer = false, editor = true }: Props) {
  const width = Math.min(MAX_WIDTH, layout.columns - 4);
  // Border (2) and padding (2).
  const inner = width - 4;
  const valueWidth = inner - LABEL_WIDTH;

  const row = (label: string, value: string) => (
    <Text key={label} wrap="truncate">
      <Text dimColor>{label.padEnd(LABEL_WIDTH)}</Text>
      {truncateStart(value, valueWidth)}
    </Text>
  );
  const heading = (text: string) => (
    <Text key={`heading:${text}`} bold color="cyan">
      {text}
    </Text>
  );

  const keys = (
    rcViewer && mode === "chat"
      ? RC_VIEWER_INFO_KEYS
      : oneSession || rcViewer
        ? [
            ...KEYS[mode]
              // The Remote Control Viewer's Monitor restarts it with r, as its first view does.
              .filter(([k]) => !VIEWER_KEYS.has(k) || (rcViewer && mode === "monitor" && k === "r"))
              .flatMap((k) =>
                k[0] === "1 – 6"
                  ? [rcViewer ? RC_VIEWER_VIEW_KEYS : VIEWER_VIEW_KEYS]
                  : rcViewer && k[0] === "k ↑ top"
                    ? [RC_VIEWER_SESSIONS_K]
                    : rcViewer && k[0] === "m" && mode === "monitor"
                      ? [k, RC_VIEWER_ACCOUNT_KEY]
                      : [k],
              ),
            ...(oneSession && mode === "chat" ? [VIEWER_ALT_KEY, VIEWER_LOCK_KEY] : []),
            ...(rcViewer ? [RC_VIEWER_NEW_KEY] : []),
          ]
        : KEYS[mode]
  ).filter(([k]) => editor || k !== "e");
  const title = rcViewer && mode === "chat" ? "Remote Control Viewer" : VIEW_TITLES[mode];
  const half = Math.ceil(keys.length / 2);
  const columnWidth = Math.floor(inner / 2);
  const keyCell = (entry?: [string, string]) =>
    entry ? (
      <>
        <Text color="yellow">{entry[0].padEnd(KEY_WIDTH)}</Text>
        <Text>{entry[1].padEnd(columnWidth - KEY_WIDTH).slice(0, columnWidth - KEY_WIDTH)}</Text>
      </>
    ) : null;

  const keyLines = [
    heading("Session"),
    row("Project", tilde(cwd)),
    row("Session", path ? basename(path, ".jsonl") : "none found"),
    row("Transcript", path ? tilde(path) : "–"),
    ...(rcViewer ? [] : [row("Git repo", gitRoot === undefined ? "…" : gitRoot === null ? "not a git repository" : tilde(gitRoot))]),
    <Text key="gap1"> </Text>,
    heading("Viewer"),
    row("Terminal", `${terminalName()} · ${paneSwitchKey("left")} / ${paneSwitchKey("right")} switch panes`),
    row("Settings", tilde(ownSettingsFile())),
    <Text key="gap2"> </Text>,
    heading(`Keys · ${title}`),
    ...Array.from({ length: half }, (_, i) => (
      <Text key={`k${i}`} wrap="truncate">
        {keyCell(keys[i])}
        {keyCell(keys[half + i])}
      </Text>
    )),
  ];
  const legendPage = [
    heading(`Legend · ${title}`),
    ...legendLines(rcViewer && mode === "chat" ? [...RC_VIEWER_LEGEND, ...LEGENDS.chat] : LEGENDS[mode], inner).map((line, i) => (
      <Text key={`l${i}`} wrap="truncate">
        {line}
      </Text>
    )),
  ];
  const lines = page === "keys" ? keyLines : legendPage;

  // Title, author and blank line + content, plus the border.
  // Title, author, blank line, the tabs and their rule + content, plus the border.
  const height = Math.min(layout.rows - 2, lines.length + 7);
  const heading1 = `cc-outline ${VERSION}`;
  const hint = "i / esc close";
  // The pages as tabs like the top bar's: padded, the open one inverse.
  const tab = (which: InfoPage, label: string) =>
    which === page ? (
      <Text bold inverse>
        {` ${label} `}
      </Text>
    ) : (
      <Text>{` ${label} `}</Text>
    );
  const tabsWidth = stringWidth(" Keys   Legend ");
  const pageHint = "←→ Tab page";

  return (
    <Dialog layout={layout} width={width} height={height}>
      <Text wrap="truncate">
        <Text bold>{heading1}</Text>
        {" ".repeat(Math.max(1, inner - stringWidth(heading1) - stringWidth(hint)))}
        <Text dimColor>{hint}</Text>
      </Text>
      <Text dimColor wrap="truncate">
        by {AUTHOR} · {LICENSE} License
      </Text>
      <Text> </Text>
      <Text wrap="truncate">
        {tab("keys", "Keys")}
        <Text> </Text>
        {tab("legend", "Legend")}
        {" ".repeat(Math.max(1, inner - tabsWidth - stringWidth(pageHint)))}
        <Text dimColor>{pageHint}</Text>
      </Text>
      <Text dimColor wrap="truncate">
        {"─".repeat(inner)}
      </Text>
      {lines}
    </Dialog>
  );
}
