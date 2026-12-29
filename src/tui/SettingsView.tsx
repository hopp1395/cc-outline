import { Text, useInput } from "ink";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { useEffect, useMemo, useRef, useState } from "react";
import sliceAnsi from "slice-ansi";
import stringWidth from "string-width";
import { gatherExtras } from "../statusline/extras.js";
import { isStatusLinePreset, renderStatusLine, sampleInput, STATUS_LINE_VALUES, type StatusInput, type StatusLineSetting } from "../statusline/render.js";
import { applyStatusLine, describeStatusLine, hasOwnStatusLine, readStatusLineState, statusLineInputFile, syncStatusLineSetting } from "../statusline/setup.js";
import { ACCOUNT_DIRS_SEPARATOR, AUTO_OPEN_VALUES, COMPACT_COLUMNS_VALUES, COMPACT_SPLIT_VALUES, COMPACT_VIEW_VALUES, DEFAULT_SETTINGS, defaultSettings, FILTER_IN_VALUES, PLACEMENT_VALUES, RANGE_NAMES, RANGE_VALUES, RC_VIEWER_RANGE_NAMES, RC_VIEWER_RANGE_VALUES, rcViewerCutoff, UPDATE_VALUES, VIEW_SETTINGS, isRcViewer, isRcViewerKey, isSessionViewerKey, ownSettingsFile, rangeStart, readMainSettings, reloadSettings, resetSessionViewerSettings, updateSettings, type ColumnWidth, type CompactView, type ListRange, type Settings, type UpdateMode } from "../settings.js";
import { detectTerminal, TERMINAL_NAMES, type Terminal } from "../open.js";
import { claudeBinDir } from "../addAccount.js";
import { marketplaceSource } from "../accountSetup.js";
import { ACCOUNT_COLORS, ACCOUNT_COLOR_NAMES, avatarOfAccount, colorOfAccount, hasChosenColor, type Account, type AccountColorName } from "../account.js";
import { ALL_AVATAR_PRESETS, DEFAULT_AVATAR, emojiInputHint } from "../avatar.js";
import { AvatarDialog } from "./AvatarDialog.js";
import { legendMark, SESSION_LEGEND } from "./legend.js";
import { filterAccounts, SessionFilterDialog } from "./SessionFilterDialog.js";
import { filterSettings, sessionFilter } from "../sessionFilter.js";
import { otherAccounts } from "../accountContinue.js";
import { AccountContext, useAccountState, type AccountState } from "./useAccount.js";
import { claudeDir, positionsFile, readJson, sessionViewsFile } from "../transcript/locate.js";
import { dayLabel, dayOf } from "./days.js";
import { projectData } from "../projectData.js";
import { ConfirmDialog, type Confirmation } from "./ConfirmDialog.js";
import { currentStep, failureLines, outputTail, REOPEN_BY_HAND, stepText, useProgress, useProgressOpen, type Progress, type ProgressStep } from "./ProgressDialog.js";
import { doubleClicks } from "./openKey.js";
import { useFocused } from "./focus.js";
import { haystack } from "../filter.js";
import { bold, dim, EntryText, handleNavigation, List, LIST_WIDTHS, markFooter, markKeys, previewHeader, rule, Screen, Star, type FooterItem, type Layout } from "./layout.js";
import { bodyHeightBelow, fitHeader, Preview } from "./Preview.js";
import { useFavorites } from "./useFavorites.js";
import { isReloadKey, useOnReload } from "./reload.js";
import { useListFilter } from "./useListFilter.js";
import { usePositions } from "./usePositions.js";
import { useSettings } from "./useSetting.js";
import { useQuota, type QuotaState } from "./useQuota.js";
import { quotaLines } from "./quotaLines.js";
import { levelOf, percentOf } from "../remote/usage.js";
import { LEVEL_COLOR } from "./UsageText.js";
import { ownSession, useAccountFlow } from "./useAccountFlow.js";
import { renderMarkdown } from "../render/markdown.js";
import { wrapRows } from "../render/wrapMap.js";
import { codeSpan } from "../render/terminal.js";
import { countFindings, countText, diagnoseGroup, DOCTOR_GROUPS, repairsOf, repairSteps, reportLines, runRepairs, type DoctorGroup, type Finding, type RepairResult } from "../doctor.js";
import { compareVersions, installedVersion, packageRoot, remainingCommands, UPDATE_STEPS, type Release } from "../update.js";
import { VERSION } from "../version.js";
import { useClipboard } from "./useClipboard.js";
import { useUpdateInfo, type Update, type UpdateRun } from "./useUpdate.js";
import { TIMING } from "../timing.js";
import { claudeSettingsFile, editorCommand, readEditorSetup, removeEditor, setUpEditor, type EditorSetup } from "../promptEdit.js";

interface Props {
  layout: Layout;
  /** The view takes keys. */
  active: boolean;
  /** Reports whether a confirmation is open; the app then leaves all keys to it. */
  onModal?: (open: boolean) => void;
  /** The filter dialog opened or closed. */
  onTyping?: (typing: boolean) => void;
  cwd: string;
  /** Deletes the project's saved data and reloads the views (App). */
  onResetData?: () => void;
  /** Reopens the viewer where it is (Reset: restart), showing the restart's progress; none for a viewer started with --session, which does not move. */
  onRestart?: () => void;
  /** An entry to select, asked for from outside (`releases`: /cco:releases; `update`: a click on the top bar), with `ask` also the update's confirmation (setting update: auto). */
  select?: { key: string; at: number; ask?: boolean };
  /** The transcript of the viewer's session, which can continue in another account; undefined with `noSession` saying why. */
  sessionPath?: string;
  noSession?: string;
  /** The Claude Code process the viewer belongs to. */
  claudePid?: number;
  /** A viewer of one session: only the settings it keeps for itself (`SESSION_VIEWER_KEYS`), and their own resets. */
  oneSession?: boolean;
}

/** The entries of the Reset group below the settings: actions, run with Enter after a confirmation. */
interface ResetAction {
  id: "doctor" | "settings" | "data" | "restart" | "main" | "editor";
  label: string;
  description: string;
}

export const RESET_ACTIONS: ResetAction[] = [
  {
    id: "restart",
    label: "restart the viewer",
    description:
      "Closes the viewer and opens it again in the same place and view, with the version of cco installed now: after an update by hand (`npm install -g`, a rebuild of a linked checkout) or when it misbehaves. The plugin's hooks and commands are loaded by Claude Code; they change only when Claude Code restarts. `r` in the other views does the same. Asks first unless confirm quit is off.",
  },
  {
    id: "doctor",
    label: "doctor: check and repair",
    description:
      "Checks what cco needs: the installation (npm, the plugin and its version, the path the plugin starts cco by), cco's files in `~/.claude/cco` (of processes that have ended, unfinished writes, files that are no valid JSON, the trash), the settings, the terminal and whether the plugin's hooks run. `Enter` asks, then checks; nothing is changed by that. The report shows below, and `Enter` then offers to repair what it can; some findings name a command to run yourself. `cco doctor` in a shell does the same (`--fix` repairs), `/cco:doctor` shows the report in Claude Code.",
  },
  {
    id: "editor",
    label: "Ctrl+G: cco's prompt editor",
    description:
      "`Ctrl+G` in Claude Code opens its prompt line in an external editor, Notepad on Windows unless `VISUAL` or `EDITOR` names another. Set up, it opens cco's prompt editor instead: in the viewer next to Claude Code (Windows Terminal with the viewer right or left, tmux), else in Claude Code's own pane. Its text goes back into Claude Code's prompt line, where `Enter` sends it. `Enter` here asks, then sets `VISUAL` in the `env` of Claude Code's `settings.json` (a copy of the file before goes next to it, `settings.json.cco-backup`), or takes it out again; Claude Code reads it when it starts. `e` in the viewer opens the same editor without it.",
  },
  {
    id: "settings",
    label: "all settings to default",
    description: "Sets every setting above back to its default and removes the marks ★ of the settings. `R` does the same from any setting; `r` resets only the selected one.",
  },
  {
    id: "data",
    label: "saved data of this project",
    description:
      "Deletes what cco remembers for this project: the marks ★ of turns, files, plans, sessions and days, the selected entry and scroll position of every list, the view and placement of each session, and whether the viewer was open when Claude Code last exited. The settings stay, and nothing of Claude Code is touched: transcripts, sessions and git are as before. The views reload empty.",
  },
];

/** The Reset group of a viewer of one session: its own settings back to the default, or to the project's viewer's. */
export const SESSION_RESET_ACTIONS: ResetAction[] = [
  {
    id: "settings",
    label: "all settings to default",
    description:
      "Sets every setting above back to its default and removes their marks ★, in every viewer of one session. The project's viewer keeps its own settings. `R` does the same from any setting; `r` resets only the selected one.",
  },
  {
    id: "main",
    label: "settings of the project's viewer",
    description:
      "Takes the values the project's viewer has now for every setting above, as the first viewer of one session did, in every viewer of one session. From then on they are apart again: what changes in one does not change in the other.",
  },
];

/** The Reset group of the Remote Control Viewer (`cco rc-viewer`): a restart, its own settings back to the default, or to the project's viewer's. */
export const RC_VIEWER_RESET_ACTIONS: ResetAction[] = [
  {
    id: "restart",
    label: "restart the Remote Control Viewer",
    description:
      "Closes the Remote Control Viewer and opens it again in its window, with the version of cco installed now: after an update by hand (`npm install -g`, a rebuild of a linked checkout) or when it misbehaves. It starts afresh: no session is selected, and the time each session has been in its state counts from 0. Prompts written but not sent are lost, so it then always asks first; else only unless confirm quit is off. `r` in the Remote Control Viewer does the same. Started by hand in a terminal, not by cco, it cannot reopen itself: close it with `q` and start `cco rc-viewer` again.",
  },
  {
    id: "settings",
    label: "all settings to default",
    description:
      "Sets every setting above back to its default and removes their marks ★. The project's viewer and the viewers of one session keep their own settings. `R` does the same from any setting; `r` resets only the selected one.",
  },
  {
    id: "main",
    label: "settings of the project's viewer",
    description:
      "Takes the values the project's viewer has now for every setting above that it has too, as the Remote Control Viewer did when it first started. From then on they are apart again: what changes in one does not change in the other.",
  },
];

/** The settings this process lists: the Remote Control Viewer's or a viewer of one session's own (`oneSession`), else the project's viewer's. */
function listedRows(oneSession: boolean): Row[] {
  if (!oneSession) return SETTING_ROWS;
  const own = SETTING_ROWS.filter((r) => (isRcViewer() ? isRcViewerKey(r.key) : isSessionViewerKey(r.key)));
  // Its own rows go after the chat's, before the Monitor's (the Remote Control Viewer's second view) and Settings'.
  const settings = own.findIndex((r) => r.group === "Monitor" || r.group === "Settings");
  const at = settings < 0 ? own.length : settings;
  return [...own.slice(0, at), ...(isRcViewer() ? RC_VIEWER_ROWS : []), ...PROMPT_LINE_ROWS, ...own.slice(at)];
}

/** What a setting's texts can depend on: today for dates, the project for paths, the terminal for its keys and names. */
export interface TextContext {
  now: Date;
  cwd: string;
  terminal?: Terminal;
}

/** A text of the details, fixed or written for where it is shown (examples with today's dates, this project's files). */
type Text = string | ((c: TextContext) => string);

export const textOf = (text: Text, c: TextContext): string => (typeof text === "string" ? text : text(c));

/** A details text with what one types marked by backticks (`q`, `/cco:chat`, `~/.claude/cco`): those parts in the chat's inline-code style, without the backticks. */
export const codeMarks = (text: string) => text.replace(/`([^`]+)`/g, (_, code: string) => codeSpan(code));

/** A details text without its backticks, as the filter searches it. */
export const plainMarks = (text: string) => text.replaceAll("`", "");

/** Wraps a details text to `width`, its backticks turned into marks (not in a command's output: `marks` false), each line after `indent`. */
const wrapText = (text: string, width: number, indent = "", marks = true) =>
  wrapRows(marks ? codeMarks(text) : text, Math.max(10, width - indent.length), { hard: true })
    .map((l) => indent + l);

interface Row {
  key: keyof Settings;
  /** Area the setting belongs to, the list's separator above it. */
  group: string;
  label: string;
  description: Text;
  /** The values in the order Enter steps through them, each with what it does, with an example where one helps. */
  values: [value: string | boolean, meaning: Text][];
  /** How a value's name is drawn where it says enough by itself (the colours): such a value has no meaning, one line each. */
  look?: (value: string) => string | undefined;
  /** The key that switches it in its own view, e.g. "t in Chat". */
  viewKey?: string;
  notes?: Text[];
  /** Enter opens this dialog instead of stepping through the values (which then are the ones on offer). */
  dialog?: "avatar" | "sessions";
  /** How a value of one's own (none of `values`) is named, and what it means; else as it is, "your own". */
  ownName?: (value: string) => string;
  ownMeaning?: (value: string) => string;
  /** The details end with the marks of the Sessions list. */
  legend?: boolean;
  /** Short values with short meanings: one line each, the meaning after the value. */
  inline?: boolean;
  /** Whether Enter offers a value now (the own status line only once one is remembered); all of them without it. */
  offered?: (value: string | boolean) => boolean;
  /** Lines that show a value as it looks, below its meaning (the status lines with the last input). */
  example?: (value: string | boolean, c: TextContext) => string[] | undefined;
}

const ON_OFF = (on: Text, off: Text): Row["values"] => [
  [true, on],
  [false, off],
];

/** "Thu 24 Sep" for the day `days` before today. */
const daysAgo = (days: number, now: Date) => dayLabel(dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days).getTime())!, "always");

/** "Thu 24 Sep" for the first day `range` covers. */
const firstDay = (range: ListRange, now: Date) => dayLabel(dayOf(rangeStart(range, now))!, "other", now.getTime());

const UPDATE_MEANINGS: Record<UpdateMode, Text> = {
  on: "ask npm and GitHub when the viewer starts; a newer version shows in the top bar (v0.7.0 → 0.8.0), and you update when you like",
  off: "no network requests; `F5` here still checks once",
  auto: "as on, and once the check finds a newer version, the viewer opens it here and asks whether to install it, once per start",
};

const COMPACT_MEANINGS: Record<CompactView, Text> = {
  off: "list and preview side by side, with the help line and the status; the widths of `<`, `>` and `|` apply",
  stacked:
    "the list above the preview, both as wide as the pane (the list's columns: `<` and `>`, its height: compact split); `Enter` opens details in the preview as usual; no help line, no status, the tabs shortened to their number, the preview's header one line",
  single:
    "one column: the list, and `Enter` (or `|`, in every view) shows the preview over the whole pane, `Esc` (or `|`) goes back; no help line, no status, the tabs shortened to their number, the preview's header one line",
};

const COLUMNS_MEANINGS: Record<(typeof COMPACT_COLUMNS_VALUES)[number], Text> = {
  "1": "one column of entries, the most each can show",
  "2": "two columns, filled one after the other: the first from top to bottom, then the second",
  "3": "three columns; the entries are cut after a third of the pane",
  "4": "four columns; for a wide pane with short entries",
};

const SPLIT_MEANINGS: Record<(typeof COMPACT_SPLIT_VALUES)[number], Text> = {
  "10%": "the list is a few rows high (at least three), the preview gets nearly everything",
  "20%": "a fifth of the height for the list; about six rows in a pane of 30",
  "30%": "a good third for the list, e.g. with two or three columns of longer entries",
  "40%": "the list gets more rows, the preview a bit less than two thirds",
  "50%": "half and half; for long lists, such as the sessions of a month",
};

const AUTO_OPEN_MEANINGS: Record<(typeof AUTO_OPEN_VALUES)[number], Text> = {
  remember: "reopen it only if it was open when Claude Code last exited in the project: closed with `q` in one project, it stays closed there and still opens in the others",
  always: "open it on every start, in every project; in the chat, unless another view was open last (e.g. Changes, where you left it)",
  never: "never open it by itself; `/cco:chat`, `/cco:git` and the other `/cco:…` commands still do",
};

export const PLACEMENT_MEANINGS: Record<(typeof PLACEMENT_VALUES)[number], string> = {
  right: "a pane right of Claude Code",
  left: "a pane left of Claude Code",
  window: "a window of its own (in tmux: a tmux window, in WezTerm: a WezTerm window)",
};

/** The placements as the details explain them: the pane's size, and how to get to a window in this terminal. */
const PLACEMENT_DETAILS: Record<(typeof PLACEMENT_VALUES)[number], Text> = {
  right: "a pane right of Claude Code; each takes half of the tab",
  left: "the same, left of Claude Code",
  window: (c) =>
    c.terminal === "wt"
      ? "a Windows Terminal window of its own, one per Claude Code; Claude Code keeps the whole tab, `Alt+Tab` switches"
      : c.terminal === "tmux"
        ? "a tmux window of its own next to Claude Code's; Claude Code keeps the whole window, your prefix and `n` or `p` (`Ctrl+b n`) switch"
        : c.terminal === "wezterm"
          ? "a WezTerm window of its own; Claude Code keeps the whole tab, your window manager's key (`Alt+Tab`, `Cmd+backtick`) switches"
          : PLACEMENT_MEANINGS.window,
};

const FILTER_IN_MEANINGS: Record<(typeof FILTER_IN_VALUES)[number], string> = {
  list: "what the rows show, e.g. a prompt, a file path or a session's title",
  details: "what the previews add, e.g. a session's changed files or a plan's text",
  both: "rows and details: finds the most, also entries that only mention the words somewhere",
};

/** How to select text while the viewer has the mouse, in this terminal. */
const STATUS_LINE_MEANINGS: Record<StatusLineSetting, Text> = {
  unchanged: "cco leaves Claude Code's status line as it is; chosen after one of cco's, it puts back what was there before",
  off: "no status line: `statusLine` is taken out of Claude Code's settings",
  own: () => {
    const own = readStatusLineState().own;
    return own === undefined ? "your own command, once there is one: none is remembered yet" : `your own: ${describeStatusLine(own)}`;
  },
  minimal: "the model and how full the context is",
  compact: "also the 5-hour and 7-day windows with when each starts anew; green, yellow from 75 %, red from 90 %",
  detailed: "compact, and a second line with the branch, the session's cost and duration and the lines added and removed",
  cco: "compact with the account in front (its avatar, else the email's name, on its colour) and the open items of the project's to-do lists at the end",
};

/** A preset as it looks with the input Claude Code handed the command last, else made-up values, and this project's data. */
function statusLineExample(preset: Parameters<typeof renderStatusLine>[0], c: TextContext): string[] {
  const last = readJson<StatusInput>(statusLineInputFile());
  // An input without a model (a run by hand) says too little: the example then shows made-up values.
  const input: StatusInput = last && typeof last === "object" && last.model ? last : sampleInput(c.now.getTime());
  // Branch and to-do items of this project, whichever session ran the command last.
  const extras = gatherExtras(preset, { cwd: c.cwd, workspace: { current_dir: c.cwd, project_dir: c.cwd } });
  return renderStatusLine(preset, input, extras);
}

function selectText(terminal: Terminal | undefined): string {
  if (terminal === "wt" || terminal === "wezterm") return "select text with `Shift+drag`";
  if (terminal === "tmux") return "select text with `Shift+drag`, or your terminal's modifier (`Option` in iTerm2)";
  return "select text with `Shift+drag` in Windows Terminal (in tmux, with `Shift` or your terminal's modifier)";
}

/** The first row of a view's group: whether the view has a tab. */
function viewTab(key: keyof Settings, name: string, number: string, what: string): Row {
  return {
    key,
    group: name,
    label: "tab",
    description: `Whether the ${name} view (${what}) has a tab. Hide a view you do not use, and the tab bar gets shorter. Hidden, it keeps its number: \`${number}\` does nothing, and the other views keep theirs (with Plan hidden, Sessions stays \`4\`). A \`/cco:…\` command or \`--view\` that names it still opens it, and its tab shows while it is open. Settings (\`6\`) cannot be hidden, and at least one other view stays shown.`,
    values: ON_OFF(`show its tab; \`${number}\` and \`Tab\` reach it`, `hide it; \`${number}\` and \`Tab\` skip it`),
  };
}

/** The last row of a view's group: which end of its list is at the top. */
function listOrder(key: keyof Settings, view: string, what: string): Row {
  return {
    key,
    group: view,
    label: "order",
    description: `Whether the ${view} list shows the newest or the oldest ${what} at the top. Oldest first reads like Claude Code, from the top down; newest first puts the latest right under the tabs, where a long list starts. The keys follow what you see: \`↑/↓\` go up and down the list, \`Home\` and \`g\` to the top, \`End\` and \`G\` to the bottom.`,
    values: [
      ["oldest-first", `oldest at the top, newest at the bottom: new ${what} appear below`],
      ["newest-first", `newest at the top, oldest at the bottom: new ${what} appear at the top`],
    ],
    viewKey: `\`s\` in ${view}`,
  };
}

/** A view's row for how far back its list reaches at first. */
function listRange(key: keyof Settings, view: string, what: string, dated: string): Row {
  return {
    key,
    group: view,
    label: "range",
    description: `How far back the ${view} list reaches when it is read: the ${what} ${dated} today or in the days before it, counted in calendar days from midnight. A short range opens faster when there are many transcripts: those last written before it are not read. The list shows the newest at the top and ends with "↓ more ↓", which reads the rest until the viewer restarts.`,
    values: RANGE_VALUES.map((v): [string, Text] => [
      v,
      v === "all"
        ? "the whole history, without ↓ more ↓; the first read takes longer with many transcripts"
        : v === "today"
          ? (c) => `only today, since ${firstDay(v, c.now)} 00:00`
          : (c) => `today and the ${Number.parseInt(v, 10) - 1} days before, since ${firstDay(v, c.now)} 00:00`,
    ]),
  };
}

/** What Enter opens in each view whose detail can show over the whole pane. */
const DETAIL_OF: Record<string, string> = {
  Chat: "`Enter` shows the full prompt and `a` a subagent's page",
  Changes: "`Enter` shows the whole file",
  Plan: "`Enter` shows the plan's changes",
  Monitor: "`Enter` shows the response table",
};

/** A view's row for the width of its list, next to the preview; `suits` says what a wider list is good for there. */
function listWidthRow(key: keyof Settings, group: string, label: string, view: string, suits: string): Row {
  const share = (w: ColumnWidth) => `${LIST_WIDTHS[w].share * 100} % of the pane, ${LIST_WIDTHS[w].min}–${LIST_WIDTHS[w].max} columns`;
  return {
    key,
    group,
    label,
    description: `How wide the ${view} list is; the preview takes the rest of the pane. ${suits} The preview keeps at least 20 columns, so in a narrow pane the wider steps stop there. At the ends one of them takes the whole pane: hidden to read the preview in full width, full to read the list's entries uncut.`,
    values: [
      ["hidden", "the list is folded away, the preview takes the whole pane; `↑` `↓` still switch entries"],
      ["narrow", `${share("narrow")}: more room for the preview`],
      ["normal", share("normal")],
      ["wide", share("wide")],
      ["wider", `${share("wider")}: the list and the preview share the pane`],
      [
        "full",
        DETAIL_OF[view]
          ? `the list takes the whole pane, without a preview; ${DETAIL_OF[view]} over the whole pane, \`Esc\` goes back to the list`
          : "the list takes the whole pane, without a preview",
      ],
    ],
    viewKey: `\`<\`, \`>\` and \`|\` in ${view}`,
    notes: [
      "`<` and `>` step one width at a time, from hidden to full. `|` goes from a width to hidden, and on the next press back to that width; the press after that goes to full, and the next back again. After a restart, the width before is not known: `|` then goes from hidden to narrow and from full to wider.",
      "Every step is stored here, hidden and full too: the view starts as you left it.",
      ...(view === "Settings" ? ["With hidden, this list is gone as soon as you choose it; `|` or `>` brings it back."] : []),
    ],
  };
}

/** A view's wrap setting: long lines wrap at the pane's edge or are cut and scroll sideways. */
function wrapRow(key: keyof Settings, group: string, what: string, off: string): Row {
  return {
    key,
    group,
    label: "wrap",
    description: `Whether long lines ${what} wrap at the edge of the pane; off, they are cut and \`Alt+←/→\` scrolls sideways.`,
    values: ON_OFF("wrap at the edge; nothing is cut off", `cut at the edge, \`Alt+←/→\` scrolls; ${off}`),
    viewKey: `\`w\` in ${group}`,
  };
}

/** Every setting the view offers, by group; the list and the details come from here. */
export const SETTING_ROWS: Row[] = [
  {
    key: "autoOpen",
    group: "Start",
    label: "auto open",
    description:
      "Whether the viewer opens by itself when Claude Code starts (also with `--resume` and `--continue`). The focus stays in Claude Code, and a Claude Code that already has a viewer gets no second one. With remember, the viewer is where you left it: open in the projects you want it in, closed in the others.",
    values: AUTO_OPEN_VALUES.map((v) => [v, AUTO_OPEN_MEANINGS[v]]),
    notes: [
      (c) =>
        c.terminal
          ? `Needs the plugin's hooks, and Windows Terminal, WezTerm or tmux (here: ${TERMINAL_NAMES[c.terminal]}).`
          : "Needs the plugin's hooks, and Windows Terminal, WezTerm or tmux; neither is found here, so it does not open.",
      "Takes effect at the next start of Claude Code.",
    ],
  },
  {
    key: "placement",
    group: "Start",
    label: "placement",
    description:
      "Where the viewer opens, when Claude Code starts and with `/cco:…` commands. right and left suit a wide screen, where both fit side by side; window keeps Claude Code at full width, for a narrow one. `p` in the viewer moves it to another place and remembers that place for the session; this setting is for sessions without one.",
    values: PLACEMENT_VALUES.map((v) => [v, PLACEMENT_DETAILS[v]]),
    notes: [
      (c) => (c.terminal === "tmux" ? "" : "A window takes the focus from Claude Code: Windows Terminal cannot hand it back to another window."),
      "Takes effect the next time the viewer opens; a running viewer stays where it is.",
    ],
  },
  {
    key: "confirmQuit",
    group: "General",
    label: "confirm quit",
    description:
      "Whether `q` asks before the viewer closes, so a key meant for Claude Code but typed in the viewer's pane does not close it, and whether `r` (in the other views) and restart the viewer (Reset, below) ask before the viewer restarts. `Esc` never closes the viewer, only what is open in it. The viewer still closes by itself when the session ends; `/cco:chat` opens it again. `/cco:restart` never asks.",
    values: ON_OFF("ask first: Quit cco? or Restart the viewer? `Enter` yes, `Esc` no", "close at the first `q`; restart the viewer restarts without asking"),
  },
  {
    key: "compactView",
    group: "General",
    label: "compact",
    description:
      "A layout for small screens or a narrow pane next to Claude Code, where list and preview side by side leave both too narrow. The list widths you chose (`<`, `>`) are kept and apply again with off; `i` still lists the keys that the help line shows otherwise.",
    values: COMPACT_VIEW_VALUES.map((v) => [v, COMPACT_MEANINGS[v]]),
  },
  {
    key: "compactColumns",
    group: "General",
    label: "compact columns",
    description:
      "With compact stacked: how many columns the list above the preview has, so more entries fit in its few rows. Set with `<` and `>` as well, which change the width in the other layouts. The entries run down the first column, then down the next.",
    values: COMPACT_COLUMNS_VALUES.map((v) => [v, COLUMNS_MEANINGS[v]]),
  },
  {
    key: "compactSplit",
    group: "General",
    label: "compact split",
    description: "With compact stacked: the share of the pane's height that the list takes; the preview gets the rest.",
    values: COMPACT_SPLIT_VALUES.map((v) => [v, SPLIT_MEANINGS[v]]),
  },
  {
    key: "marquee",
    group: "General",
    label: "marquee",
    description:
      "Whether the selected list entry scrolls sideways when it is too long for the list, at most 250 columns, then from the start. Useful in a narrow pane, where prompts, paths and session titles are cut.",
    values: ON_OFF(
      "the selected entry scrolls to its end and starts over; the others are cut with …",
      "every entry is cut with …, e.g. Fix the date separa…; the preview's header shows it in full",
    ),
  },
  {
    key: "snow",
    group: "General",
    label: "snow",
    description:
      "Whether snow falls behind the text, as in Claude Code: small dots far away, * and ✻ nearer and faster. It only falls where the screen is empty, never over text, coloured bars or a selection, and also while Claude Code has the focus.",
    values: [
      ["winter", "in December and January, once the viewer opens: a shower that begins with a few flakes at the top, lasts a minute and lets the last ones fall; it piles up above the help line and melts in about two minutes afterwards; `/snow` in Claude Code turns it off and on here too, and turned on again it snows once more"],
      ["on", "one such shower after another, the whole year, with pauses of four to five minutes in which the snow melts, whatever `/snow` says; e.g. to have it all Christmas Eve"],
      ["off", "never, e.g. over a slow connection, where every step is sent"],
    ],
    notes: ["With reduced motion in Claude Code's settings (prefersReducedMotion), winter shows none."],
  },
  {
    key: "dateSeparators",
    group: "General",
    label: "date separators",
    description:
      "Whether Chat, Plan, Sessions and the trash show a line with the date (── Mon 28 Sep 2026 ──) above each day's entries, unless all of them are from today; the entries then show only their time. The Monitor's days get a line per year (── 2025 ──) once they reach into another year. Off, Sessions and the trash show the date in each row again.",
    values: ON_OFF(
      (c) => `a line per day, e.g. ── ${daysAgo(1, c.now)} ── above yesterday's entries; the rows show only 14:32`,
      (c) => `no lines; Sessions and the trash show ${dayOf(new Date(c.now.getFullYear(), c.now.getMonth(), c.now.getDate() - 1).getTime())!.slice(5)} 14:32 in each row`,
    ),
  },
  {
    key: "pinnedFavorites",
    group: "General",
    label: "pinned favorites",
    description:
      "Whether every list (Chat, Changes, Plan, Sessions, Monitor and Settings) shows its marked entries (`Space`) once more at the top, under ── ★ Pinned ──, in the order of the list, and below that the whole list, after a plain line or its first date separator, where they keep their place, with their ★ as well. `↑↓` and `Home`/`End` follow the rows on screen, through both copies; `Shift+↑/↓` only the pinned ones. Following the newest entry selects it in its place in the list. A filter applies to them too. Sessions and the Monitor pin only what their range has read; Sessions also pins the active and running sessions while pinned sessions is on. Useful to keep a few entries at hand in a long list: the turn with the task you work on, a file you keep checking, the settings you change often.",
    values: ON_OFF(
      "marked entries once more at the top, under ── ★ Pinned ──, and in their place below, both with ★",
      "marked entries only in their place, with ★; `Shift+↑/↓` jumps between them",
    ),
  },
  {
    key: "rememberPositions",
    group: "General",
    label: "remember positions",
    description: "Whether every list keeps its selected entry and the scroll position of each entry across restarts of the viewer. Switching entries keeps positions either way while the viewer runs.",
    values: ON_OFF(
      "store them per project, e.g. Changes reopens on the same file, scrolled to the same hunk",
      "start fresh after each restart: the newest turn in Chat, the first entry elsewhere, each scrolled to the top",
    ),
    notes: [(c) => `Stored in \`${tilde(positionsFile(c.cwd))}\`; switching off keeps the file.`, "Takes effect when the viewer starts."],
  },
  {
    key: "rememberView",
    group: "General",
    label: "view per session",
    description:
      "Whether each session comes back in the view it was shown in last (Chat, Changes, Plan, Sessions or Settings): when Claude Code starts or resumes it, when you start the viewer with `/cco:open` or without `--view`, and when the viewer follows it after `/resume`. A `/cco:…` command still opens the view it names.",
    values: ON_OFF(
      "reopen the session's last view, e.g. a session left in Changes comes back in Changes after `claude --resume`",
      "start in the chat, or the view shown last in the project",
    ),
    notes: [(c) => `Stored per project in \`${tilde(sessionViewsFile(c.cwd))}\`.`],
  },
  {
    key: "mouse",
    group: "General",
    label: "mouse",
    description: (c) =>
      `Whether the viewer takes the mouse: a click on a tab switches to it, a click on a web address opens it in the browser, a click in a list selects the entry, a double click does what \`Enter\` does, and the wheel scrolls the preview (or moves through the list). A drag in the preview selects lines and copies them when released. While it is on, the terminal leaves clicks to the viewer: ${selectText(c.terminal)}.`,
    values: ON_OFF("clicks and wheel go to the viewer", (c) =>
      c.terminal === "tmux" ? "tmux and the terminal keep the mouse, as in any other pane" : "the terminal keeps the mouse: a drag selects text, `Ctrl+click` opens links",
    ),
  },
  {
    key: "filterIn",
    group: "General",
    label: "filter in",
    description:
      "What the list filter (`Ctrl+F`) looks at. The list: what an entry's row shows (prompt, file path, plan or session title, day, setting name). The details: what its preview adds (attached files and subagents, the plan text and feedback, a session's prompts, files and branch, the models of a day, a setting's description). For example, with the details, `src/tui` in Sessions finds the sessions that changed a file there, although no row shows it. Every word must match, in any order; `*` stands for any characters, `?` for one. In the filter dialog, `^L` and `^D` switch them on and off, which changes this setting.",
    values: FILTER_IN_VALUES.map((v) => [v, FILTER_IN_MEANINGS[v]]),
  },
  {
    key: "updateMode",
    group: "General",
    label: "update",
    description:
      "Whether the viewer asks npm for the latest version of cco and GitHub for the release notes when it starts. A newer version shows in the top bar, and the Releases entries at the end of the list show the notes of each version and run the update. With auto, the viewer also opens the update here as soon as the check finds one and asks whether to install it. Choose on to update when it suits you, off without network access.",
    values: UPDATE_VALUES.map((v) => [v, UPDATE_MEANINGS[v]]),
    notes: ["`F5` in Settings checks once either way.", "The answer is kept in `~/.claude/cco/releases.json`, so the notes also show offline."],
  },
  {
    key: "accountColor",
    group: "Account",
    label: "colour in the top bar",
    description:
      "The background of the \"cco\" at the left of the top bar, so you see at a glance which Claude account this Claude Code runs with. It shows whenever the Claude Code the viewer follows is signed in to an account; with several (config folders `~/.claude*`, for example `~/.claude-work` and `~/.claude-personal` started with `CLAUDE_CONFIG_DIR`) the colours tell them apart. The colours are the console's 16, so they look as in your terminal's colour scheme. auto takes one from the email (red, green, yellow, magenta, cyan or a bright one of them, never blue like the focus bar), so an account has the same colour on every machine; a fixed one overrides it for the account of this viewer's config folder. It is stored in this folder's settings; the viewers of the other accounts read it from there and show this account in it too.",
    values: [
      ["auto", "a colour from the email"],
      ["off", "the \"cco\" keeps the colour of the bar"],
      ...ACCOUNT_COLOR_NAMES.map((name): [string, string] => [name, ""]),
    ],
    look: (value) => (ACCOUNT_COLOR_NAMES.includes(value as AccountColorName) ? colorBadge(value as AccountColorName) : undefined),
  },
  {
    key: "accountAvatar",
    group: "Account",
    label: "avatar",
    description:
      "What stands at the left of the top bar instead of \"cco\", on the account's colour, so you tell the accounts apart by more than colour: up to six columns of letters, symbols or emojis (an emoji takes two). It also stands in the account's entries here and in the Accounts view, before the sessions of the account in the Sessions view (with the other accounts listed) and at the end of the terminal title. `Enter` opens a list of avatars, each with what it shows, and a field for your own. Like the colour, it is stored in this folder's settings; the viewers of the other accounts read it from there.",
    values: [["", 'the "cco"'], ...ALL_AVATAR_PRESETS.map((p): [string, string] => [p.avatar, p.meaning])],
    dialog: "avatar",
    inline: true,
    notes: [() => `Emojis: ${emojiInputHint()}. Emojis joined from several (a person with a laptop, a flag) are not offered: some terminals draw their parts apart.`],
  },
  {
    key: "accountTitle",
    group: "Account",
    label: "avatar in the title",
    description: "Whether the terminal's window and tab title ends with the account's avatar, e.g. `✳ orders · 🦊`. Without an avatar it is the session's title alone.",
    values: ON_OFF("the title ends with the avatar of the account", "the title is the session's title alone"),
  },
  {
    key: "viewAccounts",
    group: "Account",
    label: "accounts view",
    description:
      "Whether the Accounts view (the accounts found, their plugin, what runs there and the project's sessions in each) is reachable with `0`, a click on the \"cco\" at the left of the top bar, and `←` `→` / `Tab`. The \"cco\" stays either way, in the account's colour. `/cco:accounts` opens the view also while it is off, as `--view` does for a hidden tab.",
    values: ON_OFF("`0`, the click on \"cco\" and `Tab` reach it", "`0` and the click do nothing, `Tab` skips it"),
  },
  listWidthRow(
    "accountsListWidth",
    "Account",
    "accounts list width",
    "Accounts",
    "The Accounts view (`0`, or a click on the \"cco\" at the left of the top bar) lists the accounts by email: a wider list shows long emails in full, a narrower one leaves the details more room.",
  ),
  {
    key: "accountsOrder",
    group: "Account",
    label: "accounts order",
    description: "The order of the Accounts view's list below the active account, which always comes first.",
    values: [
      ["email", "by email, e.g. jan@work.com before me@home.de"],
      ["folder", "by the config folder's name, e.g. .claude before .claude-work"],
      ["recent", "the account used last first: the latest prompt in its `history.jsonl`, else when its `.claude.json` was written"],
    ],
    viewKey: "`s` in Accounts",
  },
  {
    key: "statusLine",
    group: "Claude Code",
    label: "status line",
    description:
      "The line Claude Code shows below its prompt line, for the Claude Code of this config folder. compact tells at a glance how full the context is and how much of the account's 5-hour and 7-day windows is used; detailed adds what the session cost and changed, for long sessions; cco puts the account and the open to-do items in, useful with several accounts or a list to work off; minimal suits a narrow terminal. cco sets `statusLine` in Claude Code's `settings.json` (the file before goes to `settings.json.cco-backup`); its command reads the preset chosen here each time, so another preset shows with Claude's next message. A status line of your own is remembered before cco sets its own, and own brings it back. A change of `statusLine` by hand wins: this setting then follows it.",
    values: STATUS_LINE_VALUES.map((v): [string, Text] => [v, STATUS_LINE_MEANINGS[v]]),
    offered: (value) => value !== "own" || hasOwnStatusLine(),
    example: (value, c) => (isStatusLinePreset(value) ? statusLineExample(value, c) : undefined),
    notes: [
      () => `The examples show the values Claude Code handed the status line last (kept in \`${tilde(statusLineInputFile())}\`), made-up ones before it ran once.`,
      "The command runs the `statusline.js` of the cco that `npm install -g` or `npm link` installed; after a reinstall elsewhere the SessionStart hook points it there, and `cco doctor` reports it.",
    ],
  },
  viewTab("viewChat", "Chat", "1", "the session's turns, rendered as Markdown"),
  listWidthRow("chatListWidth", "Chat", "list width", "Chat", "A wider list shows more of each prompt; a narrower one leaves the answers more room, e.g. for wide tables and code."),
  {
    key: "showTools",
    group: "Chat",
    label: "tool calls",
    description:
      "How much the chat shows of Claude's tool calls (reads, edits, commands, searches) between the text. compact shows what Claude did at a glance, full also what came out. With it off, Claude's questions and your answers (AskUserQuestion) still show, in a yellow frame, and what Claude did in the browser (Claude in Chrome, the desktop app's Browser pane) in a cyan one, with numbered screenshots that a click or `o` / `O` opens; otherwise they are tool calls like the others.",
    values: [
      ["off", "hide them; Claude's text reads as one answer"],
      ["compact", "a line each, with the result, e.g. ⚙ Read src/app.ts · 120 lines, ⚙ Edit src/app.ts · +4 −2, ⚙ Bash Run the tests · ✓ · 38 lines"],
      ["full", "also the command, the last 10 lines of its output, and the first 5 files a search found"],
    ],
    viewKey: "`t` in Chat",
  },
  {
    key: "showThinking",
    group: "Chat",
    label: "thinking",
    description: "Whether the chat shows Claude's thinking blocks: what it considered before an answer or a tool call. Useful to see why Claude took a path; the turns get much longer.",
    values: ON_OFF("show them where Claude thought, between the text", "hide them; only what Claude wrote to you"),
    viewKey: "`h` in Chat",
  },
  {
    key: "showAgents",
    group: "Chat",
    label: "agents",
    description:
      "Whether the chat shows the subagents Claude started, where it started them: type, task, model, and whether they are running, finished or failed, with their duration, tool uses and tokens. `a` in Chat opens what a subagent did.",
    values: ON_OFF("show them, e.g. an Explore agent searching the code, with its status", "hide them; `a` still opens what they did"),
  },
  wrapRow("chatWrap", "Chat", "in the chat", "useful for wide tables and code blocks"),
  listOrder("chatOrder", "Chat", "turns"),
  viewTab("viewGit", "Changes", "2", "the changed files with their diffs"),
  listWidthRow("gitListWidth", "Changes", "list width", "Changes", "A wider list shows long paths in full, e.g. `src/tui/SettingsView.tsx` deep in a folder; a narrower one leaves the diffs more room."),
  wrapRow("wrap", "Changes", "in diffs", "long lines of code keep their shape and indentation"),
  {
    key: "gitNestedRepos",
    group: "Changes",
    label: "sub-repositories",
    description:
      "Whether Changes also shows the git repositories in the folders below: repositories inside the project's repository, submodules, worktrees, or the repositories of a folder that is none itself. They are searched up to 3 levels below the repository's top level (or the folder, when it is none), leaving out hidden folders, `node_modules`, `bin` and `obj`, also when the repository ignores them; `F5` searches again, and the view does every 30 s. Each repository gets a line with its path and branch above its files, also the only one; one without changes shows no changes, whose preview names its branch and last commits. The first 10 are read every 2 s; ↓ more ↓ at the end of the list reads the others, every 10 s.",
    values: ON_OFF(
      "every repository found, e.g. ── tools/bar · main ── above the files changed there; a nested repository or submodule no longer shows as one entry of the repository around it",
      "only the repository the folder is in, as one group",
    ),
  },
  viewTab("viewPlan", "Plan", "3", "the plans Claude presented in plan mode"),
  listWidthRow("planListWidth", "Plan", "list width", "Plan", "A wider list shows more of each plan's title; a narrower one leaves the plan text more room."),
  wrapRow("planWrap", "Plan", "of plans", "useful for wide tables and code blocks"),
  listOrder("planOrder", "Plan", "plans"),
  { ...viewTab("viewSessions", "Sessions", "4", "the overview of past sessions"), legend: true },
  listWidthRow("sessionsListWidth", "Sessions", "list width", "Sessions", "A wider list shows more of each session's title or first prompt, also in the trash; a narrower one leaves the prompts and files of the preview more room."),
  {
    key: "sessionsFolders",
    group: "Sessions",
    label: "folders",
    description:
      "The project folders whose sessions the Sessions view lists: this one, the others, or all with sessions in `~/.claude/projects`. Other folders help to find a session started elsewhere; each row then names its project. The trash follows this choice. The active session always shows. `Enter` here or `a` in Sessions opens the filter with this setting, the accounts and the background sessions.",
    values: [
      ["this", (c) => `only this one, ${basename(c.cwd) || c.cwd}`],
      ["other", (c) => `every folder but ${basename(c.cwd) || c.cwd}`],
      ["all", "all project folders"],
    ],
    dialog: "sessions",
    legend: true,
    viewKey: "`a` in Sessions",
  },
  {
    key: "sessionsAccounts",
    group: "Sessions",
    label: "accounts",
    description:
      "The Claude accounts whose sessions the Sessions view lists, of those signed in on this machine (the `~/.claude*` folders): this one, all, or those checked in the filter. With other accounts, every row starts with a bar in its account's colour (gray for an account whose colour is off), the preview names the account, whether the session runs there and whether it has the cco plugin, and `Enter` offers to continue it there, in a new window under that account. Their sessions can be marked, not deleted, renamed, exported or moved. The trash always shows this account's.",
    values: [
      ["current", "this account's only"],
      ["all", "every account found, also one signed in later"],
    ],
    ownName: (value) => `${value.split(ACCOUNT_DIRS_SEPARATOR).length} chosen`,
    ownMeaning: (value) => value.split(ACCOUNT_DIRS_SEPARATOR).map(tilde).join(", "),
    dialog: "sessions",
    legend: true,
    viewKey: "`a` in Sessions",
  },
  {
    key: "sessionsBackground",
    group: "Sessions",
    label: "background",
    description:
      "Whether the Sessions view lists the sessions that ran in the background: started with `claude -p` or the Agent SDK (a script, a CI run), or run by the Claude Code daemon. They are marked ◌ before their title, and the preview says how they ran (for a session the daemon runs, with `claude attach`).",
    values: [
      ["show", "with the others, marked ◌"],
      ["hide", "leave them out: only the sessions typed in a terminal"],
    ],
    dialog: "sessions",
    legend: true,
    inline: true,
    viewKey: "`a` in Sessions",
  },
  {
    key: "sessionsRemote",
    group: "Sessions",
    label: "remote",
    description:
      "Whether the Sessions view lists the Remote Control sessions of this account that run on another machine (a Claude Code started with `claude remote-control` or `/remote-control`, as the Claude app lists them). They are marked ◈ before their title; a session of this machine that is connected shows ⇄. Only with the remote API setting on.",
    values: [
      ["show", "with the others, marked ◈"],
      ["hide", "leave them out: only the sessions on this machine"],
    ],
    dialog: "sessions",
    legend: true,
    inline: true,
    viewKey: "`a` in Sessions",
  },
  {
    key: "remoteApi",
    group: "Sessions",
    label: "remote API",
    description:
      "Experimental. Reads the Remote Control sessions of this account from claude.ai through an interface that Anthropic does not document and may change at any time, with the login Claude Code keeps in `.credentials.json` (read, never written or renewed; once it has expired, start Claude Code or run `/login`). It also reads how much of the account's 5-hour and 7-day windows is used, as Claude Code's `/usage` shows it, once a minute for all viewers of the account: useful to see a limit coming before Claude stops. Needs a Pro, Max, Team or Enterprise login; behind a company proxy it needs the system's certificates (`NODE_OPTIONS=--use-system-ca`). It only reads: sending is the steer remote setting.",
    values: ON_OFF("Remote Control sessions are listed in Sessions, and the windows show in the Account group here and at the right of the Remote Control Viewer's prompt line border, e.g. 5h 42% ↻ 2h13m · 7d 18% ↻ 3d4h", "nothing is asked of claude.ai"),
  },
  {
    key: "remoteControl",
    group: "Sessions",
    label: "steer remote",
    description:
      "Experimental, with the remote API on. Lets cco steer a Remote Control session like the Claude app: send it a prompt, stop what Claude does and rename it (on claude.ai and in its Claude Code), from the `Enter` dialog in Sessions or from the prompt line of its viewer (`Enter`, *Open it in a window of its own*; `Tab` or `i` there takes the keys). It writes to claude.ai through the same undocumented interface, so a change there can make a prompt go nowhere; what was sent shows in the chat once the session has it.",
    values: ON_OFF("`Enter` on a remote session offers to send a prompt, to interrupt it or to rename it, and its viewers have a prompt line", "remote sessions are only shown, nothing is sent"),
  },
  {
    key: "pinnedSessions",
    group: "Sessions",
    label: "pinned sessions",
    description:
      "Whether the Sessions view shows the active session (●) and those running in another Claude Code (▶) in the Pinned group at the top, marked or not, so they stay at hand however far down the list their last prompt puts them. This works with pinned favorites off too: the group then holds only them; with it on, they mix with the marked sessions in the order of the list. A session that ends leaves the group. A filter applies to them too.",
    values: ON_OFF(
      "the active and running sessions once more at the top, under ── ★ Pinned ──, with ● or ▶",
      "they show only in their place in the list, with ● or ▶",
    ),
  },
  listRange("sessionsRange", "Sessions", "sessions", "started"),
  viewTab("viewMonitor", "Monitor", "5", "response speed, wait and errors over the day"),
  listWidthRow("monitorListWidth", "Monitor", "list width", "Monitor", "The days need little room, so narrow leaves the charts and the response table more columns."),
  {
    ...listRange("monitorRange", "Monitor", "days", "with responses"),
    notes: ["The usual values (the median of the 30 days before a day) come from the days read, so a short range has fewer of them."],
  },
  viewTab("viewTodo", "Todo", "7", "to-do lists made from Claude's answers (T in Chat), to work off item by item"),
  listWidthRow("todoListWidth", "Todo", "list width", "Todo", "A wider list shows more of each list's name; a narrower one leaves the items more room."),
  listOrder("todoOrder", "Todo", "lists"),
  listWidthRow("settingsListWidth", "Settings", "list width", "Settings", "A wider list cuts fewer labels; a narrower one leaves the descriptions more room."),
];

/** The Remote Control Viewer's own settings (`cco rc-viewer`), which only its Settings view lists, before its Settings group. */
export const RC_VIEWER_ROWS: Row[] = [
  {
    ...listWidthRow("rcViewerSessionsWidth", "Remote Control Viewer", "sessions width", "Remote Control Viewer", "A wider list shows more of each session's title and project; a narrower one leaves the turns and the chat more room."),
    description:
      "How wide the Remote Control Viewer's list of sessions is, on the left; the turns and the chat share the rest. A wider list shows more of each session's title and project; a narrower one leaves the turns and the chat more room. At the ends the sessions fold away (hidden) or take the whole window (full).",
    values: [
      ["hidden", "the sessions fold away, the turns and the chat take the window; `↑` `↓` in the sessions column still switch sessions"],
      ["narrow", "a fifth of the window, 16–30 columns"],
      ["normal", "30 % of the window, 20–40 columns"],
      ["wide", "40 % of the window, 24–60 columns"],
      ["wider", "half of the window, 30–80 columns"],
      ["full", "the sessions take the whole window, without turns and chat"],
    ],
    viewKey: "`<`, `>` and `|` in the Remote Control Viewer's sessions column",
  },
  {
    ...listWidthRow("rcViewerTurnsWidth", "Remote Control Viewer", "turns width", "Remote Control Viewer", "A wider list shows more of each prompt; a narrower one leaves the chat more room."),
    description:
      "How wide the Remote Control Viewer's list of the selected session's turns is, in the middle; the chat takes the rest. It is measured on what the sessions leave: narrow there is a fifth of that. At the ends the turns fold away (hidden) or take the room of the chat (full).",
    viewKey: "`<`, `>` and `|` in the Remote Control Viewer's turns or chat column",
  },
  {
    key: "rcViewerRange",
    group: "Remote Control Viewer",
    label: "ended range",
    description:
      "How far back the Remote Control Viewer lists the sessions that no longer run: those under Ended, and claude.ai's sessions that are idle. Sessions that run are always listed. Keep today for a short list of what is going on; pick a longer range to continue yesterday's or last week's sessions from here. Unless it is today, the Ended group's heading names it. A longer range reads more transcripts at the start.",
    values: RC_VIEWER_RANGE_VALUES.map((v): [string, Text] => [
      v,
      v === "today"
        ? (c) => `only today, since ${firstDay("today", c.now)} 00:00; right after midnight the list starts empty`
        : v === "24h"
          ? (c) => `the last 24 hours, rolling: at ${clock(c.now)} back to ${clock(c.now)} yesterday`
          : (c) => `today and the ${Number.parseInt(v, 10) - 1} days before, since ${rcViewerFirstDay(v, c.now)} 00:00`,
    ]),
  },
];

/**
 * The settings of the viewers with a prompt line (the Remote Control Viewer, a viewer of one session), which only their
 * Settings views list, before the Settings group; each keeps its own value.
 */
export const PROMPT_LINE_ROWS: Row[] = [
  {
    key: "promptLock",
    group: "Prompt line",
    label: "lock",
    description:
      "Whether the prompt line below the chat keeps the keys. Locked, you can write prompts while you work the lists and the chat with the mouse and the keys the line leaves alone (`Shift+↑↓` sessions, `Ctrl+↑↓` turns, `Alt+↑↓` the answer, `Alt` with a view's letter): a click selects a session or a turn, scrolls or copies, but the keys stay in the line, and `Tab` or `Esc` no longer leave it. A double click on a session opens what `Enter` offers for it, and a click on a tab of the top bar switches to that view. Unlocked, a click or `Tab` gives the keys to the lists and the chat, where `q` and `1` to `4` work. 🔒 at the left of the line's frame shows it is locked.",
    values: ON_OFF("locked: the line keeps the keys; 🔒 on its frame", "a click, `Tab` or `Esc` gives the keys to the lists and the chat"),
    viewKey: "`Alt+L` everywhere, `l` outside the prompt line",
  },
];

/** "Thu 24 Sep" for the first day the Remote Control Viewer's `range` covers. */
const rcViewerFirstDay = (range: (typeof RC_VIEWER_RANGE_VALUES)[number], now: Date) => dayLabel(dayOf(rcViewerCutoff(range, now.getTime()))!, "other", now.getTime());

/** "15:04" for `now`. */
const clock = (now: Date) => `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;

const valueName = (v: string | boolean) =>
  typeof v === "boolean"
    ? v
      ? "on"
      : "off"
    : v === ""
      ? DEFAULT_AVATAR
      : v in RANGE_NAMES
        ? RANGE_NAMES[v as keyof typeof RANGE_NAMES]
        : v in RC_VIEWER_RANGE_NAMES
          ? RC_VIEWER_RANGE_NAMES[v as keyof typeof RC_VIEWER_RANGE_NAMES]
          : v;

/** A value as the list shows it: the order values without "-first", so the labels keep their room. */
export const shortValueName = (v: string | boolean) => (v === "newest-first" ? "newest" : v === "oldest-first" ? "oldest" : valueName(v));

/** A row's value as the list shows it; one of one's own by the row's `ownName`. */
const rowValueName = (row: Row, v: string | boolean) =>
  typeof v === "string" && row.ownName && !row.values.some(([value]) => value === v) ? row.ownName(v) : shortValueName(v);

/** The value after `current` in the row's order, wrapping around. */
/** Whether `key` is the setting of the only view besides Settings that is still shown. */
export function isLastView(settings: Settings, key: keyof Settings): boolean {
  const shown = Object.values(VIEW_SETTINGS).filter((k) => settings[k] === true);
  return shown.length === 1 && shown[0] === key;
}

export function nextValue(row: Row, current: string | boolean): string | boolean {
  const i = row.values.findIndex(([v]) => v === current);
  for (let step = 1; step <= row.values.length; step++) {
    const value = row.values[(i + step) % row.values.length][0];
    if (row.offered?.(value) !== false) return value;
  }
  return current;
}

export function tilde(path: string): string {
  const home = homedir();
  return path.toLowerCase().startsWith(home.toLowerCase()) ? "~" + path.slice(home.length) : path;
}

/** Detail lines of a setting: its values (current one marked, default named), the view key and notes. */
/** The preview of a reset action: what it does, and what it would change or delete right now. */
function resetLines(action: ResetAction, changed: string[], marked: number, saved: { name: string; path: string }[], width: number, editor?: EditorSetup): string[] {
  const wrap = (text: string, indent = "") => wrapText(text, width, indent);
  const lines = [...wrap(action.description), ""];
  if (action.id === "editor" && editor) {
    lines.push(bold("Now"));
    lines.push(...wrap(editorState(editor), "  "));
    if (editor.visual) lines.push(...wrap(dim(`VISUAL ${editor.visual}`), "  "));
    lines.push(...wrap(dim(tilde(claudeSettingsFile())), "  "));
  } else if (action.id === "settings" || action.id === "main") {
    lines.push(bold(action.id === "main" ? "Different" : "Changed"));
    if (changed.length === 0) lines.push(dim(action.id === "main" ? "  none: every setting is as in the project's viewer" : "  none: every setting is at its default"));
    for (const name of changed) lines.push(...wrap(name, "  "));
    if (marked > 0) lines.push("", bold("Marked"), `  ${marked} ★`);
  } else if (action.id === "data") {
    lines.push(bold("Saved"));
    if (saved.length === 0) lines.push(dim("  nothing saved for this project"));
    for (const d of saved) lines.push(...wrap(d.name, "  "), ...wrap(dim(tilde(d.path)), "    "));
  }
  lines.push("", dim(codeMarks("`Enter` asks before anything is changed.")));
  return lines;
}

/** What Ctrl+G opens now, for the prompt editor's entry. */
export function editorState(setup: EditorSetup): string {
  if (setup.unreadable) return "Claude Code's settings.json is no valid JSON: cco leaves it alone";
  if (setup.stale) return "set up, but the cco it names is gone: Enter sets it up again";
  if (setup.cco) return "set up: Ctrl+G opens cco's prompt editor (after Claude Code restarted)";
  if (setup.visual) return `not set up: Ctrl+G opens ${setup.visual}`;
  return `not set up: Ctrl+G opens ${process.platform === "win32" ? "Notepad" : "the editor of EDITOR"}`;
}

/** Wraps report lines, keeping each line's indentation for its continuation. */
function wrapIndented(lines: string[], width: number): string[] {
  return lines.flatMap((line) => {
    const indent = /^ */.exec(line)![0];
    return wrapRows(line.slice(indent.length), Math.max(10, width - indent.length), { hard: true })
      .map((l) => indent + l);
  });
}

/** A repair started in the doctor's entry: each step, and whether all are done. */
export interface DoctorRun {
  results: RepairResult[];
  status: "running" | "done" | "failed";
}

/** The result of a check started with Enter: the findings, and when. */
export interface DoctorCheck {
  findings: Finding[];
  at: number;
}

/** A check under way: the group being checked. */
export interface DoctorChecking {
  current: DoctorGroup;
}

/** The check's progress dialog: the group being checked. */
export function checkProgress(checking: DoctorChecking): Progress {
  const at = DOCTOR_GROUPS.indexOf(checking.current);
  return { title: "Doctor", status: "running", text: "Checking", step: { label: checking.current, at: at + 1, of: DOCTOR_GROUPS.length } };
}

/** The doctor's details: what it does, the repair while it runs, then the report of the last check (the dialog shows a check under way). */
function doctorLines(action: ResetAction, check: DoctorCheck | undefined, checking: DoctorChecking | undefined, run: DoctorRun | undefined, width: number): string[] {
  const wrap = (text: string, indent = "") => wrapText(text, width, indent);
  const lines = [...wrap(action.description)];
  if (run) {
    lines.push("", bold("Repair"));
    for (const r of run.results) {
      const mark = r.status === "done" ? GREEN("✓") : r.status === "failed" ? RED("✗") : r.status === "running" ? YELLOW("●") : dim("○");
      lines.push(...wrap(`${mark} ${r.step.command ?? r.step.label}`, "  "));
      if (r.status === "running" || r.status === "failed") for (const l of outputTail(r.output, 12)) lines.push(...wrapText(dim(l), width, "      ", false));
    }
    if (run.status === "running") lines.push("", dim("Repairing…"));
  }
  if (checking) return lines;
  if (!check) return [...lines, "", dim(codeMarks("Not checked yet. `Enter` asks, then checks."))];
  lines.push(...wrapIndented(reportLines(check.findings, true), width), "");
  const repairable = countFindings(check.findings).repairable;
  lines.push(dim(codeMarks(repairable > 0 ? `\`Enter\` asks, then repairs ${repairable} of them. \`F5\` checks again.` : "Nothing to repair. `Enter` or `F5` checks again.")));
  return lines;
}

export function settingLines(row: Row, current: string | boolean, width: number, context: TextContext): string[] {
  const wrap = (text: string, indent = "") => wrapText(text, width, indent);
  const lines = [...wrap(textOf(row.description, context)), ""];
  lines.push(bold("Values"));
  // A text of one's own (the avatar) is none of the values on offer.
  const own = typeof current === "string" && !row.values.some(([v]) => v === current);
  if (row.inline) {
    // One line each, the meaning after the value, the meanings in a column.
    const entries: [string, string, boolean][] = [
      ...(own ? [[row.ownName?.(current as string) ?? (current as string), row.ownMeaning?.(current as string) ?? "your own", true] as [string, string, boolean]] : []),
      ...row.values.map(([value, meaning]): [string, string, boolean] => [
        valueName(value) + (value === defaultSettings()[row.key] ? " (default)" : ""),
        textOf(meaning, context),
        value === current,
      ]),
    ];
    const column = Math.max(...entries.map(([name]) => stringWidth(name)));
    lines.push("");
    for (const [name, meaning, selected] of entries) {
      const padded = name + " ".repeat(column - stringWidth(name));
      lines.push(selected ? `\u001b[32m● ${padded}\u001b[39m  ${meaning}` : `${dim("○")} \u001b[90m${padded}\u001b[39m  ${dim(meaning)}`);
    }
  } else if (own) lines.push("", `\u001b[32m● ${row.ownName?.(current as string) ?? current}\u001b[39m`, ...wrap(row.ownMeaning?.(current as string) ?? "your own", "  "));
  let compact = false;
  for (const [value, meaning] of row.inline ? [] : row.values) {
    const selected = value === current;
    const look = typeof value === "string" ? row.look?.(value) : undefined;
    if (look) {
      // Drawn as it looks, one per line, below the last value with a meaning.
      if (!compact) lines.push("");
      compact = true;
      lines.push(`${selected ? GREEN("●") : dim("○")} ${look}`);
      continue;
    }
    compact = false;
    // A blank line below the heading and between the values: most take two or three lines with their example.
    lines.push("");
    const name = valueName(value) + (value === defaultSettings()[row.key] ? " (default)" : "");
    // The value on a line of its own, what it does indented below it.
    // Names in colour, so they stand out from their descriptions: the current one green, the others gray.
    lines.push(selected ? `\u001b[32m● ${name}\u001b[39m` : `${dim("○")} \u001b[90m${name}\u001b[39m`, ...wrap(textOf(meaning, context), "  "));
    // As it looks, cut to the width rather than wrapped, as Claude Code shows it.
    for (const line of row.example?.(value, context) ?? []) lines.push(`  ${stringWidth(line) > width - 2 ? sliceAnsi(line, 0, Math.max(10, width - 2)) + "\u001b[0m" : line}`);
  }
  if (row.viewKey) lines.push("", dim(codeMarks(`Also ${row.viewKey}.`)));
  for (const note of (row.notes ?? []).map((n) => textOf(n, context)).filter(Boolean)) lines.push("", ...wrap(dim(note)));
  if (row.legend) {
    // The marks in a column, what each says wrapped beside it.
    const column = Math.max(...SESSION_LEGEND.map((m) => stringWidth(m.mark)));
    lines.push("", bold("Marks in the Sessions list"));
    for (const m of SESSION_LEGEND) {
      // Without a mark (the project's name): the name in its colour on a line of its own, what it says below.
      if (!m.mark) {
        lines.push(`  ${legendMark({ ...m, mark: m.short })}`, ...wrapText(m.text, width, " ".repeat(column + 4)));
        continue;
      }
      const [first = "", ...rest] = wrapText(m.text, width - column - 4);
      const pad = " ".repeat(column - stringWidth(m.mark));
      lines.push(`  ${legendMark(m)}${pad}  ${first}`, ...rest.map((l) => " ".repeat(column + 4) + l));
    }
  }
  return lines;
}

/** A colour's name drawn like the "cco" in the top bar: on the colour, in the text colour readable on it. */
export function colorBadge(name: AccountColorName): string {
  const index = ACCOUNT_COLOR_NAMES.indexOf(name);
  const background = index < 8 ? 40 + index : 100 + index - 8;
  const text = ACCOUNT_COLORS[name] === "black" ? 30 : 97;
  return `\u001b[${background};${text}m ${name} \u001b[39;49m`;
}

/** An avatar drawn on the account's colour, as in the top bar. */
export function avatarBadge(avatar: string, name: AccountColorName): string {
  const index = ACCOUNT_COLOR_NAMES.indexOf(name);
  const background = index < 8 ? 40 + index : 100 + index - 8;
  const text = ACCOUNT_COLORS[name] === "black" ? 30 : 97;
  return `\u001b[${background};${text}m ${avatar} \u001b[39;49m`;
}

/** The colour name of `account` as this viewer shows it. */
const colorNameOf = (account: Account, state: AccountState, chosen: Settings["accountColor"]): AccountColorName => colorOfAccount(account, state, chosen);

/** The label of an Account entry in the list. */
function accountLabel(e: AccountEntry, state: AccountState): string {
  if (!("dir" in e)) return e.account === "details" ? "how accounts are found" : e.account === "add" ? "how to add an account" : e.account === "quota" ? "usage: 5-hour and 7-day windows" : "no account found";
  const account = state.accounts.find((a) => a.dir === e.dir);
  // The active account is marked; the folder tells accounts with the same email apart.
  return `${e.dir === state.current?.dir ? "● " : "○ "}${account?.email ?? e.dir} (${basename(e.dir)})`;
}

/** The account an Account entry shows, if it is one. */
const accountOf = (e: AccountEntry, state: AccountState): Account | undefined =>
  "dir" in e ? state.accounts.find((a) => a.dir === e.dir) : undefined;

/** The preview of an Account entry: the account's data, its windows (`quota`), or how the accounts were looked for. */
export function accountLines(e: AccountEntry, state: AccountState, settings: Settings, width: number, quota?: QuotaState): string[] {
  const wrap = (text: string, indent = "") => wrapText(text, width, indent);
  const field = (name: string, value: string | undefined) => (value ? wrap(`${name}: ${value}`) : []);
  if (e.account === "add") return addAccountLines(width);
  if (e.account === "quota") return quotaLines(quota, (text) => wrap(text));
  if (e.account === "details") {
    const searched = state.accounts.map((a) => `${tilde(a.dir)}  ${a.email}`);
    return [
      ...wrap("cco looks for accounts in the config folders of Claude Code: the one of this viewer (`CLAUDE_CONFIG_DIR`, else `~/.claude`), `~/.claude` and every folder `~/.claude*` in your home folder. A folder counts as an account when its `.claude.json` names one (`oauthAccount`), and as an API profile when its `settings.json` sets `ANTHROPIC_BASE_URL` in `env` (shown as model and server, e.g. qwen3.8-27b @ rzisrv051)."),
      "",
      bold("This viewer"),
      ...field("CLAUDE_CONFIG_DIR", process.env.CLAUDE_CONFIG_DIR ? tilde(process.env.CLAUDE_CONFIG_DIR) : "not set"),
      ...field("config folder", tilde(state.own)),
      ...field("cco's files", tilde(join(state.own, "cco"))),
      "",
      bold(`Accounts found (${state.accounts.length})`),
      ...(searched.length > 0 ? searched.flatMap((l) => wrap(l, "  ")) : wrap("none", "  ")),
      "",
      ...wrap(dim("The account of a Claude Code you attach to is looked up through the file `sessions/<pid>.json` in these folders.")),
    ];
  }
  const account = accountOf(e, state);
  if (!account) {
    return wrap("No account found for this Claude Code: its config folder has no `.claude.json` with a signed-in account. Sign in with `/login` in Claude Code; the list updates within 30 seconds, or at once with `F5`.");
  }
  const color = colorNameOf(account, state, settings.accountColor);
  const fixed = hasChosenColor(account, state, settings.accountColor);
  const avatar = avatarOfAccount(account, state, settings.accountAvatar);
  return [
    state.current?.dir === account.dir ? GREEN("● active: the account of the Claude Code this viewer follows") : dim("○ another account found"),
    "",
    ...(account.api
      ? [...wrap("API profile: not signed in to claude.ai, its Claude Code talks to another server."), ...field("server", account.api.baseUrl), ...field("model", account.api.model ?? "not set")]
      : field("email", account.email)),
    ...field("name", account.name),
    ...field("organization", [account.organization, account.organizationType && `(${account.organizationType})`].filter(Boolean).join(" ")),
    ...field("billing", account.billing),
    ...field("seat", account.seat),
    ...field("rate limit tier", account.rateLimitTier),
    "",
    ...field("config folder", tilde(account.dir)),
    ...field("read from", tilde(account.file)),
    `colour: ${colorBadge(color)}${fixed ? ", chosen" : ", from the email"}`,
    `avatar: ${avatar ? avatarBadge(avatar, color) : dim(`none, "${DEFAULT_AVATAR}"`)}`,
    "",
    ...wrap(dim("The colour and the avatar show in the top bar, the avatar also in the title, while this is the active account.")),
  ];
}

/**
 * The preview of "how to add an account": what an account is to Claude Code, what `Enter` sets up, how to do it by
 * hand on Windows and elsewhere, and the names a start script must not have.
 */
export function addAccountLines(width: number, platform: NodeJS.Platform = process.platform): string[] {
  const wrap = (text: string, indent = "") => wrapText(text, width, indent);
  const code = (lines: string[]) => lines.map((l) => `    ${codeMarks(`\`${l}\``)}`);
  const bin = tilde(claudeBinDir().dir);
  const windows = platform === "win32";
  return [
    ...wrap("Claude Code keeps its login, sessions, settings and plugins in one config folder: `~/.claude`, or the folder `CLAUDE_CONFIG_DIR` names. A second account is a second folder, started with that variable set. cco finds every `~/.claude*` folder that is signed in."),
    "",
    bold("Enter sets one up"),
    ...wrap("It asks for a command (e.g. `cw`) and a folder (`.claude-cw`), checks the command's name, then:", "  "),
    ...wrap(`1. creates the folder in your home folder;`, "  "),
    ...wrap(`2. writes start scripts next to claude, in ${bin}: ${windows ? "`cw.cmd` for cmd and PowerShell and `cw` for Git Bash" : "`cw`, executable"};`, "  "),
    ...wrap("3. installs the cco plugin there and gives it cco's settings;", "  "),
    ...wrap("4. runs the script in a new window: sign in there with `/login`. The account then shows here (within 30 s, or at once with `F5`).", "  "),
    "",
    bold("By hand"),
    ...(windows
      ? [
          ...wrap("cmd and PowerShell: a file `cw.cmd` in a folder on the PATH:", "  "),
          ...code(["@echo off", "setlocal", 'set "CLAUDE_CONFIG_DIR=%USERPROFILE%\\.claude-cw"', "call claude %*"]),
          ...wrap("Git Bash: a file `cw` (no ending) in the same folder:", "  "),
          ...code(["#!/usr/bin/env bash", 'export CLAUDE_CONFIG_DIR="$USERPROFILE\\.claude-cw"', 'exec claude "$@"']),
        ]
      : [
          ...wrap("A file `cw` in a folder on the PATH (e.g. `~/.local/bin`), made executable with `chmod +x cw`:", "  "),
          ...code(["#!/usr/bin/env bash", 'export CLAUDE_CONFIG_DIR="$HOME/.claude-cw"', 'exec claude "$@"']),
        ]),
    ...wrap("Then run `cw`, sign in with `/login`, and add cco there:", "  "),
    ...code([`cw plugin marketplace add ${marketplaceSource()}`, "cw plugin install cco@cc-outline"]),
    "",
    bold("Names to avoid"),
    ...wrap(
      windows
        ? "A shell runs its own commands before files on the PATH. In PowerShell aliases win: `cp` runs Copy-Item, not `cp.cmd`; so do `sc` (Set-Content), `r`, `h`, `gc`, `where` and many more. cmd has built-ins such as `copy`, `dir` and `start`, Bash such as `test` and `type`. And a program of the same name earlier on the PATH wins as well. `Get-Command cw -All` in PowerShell (`type -a cw` in Bash) lists what a name runs, the first one wins. Enter checks all of this, asking PowerShell for its aliases, your profile's included."
        : "A shell runs its built-ins and aliases before files on the PATH (`test`, `type`, …), and a program of the same name earlier on the PATH wins as well. `type -a cw` lists what a name runs, the first one wins. Enter checks the built-ins and the PATH.",
    ),
  ];
}

/** The entries of the Releases group: the update on offer, then each release, or a note while there are none. */
type ReleaseEntry = { kind: "update" } | { kind: "release"; release: Release } | { kind: "releases" };
/**
 * The info entries of the Account group: one per account found (the active one marked), a note while there is none,
 * the active one's 5-hour and 7-day windows (`quota`), and how they were found.
 */
export type AccountEntry = { account: "none" | "details" | "add" | "quota" } | { account: "item"; dir: string };
type Entry = Row | ReleaseEntry | ResetAction | AccountEntry;

/** The group an entry is listed under. */
const groupOf = (e: Entry): string => ("key" in e ? e.group : "account" in e ? "Account" : "id" in e ? "Reset" : "Releases");

const keyOf = (e: Entry): string =>
  "key" in e ? e.key : "account" in e ? ("dir" in e ? `account:${e.dir}` : `account:${e.account}`) : "id" in e ? `reset:${e.id}` : e.kind === "release" ? `release:${e.release.tag}` : e.kind;

function releaseEntries(update: Update): ReleaseEntry[] {
  const offer: ReleaseEntry[] = update.state.kind !== "none" || update.run ? [{ kind: "update" }] : [];
  if (update.releases.length === 0) return [...offer, { kind: "releases" }];
  return [...offer, ...update.releases.map((release) => ({ kind: "release" as const, release }))];
}

/** The entry `key` asks for: `releases` is the update if there is one, else the installed release. */
function resolveKey(key: string | undefined, entries: Entry[]): number {
  const at = (k: string) => entries.findIndex((e) => keyOf(e) === k);
  const installed = entries.findIndex((e) => "kind" in e && e.kind === "release" && e.release.version === VERSION);
  const firstRelease = entries.findIndex((e) => "kind" in e);
  if (key === "releases") return [at("update"), installed, firstRelease].find((i) => i >= 0) ?? 0;
  // The update entry is gone once it ran: the viewer reopens on the version it installed.
  if (key === "update" && at(key) < 0) return [installed, firstRelease].find((i) => i >= 0) ?? 0;
  return key ? Math.max(0, at(key)) : 0;
}

const GREEN = (s: string) => `\u001b[32m${s}\u001b[39m`;
const RED = (s: string) => `\u001b[31m${s}\u001b[39m`;
const YELLOW = (s: string) => `\u001b[33m${s}\u001b[39m`;

/** The last `n` lines a command wrote, without colours and with progress lines (\r) reduced to their last state. */
const newerReleases = (update: Update) => update.releases.filter((r) => compareVersions(r.version, VERSION) > 0);
const day = (iso?: string) => (iso ? iso.slice(0, 10) : undefined);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The update's progress dialog: the step running, then the restart, or where it stopped. */
export function updateProgress(run: UpdateRun, copy?: () => void, onClose?: () => void): Progress {
  const steps: ProgressStep[] = run.steps.map((s) => ({ label: s.step.label, status: s.status, output: s.output }));
  const title = `Update cco to v${run.target}`;
  if (run.status === "running") return { title, status: "running", text: "Updating", step: currentStep(steps) };
  if (run.status === "failed")
    return {
      title,
      status: "failed",
      text: `The update stopped at ${stepText(currentStep(steps))}`,
      lines: [...failureLines(steps), "Run the rest by hand, then reopen the viewer."],
      copy,
      onClose,
    };
  if (run.reopenFailed)
    return {
      title,
      status: "done",
      text: `Updated to v${run.target}`,
      lines: [REOPEN_BY_HAND, "Restart Claude Code for the plugin."],
      onClose,
    };
  return { title, status: "waiting", text: "Restarting", detail: `Updated to v${run.target}` };
}

/** The commands of the repairs that failed, to run by hand. */
export function failedRepairCommands(run: DoctorRun): string[] {
  return run.results.flatMap((r) => (r.status === "failed" && r.step.command ? [r.step.command] : []));
}

/** The repair's progress dialog: the step running, or the steps that failed (c copies their commands, if any). */
export function repairProgress(run: DoctorRun, copy?: () => void, onClose?: () => void): Progress {
  const steps: ProgressStep[] = run.results.map((r) => ({ label: r.step.label, status: r.status, output: r.output }));
  const title = "Repair";
  if (run.status === "failed") {
    const failed = steps.filter((s) => s.status === "failed").length;
    return {
      title,
      status: "failed",
      text: `${failed} of ${plural(steps.length, "repair")} failed`,
      lines: [...failureLines(steps), "The report shows what is left."],
      copy: failedRepairCommands(run).length > 0 ? copy : undefined,
      onClose,
    };
  }
  return { title, status: "running", text: "Repairing", step: currentStep(steps) };
}

/** The update entry's details: what Enter does, the steps while they run, then the notes of the newer releases. */
function updateLines(update: Update, width: number): string[] {
  const wrap = (text: string, indent = "") => wrapText(text, width, indent);
  const { state, run } = update;
  const commands = UPDATE_STEPS.map((s) => `  ${codeSpan(s.command)}`);
  const lines: string[] = [];
  if (run) {
    for (const s of run.steps) {
      const mark = s.status === "done" ? GREEN("✓") : s.status === "failed" ? RED("✗") : s.status === "running" ? YELLOW("●") : dim("○");
      lines.push(...wrap(`${mark} ${s.step.label}: \`${s.step.command}\``));
      if (s.status === "running" || s.status === "failed") for (const l of outputTail(s.output, 12)) lines.push(...wrapText(dim(l), width, "    ", false));
    }
    lines.push("");
    if (run.status === "failed")
      lines.push(...wrap("The update stopped. Run the rest by hand (`c` copies it), then close the viewer with `q` and open it again:"), ...remainingCommands(run.steps).map((c) => `  ${codeSpan(c)}`));
    else if (run.status === "done")
      lines.push(...wrap(`Updated to v${run.target}. The viewer opens again with it; if it does not, close it with \`q\` and open it again. Restart Claude Code for the plugin.`));
    else lines.push(dim("Updating…"));
  } else if (state.kind === "update") {
    lines.push(
      ...wrap(`v${state.target} is out; this is v${VERSION}. \`Enter\` asks, then runs:`),
      ...commands,
      "",
      ...wrap(dim("Then the viewer opens again with the new version. The plugin (hooks, `/cco:…` commands) takes effect when Claude Code restarts.")),
    );
  } else if (state.kind === "restart") {
    lines.push(...wrap(`v${state.target} is installed; this viewer still runs v${VERSION}. \`Enter\` opens it again with the new version.`));
  } else if (state.kind === "dev") {
    lines.push(
      ...wrap(`v${state.target} is out; this is v${VERSION}, run from \`${tilde(update.root)}\` (${update.install === "npx" ? "`npx`" : "a checkout"}), which cco does not update. Update the checkout, or install the release (\`c\` copies it):`),
      ...commands,
    );
  }
  for (const r of newerReleases(update)) lines.push("", rule(width, `v${r.version}`), "", ...releaseLines(r, width));
  return lines;
}

function releaseLines(release: Release, width: number): string[] {
  return release.body.trim() ? renderMarkdown(release.body, width) : [dim("No notes for this release.")];
}

/** The details while no release notes are known. */
function releasesNote(update: Update, width: number): string[] {
  const text = update.checking
    ? "Asking npm and GitHub…"
    : update.mode === "off" && update.checkedAt === undefined
      ? "The update check is off (General: update), so cco has not asked GitHub for the release notes. `F5` checks once."
      : "npm and GitHub could not be reached. `F5` tries again.";
  return wrapText(text, width);
}

/** What a restart runs: the version on disk, which differs from the running one after an update. */
export function restartDetail(root: string): string {
  const installed = root ? installedVersion(root) : undefined;
  return installed && installed !== VERSION ? `v${installed} (running v${VERSION})` : `v${installed ?? VERSION}`;
}

/**
 * The list: the settings, the reset actions, then the releases (the last group, since it grows); a viewer of one
 * session (`oneSession`) has only the settings it keeps for itself and their resets.
 */
export function settingsEntries(update: Update, accounts: AccountState = { accounts: [], multiple: false, own: "" }, oneSession = false): Entry[] {
  // A viewer of one session has no Account group but the account's windows, read-only, after its settings.
  if (oneSession) return [...listedRows(true), { account: "quota" }, ...(isRcViewer() ? RC_VIEWER_RESET_ACTIONS : SESSION_RESET_ACTIONS)];
  const rows = listedRows(false);
  // The Account group sits after General: its info entries come before its settings.
  const first = rows.findIndex((r) => r.group === "Account");
  const last = first + rows.filter((r) => r.group === "Account").length - 1;
  const items: AccountEntry[] = accounts.accounts.length > 0 ? accounts.accounts.map((a): AccountEntry => ({ account: "item", dir: a.dir })) : [{ account: "none" }];
  return [
    ...rows.slice(0, first),
    ...items,
    { account: "quota" },
    ...rows.slice(first, last + 1),
    { account: "details" },
    { account: "add" },
    ...rows.slice(last + 1),
    ...RESET_ACTIONS,
    ...releaseEntries(update),
  ];
}

export function SettingsView({ layout, active, onModal, onTyping, cwd, onResetData, onRestart, select: asked, sessionPath, noSession, claudePid, oneSession = false }: Props) {
  // Enter on an account: continue the session there, start a new one, open its folder (as in the Accounts view).
  const [flash, setFlash] = useState<string>();
  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(undefined), 3000);
    return () => clearTimeout(timer);
  }, [flash]);
  const flow = useAccountFlow({ layout, claudePid, notify: setFlash });
  const { listWidth, previewWidth, bodyHeight, headerHeight = bodyHeight, listHeight = bodyHeight } = layout;
  const focused = useFocused();
  const [isDoubleClick] = useState(() => doubleClicks());
  const settings = useSettings();
  // The examples' dates are today's; a new day writes them anew on the next render.
  const today = dayOf(Date.now());
  const context = useMemo((): TextContext => ({ now: new Date(), cwd, terminal: detectTerminal() }), [cwd, today]);
  const update = useUpdateInfo();
  const copy = useClipboard();
  const [copied, setCopied] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [avatarOpen, setAvatarOpen] = useState(false);
  // The Sessions view's filter, opened from one of its three settings.
  const [sessionsFilterOpen, setSessionsFilterOpen] = useState(false);
  // The app's progress dialog takes the keys while it is open.
  const progressOpen = useProgressOpen();
  const positions = usePositions(cwd, "settings");
  // The doctor checks only when asked to (Enter, a double click), again after a repair and on F5 once it has checked.
  const [doctorCheck, setDoctorCheck] = useState<DoctorCheck>();
  const [doctorChecking, setDoctorChecking] = useState<DoctorChecking>();
  // A newer check (F5 during one) makes the older one stop.
  const checkRun = useRef(0);
  const [doctorRun, setDoctorRun] = useState<DoctorRun>();
  // The progress dialogs of the update and the repair: open from the confirmation until Esc after the end
  // (a repair that worked closes its own; a successful update ends with the viewer).
  const [updateDialog, setUpdateDialog] = useState(false);
  const [repairDialog, setRepairDialog] = useState(false);
  const accountState = useAccountState();
  // The active account's windows, shown read-only in the Account group.
  const quota = useQuota(accountState.current);
  const otherDirs = otherAccounts(accountState.accounts).map((a) => a.dir);
  const listEntries = settingsEntries(update, accountState, oneSession);
  // The settings the list has: a viewer of one session's are its own.
  const rows = listedRows(oneSession);
  const entries = listEntries.map(keyOf);
  // Kept by key: the releases arrive after the start and move the entries below them.
  const [selectedKey, setSelectedKey] = useState(() => positions.selected);
  const index = entries.includes(selectedKey ?? "") ? entries.indexOf(selectedKey!) : resolveKey(selectedKey, listEntries);
  const entry = listEntries[index];
  const row = "key" in entry ? entry : undefined;
  const reset = "id" in entry ? entry : undefined;
  const release = "kind" in entry ? entry : undefined;
  const accountEntry = "account" in entry ? entry : undefined;
  const current = row ? settings[row.key] : undefined;
  const entryKey = entries[index];
  const favorites = useFavorites(cwd, !oneSession ? "settings" : isRcViewer() ? "rcViewerSettings" : "sessionViewerSettings");
  // F5: settings.json is read again, so changes by other viewers show in every view, and npm and GitHub are asked again.
  // Claude Code's settings.json wins over the stored status line: a change by hand shows when the view is shown and on F5.
  const syncStatusLine = () => {
    if (oneSession) return;
    try {
      syncStatusLineSetting();
    } catch {
      // Unreadable files: the stored value stays.
    }
  };
  useEffect(() => {
    if (active) syncStatusLine();
  }, [active]);
  useOnReload(({ done }) => {
    syncStatusLine();
    reloadSettings();
    quota.refresh();
    if (doctorCheck) void runCheck();
    void update.recheck().then(done);
  });
  const marked = entries.filter((e) => favorites.isMarked(e)).length;
  // A setting is found by its value, group and name as listed; its details are what it does.
  const filter = useListFilter({
    items: listEntries,
    text: (e) =>
      "key" in e
        ? { list: haystack([rowValueName(e, settings[e.key]), e.group, e.label]), details: plainMarks(textOf(e.description, context)) }
        : "account" in e
          ? { list: haystack(["Account", accountLabel(e, accountState)]), details: accountLines(e, accountState, settings, 80, quota).join("\n") }
        : "id" in e
          ? { list: haystack(["Reset", e.label]), details: plainMarks(e.description) }
          : e.kind === "release"
            ? { list: haystack(["Releases", e.release.tag, e.release.title]), details: e.release.body }
            : { list: haystack(["Releases", entryLabel(e)]), details: "" },
    deps: [settings, update.releases, update.state, context, accountState, quota.limits, quota.reason],
    selected: index,
    select: (i) => select(i),
    layout,
    onTyping,
    marked: (e) => favorites.isMarked(keyOf(e)),
    restoreCopy: positions.pinned ? (e) => keyOf(e) === positions.selected : undefined,
  });

  const updating = update.run?.status === "running";
  // A check or a repair of the doctor under way.
  const doctorBusy = doctorRun?.status === "running" || doctorChecking !== undefined;
  const repairOpen = repairDialog && doctorRun !== undefined && doctorRun.status !== "done";
  // While the update, a check or a repair runs, the app keeps q, p and the other views away from it.
  const modal = confirmation !== undefined || avatarOpen || sessionsFilterOpen || updating || doctorBusy || flow.open;
  useEffect(() => {
    onModal?.(modal);
  }, [modal]);
  useEffect(() => positions.select(entryKey, undefined, filter.copySelected), [entryKey, filter.copySelected]);
  useEffect(() => {
    if (!asked) return;
    setSelectedKey(entries[resolveKey(asked.key, listEntries)]);
    if (asked.ask && canUpdate) askUpdate();
  }, [asked?.at]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const changed = rows.filter((r) => settings[r.key] !== defaultSettings()[r.key]);
  // A viewer of one session: the settings that differ from the project's viewer's now.
  const main = useMemo(() => (reset?.id === "main" ? readMainSettings() : undefined), [reset?.id, settings, confirmation]);
  const different = main ? rows.filter((r) => settings[r.key] !== main[r.key]) : [];
  const canReset = changed.length > 0 || marked > 0;
  const saved = useMemo(() => (reset?.id === "data" ? projectData(cwd) : []), [reset?.id, cwd, confirmation]);
  const editorSetup = useMemo(() => (reset?.id === "editor" ? readEditorSetup() : undefined), [reset?.id, confirmation, flash]);
  const findings = doctorCheck?.findings ?? [];
  const repairs = repairsOf(findings);
  const newer = newerReleases(update);
  const asOf = update.stale && update.checkedAt ? `as of ${day(new Date(update.checkedAt).toISOString())}` : undefined;

  function entryLabel(e: ReleaseEntry): string {
    if (e.kind === "release") return `v${e.release.version}${e.release.title !== e.release.tag ? ` ${e.release.title}` : ""}`;
    if (e.kind === "releases") return update.checking ? "checking…" : "release notes";
    const { state, run } = update;
    if (run) return `update to v${run.target}`;
    if (state.kind === "restart") return `restart with v${state.target}`;
    if (state.kind === "dev") return `v${state.target} is out`;
    return state.kind === "update" ? `update to v${state.target}` : "update";
  }

  function releaseHeader(e: ReleaseEntry): string[] {
    if (e.kind === "release") {
      const r = e.release;
      const cmp = compareVersions(r.version, VERSION);
      const details = [[day(r.date), cmp === 0 ? "installed" : cmp > 0 ? "new" : undefined, asOf].filter(Boolean).join(" · ")];
      return previewHeader(entryLabel(e), previewWidth, { marker: "◆ ", style: bold, details: r.url ? [...details, r.url] : details });
    }
    if (e.kind === "releases") return previewHeader("Releases", previewWidth, { marker: "◆ ", style: bold, details: [`update ${update.mode}`] });
    const detail = update.install !== "npm" ? `development install · v${VERSION}` : `installed v${VERSION}`;
    const title = entryLabel(e);
    return previewHeader(title[0].toUpperCase() + title.slice(1), previewWidth, {
      marker: "↑ ",
      style: bold,
      details: [[detail, newer.length > 0 ? plural(newer.length, "newer release") : undefined, asOf].filter(Boolean).join(" · ")],
    });
  }

  const header = useMemo(
    () =>
      fitHeader(
        reset
          ? previewHeader(reset.id === "doctor" ? "Doctor" : `Reset: ${reset.label}`, previewWidth, {
              marker: reset.id === "doctor" ? "✚ " : "↺ ",
              style: bold,
              details: [
                reset.id === "doctor"
                  ? doctorChecking
                    ? "checking…"
                    : doctorCheck
                      ? `${countText(findings)} · checked ${new Date(doctorCheck.at).toTimeString().slice(0, 5)}`
                      : "not checked yet"
                  : reset.id === "settings"
                    ? `${changed.length} changed${marked > 0 ? ` · ${marked} marked` : ""}`
                    : reset.id === "main"
                      ? `${different.length} different`
                    : reset.id === "data"
                      ? `${saved.length} of 4 files saved`
                      : reset.id === "editor"
                        ? editorSetup?.cco && !editorSetup.stale ? "set up" : "not set up"
                        : restartDetail(update.root || packageRoot()),
              ],
            })
          : accountEntry
            ? previewHeader(`Account: ${accountLabel(accountEntry, accountState)}`, previewWidth, {
                marker: "◉ ",
                style: bold,
                details: [
                  accountEntry.account === "quota"
                    ? (accountState.current?.email ?? "no account")
                    : `${accountState.accounts.length} ${accountState.accounts.length === 1 ? "account" : "accounts"} found`,
                ],
              })
          : release
            ? releaseHeader(release)
            : previewHeader(`${row!.group}: ${row!.label}`, previewWidth, {
                marker: "⚙ ",
                style: bold,
                details: [`${valueName(current!)} · default ${valueName(defaultSettings()[row!.key])}`],
              }),
        headerHeight,
      ),
    [entry, update, current, changed.length, different.length, marked, saved.length, doctorCheck, doctorChecking, previewWidth, headerHeight, accountState],
  );
  const lines = useMemo(
    () =>
      reset
        ? reset.id === "doctor"
          ? doctorLines(reset, doctorCheck, doctorChecking, doctorRun, previewWidth)
          : resetLines(reset, (reset.id === "main" ? different : changed).map((r) => `${r.group} ${r.label}`), reset.id === "main" ? 0 : marked, saved, previewWidth, editorSetup)
        : accountEntry
          ? accountLines(accountEntry, accountState, settings, previewWidth, quota)
        : release
          ? release.kind === "update"
            ? updateLines(update, previewWidth)
            : release.kind === "release"
              ? releaseLines(release.release, previewWidth)
              : releasesNote(update, previewWidth)
          : settingLines(row!, current!, previewWidth, context),
    [entry, update, current, changed.length, different, marked, saved, doctorCheck, doctorChecking, doctorRun, previewWidth, context, accountState, quota],
  );
  const viewport = bodyHeightBelow(header, bodyHeight);
  const scroll = positions.scroll(entryKey, lines.length, viewport);

  /** Stores `changes`; a new status line is written into Claude Code's settings.json first, and stays unchanged if that fails. */
  const set = (changes: Partial<Settings>) => {
    if (changes.statusLine !== undefined && changes.statusLine !== settings.statusLine) {
      try {
        applyStatusLine(changes.statusLine);
      } catch (err) {
        setFlash((err as Error).message);
        const { statusLine: _, ...rest } = changes;
        if (Object.keys(rest).length > 0) updateSettings(rest);
        return;
      }
    }
    updateSettings(changes);
  };
  const select = (i: number) => setSelectedKey(entries[Math.max(0, Math.min(entries.length - 1, i))]);
  const askResetSettings = () =>
    setConfirmation({
      title: "Reset all settings?",
      lines: [
        ...(changed.length > 0
          ? [`${changed.length} of ${rows.length} differ from the default:`, changed.map((r) => `${r.group} ${r.label}`).join(", ")]
          : ["Every setting is at its default."]),
        ...(marked > 0 ? [`The marks ★ of ${marked} ${marked === 1 ? "entry" : "entries"} are removed.`] : []),
        ...(oneSession ? ["The project's viewer keeps its own."] : []),
      ],
      onConfirm: () => {
        if (oneSession) resetSessionViewerSettings("defaults");
        else set({ ...defaultSettings() });
        favorites.clear();
      },
    });
  const askTakeMain = () =>
    setConfirmation({
      title: "Take the settings of the project's viewer?",
      lines: [`${different.length} of ${rows.length} differ from it:`, different.map((r) => `${r.group} ${r.label}`).join(", "), "From then on they are apart again."],
      onConfirm: () => resetSessionViewerSettings("main"),
    });
  const askEditor = () => {
    const setup = editorSetup ?? readEditorSetup();
    if (setup.unreadable) return setFlash("Claude Code's settings.json is no valid JSON: cco leaves it alone");
    const remove = setup.cco && !setup.stale;
    setConfirmation({
      title: remove ? "Take cco's prompt editor off Ctrl+G?" : "Open cco's prompt editor with Ctrl+G?",
      lines: [
        remove ? "VISUAL goes back to what it was before, or is removed." : `Sets VISUAL to: ${editorCommand()}`,
        `In ${tilde(claudeSettingsFile())}; the file before goes to settings.json.cco-backup.`,
        "Claude Code reads it when it starts: restart it.",
      ],
      onConfirm: () => {
        try {
          if (remove) removeEditor();
          else setUpEditor();
          setFlash(remove ? "Ctrl+G opens Claude Code's editor again after a restart" : "set up: restart Claude Code, then Ctrl+G opens cco's prompt editor");
        } catch (err) {
          setFlash((err as Error).message);
        }
      },
    });
  };
  const askResetData = () =>
    setConfirmation({
      title: "Delete the saved data of this project?",
      lines: [...saved.map((d) => `· ${d.name}`), "Settings, transcripts and git stay."],
      danger: true,
      onConfirm: () => onResetData?.(),
    });
  /** Checks group by group, each after a short pause that shows which one is being checked. */
  async function runCheck() {
    const run = ++checkRun.current;
    const findings: Finding[] = [];
    for (const group of DOCTOR_GROUPS) {
      setDoctorChecking({ current: group });
      await new Promise((resolve) => setTimeout(resolve, TIMING.checkStep));
      if (run !== checkRun.current) return;
      findings.push(...diagnoseGroup(group, { cwd }));
    }
    setDoctorChecking(undefined);
    setDoctorCheck({ findings, at: Date.now() });
  }
  const askCheck = () =>
    setConfirmation({
      title: "Run the doctor?",
      lines: [
        "Checks the installation, cco's files in ~/.claude/cco, the settings, the terminal and the hooks.",
        "Nothing is changed: repairs are offered with the report.",
      ],
      onConfirm: () => void runCheck(),
    });
  const askRepair = () =>
    setConfirmation({
      title: `Repair ${plural(countFindings(findings).repairable, "finding")}?`,
      lines: repairs.map((r) => `· ${r.label}`),
      onConfirm: () => {
        setRepairDialog(true);
        setDoctorRun({ results: [], status: "running" });
        void runRepairs(repairSteps(repairs), (results) => setDoctorRun({ results, status: "running" })).then((ok) => {
          setDoctorRun((run) => run && { ...run, status: ok ? "done" : "failed" });
          void runCheck();
        });
      },
    });
  const askRestart = () =>
    setConfirmation({
      title: "Restart the viewer?",
      lines: [`It opens again here, in this view, with ${restartDetail(update.root)}.`, "Claude Code keeps running; restart it for changes to the plugin."],
      onConfirm: () => onRestart?.(),
    });
  // Like q: with confirm quit off, no question. The app shows the restart's progress. The Remote Control Viewer asks itself: it
  // knows the prompts not sent that a restart loses.
  const restart = () => (settings.confirmQuit && !isRcViewer() ? askRestart() : onRestart?.());
  const { state } = update;
  const canUpdate = state.kind === "update" && !updating && update.run?.status !== "done";
  const askUpdate = () =>
    state.kind === "update" &&
    setConfirmation({
      title: `Update cco to v${state.target}?`,
      lines: [...UPDATE_STEPS.map((s) => s.command), "Then the viewer opens again with the new version."],
      onConfirm: () => {
        setUpdateDialog(true);
        update.start();
      },
    });
  // What c copies on the update entry: the commands still to run.
  const commandsToCopy = update.run?.status === "failed" ? remainingCommands(update.run.steps) : UPDATE_STEPS.map((s) => s.command);
  const onUpdate = release?.kind === "update";
  const copyCommands = () => void copy(commandsToCopy.join("\n")).then(() => setCopied(true));
  const copyRepairCommands = () => doctorRun && void copy(failedRepairCommands(doctorRun).join("\n")).then(() => setCopied(true));
  // A check shows its dialog too; after a repair that failed, that one stays in front.
  useProgress(
    updateDialog && update.run
      ? updateProgress(update.run, copyCommands, () => setUpdateDialog(false))
      : repairOpen
        ? repairProgress(doctorRun, copyRepairCommands, () => setRepairDialog(false))
        : doctorChecking && checkProgress(doctorChecking),
  );

  /** Enter (or a double click) on the selected entry: a reset or the update asks first, a setting takes its next value. */
  const activate = () => {
    if (filter.none) return;
    if (accountEntry?.account === "add") return flow.askAddAccount(cwd);
    if (accountEntry && "dir" in accountEntry) {
      const account = accountState.accounts.find((a) => a.dir === accountEntry.dir);
      return account && flow.accountMenu(account, cwd, sessionPath ? ownSession(sessionPath, cwd) : undefined, noSession);
    }
    if (reset) {
      if (reset.id === "settings") return canReset && askResetSettings();
      if (reset.id === "main") return different.length > 0 && askTakeMain();
      if (reset.id === "restart") return onRestart !== undefined && restart();
      if (reset.id === "editor") return askEditor();
      // Checked with problems to repair: Enter offers the repair; else it checks (again).
      if (reset.id === "doctor") return !doctorBusy && (repairs.length > 0 ? askRepair() : askCheck());
      return saved.length > 0 && askResetData();
    }
    if (onUpdate) {
      if (state.kind === "restart") return update.restart();
      return canUpdate && askUpdate();
    }
    if (row?.dialog === "avatar") return setAvatarOpen(true);
    if (row?.dialog === "sessions") return setSessionsFilterOpen(true);
    // The last view besides Settings stays: hiding it would leave only this one.
    if (row && !isLastView(settings, row.key)) set({ [row.key]: nextValue(row, current!) });
  };

  useInput(
    (input, key) => {
      // Ctrl+R reloads (App), which r must not take as "back to the default".
      if (isReloadKey(input, key) || filter.handleKey(input, key)) return;
      const mark = markKeys(input, key);
      if (mark === "toggle") {
        if (filter.none) return;
        if (favorites.isMarked(entryKey)) filter.unmarking(index);
        return favorites.toggle(entryKey);
      }
      if (mark) {
        const target = filter.nextMark(mark);
        return target !== undefined && select(target);
      }
      if (filter.none && (key.return || input === "r" || input === "c")) return;
      if (key.return && (reset || onUpdate || row || accountEntry)) return activate();
      // d moves an account to the trash (the Accounts view keeps it), u brings back the one moved last.
      if (input === "d" && accountEntry && "dir" in accountEntry) {
        const account = accountState.accounts.find((a) => a.dir === accountEntry.dir);
        return account && flow.askTrash(account);
      }
      if (input === "u" && flow.undoTrash()) return;
      if (onUpdate && input === "c") return copyCommands();
      if (input === "r" && row) return set({ [row.key]: defaultSettings()[row.key] });
      if (input === "R" && canReset) return askResetSettings();
      handleNavigation(input, key, { ...filter.nav, scroll, page: viewport - 2 });
    },
    { isActive: active && confirmation === undefined && !avatarOpen && !sessionsFilterOpen && !progressOpen && !filter.open && !flow.open },
  );

  /** What a row shows: the label, and at its right end the value (or mark); the group is the separator above it. */
  const rowParts = (e: Entry): { value: string; color?: string; background?: string; label: string } => {
    if ("key" in e) {
      const value = settings[e.key];
      return { value: rowValueName(e, value), color: value === defaultSettings()[e.key] ? undefined : "yellow", label: e.label };
    }
    if ("account" in e && e.account === "quota") {
      // The fuller window's percentage, coloured as in the top bar.
      const windows = [quota.limits?.fiveHour, quota.limits?.sevenDay].filter((w) => w !== undefined);
      const percent = windows.length > 0 ? Math.max(...windows.map(percentOf)) : undefined;
      const color = percent === undefined || quota.stale ? undefined : LEVEL_COLOR[levelOf(percent)];
      return { value: percent === undefined ? "" : `${percent}%`, color, label: accountLabel(e, accountState) };
    }
    if ("account" in e) {
      const account = accountOf(e, accountState);
      const color = account ? colorNameOf(account, accountState, settings.accountColor) : undefined;
      const avatar = account && avatarOfAccount(account, accountState, settings.accountAvatar);
      // A badge like the "cco" in the top bar, readable on any colour, also black on a black pane: the avatar, else the colour's name.
      return { value: color ? ` ${avatar ?? color} ` : "", color: color && ACCOUNT_COLORS[color], background: color, label: accountLabel(e, accountState) };
    }
    if ("id" in e) return { value: e.id === "doctor" ? "✚" : "↺", label: e.label };
    if (e.kind === "release") {
      const cmp = compareVersions(e.release.version, VERSION);
      return { value: cmp === 0 ? "installed" : cmp > 0 ? "new" : "", color: cmp === 0 ? "green" : "yellow", label: entryLabel(e) };
    }
    if (e.kind === "update") return { value: state.kind === "restart" ? "↻" : "↑", color: "yellow", label: entryLabel(e) };
    return { value: "", label: entryLabel(e) };
  };

  // What Enter on a reset entry would do; nothing while there is nothing to reset (as `activate` decides).
  const resetWorks =
    reset?.id === "settings"
      ? canReset
      : reset?.id === "main"
        ? different.length > 0
        : reset?.id === "restart"
          ? onRestart !== undefined
          : reset?.id === "editor" || reset?.id === "doctor" || saved.length > 0;
  const entryFooter: FooterItem[] = filter.none
    ? []
    : reset
    ? reset.id === "doctor"
      ? doctorBusy
        ? []
        : repairs.length > 0
        ? [
            { text: "↵ repair", priority: 4 },
            { text: "F5 check", priority: 3 },
          ]
        : [{ text: "↵ check", priority: 4 }]
      : resetWorks
        ? [{ text: "↵ reset", priority: 4 }]
        : []
    : onUpdate
      ? [
          ...(canUpdate ? [{ text: "↵ update", priority: 4 }] : state.kind === "restart" ? [{ text: "↵ restart", priority: 4 }] : []),
          { text: "c copy commands", priority: 3 },
        ]
      : accountEntry
        ? [
            ...("dir" in accountEntry
              ? [
                  { text: "↵ actions…", priority: 4 },
                  { text: "d delete", priority: 2 },
                ]
              : accountEntry.account === "add"
                ? [{ text: "↵ add an account…", priority: 4 }]
                : []),
            { text: "F5 reload", priority: 2 },
          ]
        : release
        ? [{ text: "F5 check", priority: 2 }]
        : row
          ? [
              // The last view besides Settings stays on: Enter leaves it.
              ...(row.dialog ? [{ text: "↵ choose…", priority: 4 }] : isLastView(settings, row.key) ? [] : [{ text: "↵ change", priority: 4 }]),
              ...(settings[row.key] === defaultSettings()[row.key] ? [] : [{ text: "r default", priority: 3 }]),
            ]
          : [];
  return (
    <>
      <Screen
        layout={layout}
        mode="settings"
        status={
          <Text dimColor={!focused}>
            {/* The filter's count first: the path can be long. */}
            {filter.shown && `${filter.count(listEntries.length)} entries · `}
            {copied && <Text color="green">copied · </Text>}
            {tilde(ownSettingsFile())}
            {changed.length > 0 && <Text color="yellow">{` · ${changed.length} changed`}</Text>}
            {update.checking && ` · checking for updates…`}
          </Text>
        }
        list={
          <List
            onPick={select}
            // A double click does what Enter does.
            onClick={(i) => isDoubleClick(i) && i === index && !modal && activate()}
            items={listEntries}
            shown={filter.shown}
            pinned={filter.pinned}
            filter={filter.banner}
            selected={index}
            height={listHeight}
            empty={filter.empty ?? "No settings"}
            itemKey={keyOf}
            group={groupOf}
            render={(e, isSelected) => {
              const star = favorites.isMarked(keyOf(e));
              const { value, color, background, label } = rowParts(e);
              // The value keeps its place at the right end; a label too long for the rest is cut (or scrolls).
              const labelWidth = Math.max(4, listWidth - (star ? 2 : 0) - (value ? stringWidth(value) + 1 : 0));
              const pad = Math.max(0, labelWidth - stringWidth(label));
              return (
                <>
                  {star && <Star />}
                  <EntryText text={label} width={labelWidth} selected={isSelected} active={active && !modal} />
                  {value && (
                    <Text>
                      {" ".repeat(pad + 1)}
                      <Text color={color} backgroundColor={background}>
                        {value}
                      </Text>
                    </Text>
                  )}
                </>
              );
            }}
          />
        }
        preview={
          filter.none ? (
            <Text dimColor>No setting matches the filter</Text>
          ) : (
            <Preview
              header={header}
              lines={lines}
              scroll={scroll.scroll}
              width={previewWidth}
              height={bodyHeight}
              onWheel={(d) => scroll.by(d)}
            />
          )
        }
        footer={flash ?? [
          { text: "↑↓ setting", priority: 4 },
          ...entryFooter,
          ...markFooter(favorites.isMarked(entryKey), marked, !filter.none),
          ...filter.footer,
          ...(canReset ? [{ text: "R reset all", priority: 2 }] : []),
        ]}
      />
      {confirmation && (
        <ConfirmDialog layout={layout} confirmation={confirmation} onClose={() => setConfirmation(undefined)} />
      )}
      {avatarOpen && (
        <AvatarDialog
          layout={layout}
          value={settings.accountAvatar}
          onSave={(avatar) => {
            set({ accountAvatar: avatar });
            setAvatarOpen(false);
          }}
          onCancel={() => setAvatarOpen(false)}
        />
      )}
      {sessionsFilterOpen && (
        <SessionFilterDialog
          layout={layout}
          initial={sessionFilter(settings, claudeDir(), otherDirs)}
          folderName={basename(cwd) || cwd}
          accounts={filterAccounts(accountState.accounts, claudeDir())}
          remote={settings.remoteApi}
          onApply={(next) => {
            set(filterSettings(next, claudeDir(), otherDirs));
            setSessionsFilterOpen(false);
          }}
          onClose={() => setSessionsFilterOpen(false)}
        />
      )}
      {flow.element}
      {filter.dialog}
    </>
  );
}
