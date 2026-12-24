import { Box, Text, measureElement, useWindowSize, type DOMElement, type Key } from "ink";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import stringWidth from "string-width";
import { paneSwitchKey, useFocused } from "./focus.js";
import { isListFold, isViewShown, LIST_WIDTH_SETTINGS, type ColumnWidth, type CompactColumns, type CompactSplit, type CompactView, type ListFold, type ListOrder, type ListWidth, type Settings } from "../settings.js";
import { useSetting, useSettings } from "./useSetting.js";
import { useMouse } from "./mouse.js";
import { snowGround } from "./snowGround.js";
import { useReload } from "./reload.js";
import { useUpdateInfo } from "./useUpdate.js";
import { VERSION } from "../version.js";
import { ACCOUNT_COLORS, type AccountColorName } from "../account.js";
import { avatarLead } from "../avatar.js";
import { entryGroups, periodLabel, periodOf, ruleText, separatorsAt, type Period } from "./days.js";
import { PINNED_LABEL, type PinnedRows } from "../pinned.js";
import { centredBadge } from "./Preview.js";
import { wrapRows } from "../render/wrapMap.js";

/** `text` followed by spaces up to `width` columns. */
const padColumns = (text: string, width: number) => text + " ".repeat(Math.max(0, width - stringWidth(text)));

/** A short message of the app for the preview's bottom row, like "copied" (the list width after < or >). */
export const ScreenNoticeContext = createContext<string | undefined>(undefined);

export type Mode = "chat" | "git" | "plan" | "sessions" | "settings" | "monitor" | "accounts" | "todo";

export interface Layout {
  columns: number;
  rows: number;
  listWidth: number;
  previewWidth: number;
  bodyHeight: number;
  /** The compact view: no help line below, and previews keep their header to one line. */
  compact?: boolean;
  /** Compact `stacked`: the list is above the preview (`bodyHeight` is the preview's), `listWidth` is one column's. */
  stacked?: boolean;
  /** The rows of the list, where they differ from `bodyHeight` (stacked). */
  listHeight?: number;
  /** The list's columns (stacked), `listWidth` wide each with a column between. */
  listColumns?: number;
  /** The height previews fit their sticky header to (`fitHeader`): the body's, or in the compact view one that allows a line and the rule. */
  headerHeight?: number;
  /** `|`, `<` and `>` past the ends: the list or the preview takes the whole pane. */
  fold?: ListFold;
}

/** Each list width as a share of the pane's columns, kept within `min` and `max` columns. */
export const LIST_WIDTHS: Record<ColumnWidth, { share: number; min: number; max: number }> = {
  narrow: { share: 0.2, min: 16, max: 30 },
  normal: { share: 0.3, min: 20, max: 40 },
  wide: { share: 0.4, min: 24, max: 60 },
  wider: { share: 0.5, min: 30, max: 80 },
};

/** Columns the preview keeps at least: a wider list stops there, but never below the normal width. */
const MIN_PREVIEW = 20;

/** The columns of a list of `width` in a pane of `columns`. */
export function listColumns(columns: number, width: ColumnWidth): number {
  const of = (w: ColumnWidth) => Math.min(LIST_WIDTHS[w].max, Math.max(LIST_WIDTHS[w].min, Math.floor(columns * LIST_WIDTHS[w].share)));
  // list + border + padding + the preview
  return Math.min(of(width), Math.max(columns - 3 - MIN_PREVIEW, of("normal")));
}

/**
 * The layout of a list of `width`. At `hidden` the preview takes the pane, at `full` the list does; a detail
 * opened from the full list (`drilled`) shows like `hidden`. The side out of sight keeps the normal width.
 */
export function layoutOf(
  columns: number,
  rows: number,
  width: ListWidth = "normal",
  drilled = false,
  compact: CompactView = "off",
  stack: { columns: CompactColumns; split: CompactSplit } = { columns: "2", split: "20%" },
): Layout {
  if (compact === "stacked") return stackedLayout(columns, rows, stack.columns, stack.split);
  // The compact view shows the list over the whole pane, the preview in its place when drilled; the stored width is not used.
  if (compact === "single") width = "full";
  const fold = drilled ? "hidden" : isListFold(width) ? width : undefined;
  const listWidth = listColumns(columns, isListFold(width) ? "normal" : width);
  // list + border + padding
  const previewWidth = Math.max(MIN_PREVIEW, columns - listWidth - 3);
  return {
    columns,
    rows,
    listWidth: fold === "full" ? columns : listWidth,
    // Only the scroll bar's column beside it.
    previewWidth: fold === "hidden" ? Math.max(MIN_PREVIEW, columns - 1) : previewWidth,
    // The top bar, and the help line below unless compact.
    bodyHeight: Math.max(3, rows - (compact !== "off" ? 1 : 2)),
    compact: compact !== "off",
    headerHeight: compact !== "off" ? 4 : Math.max(3, rows - 2),
    fold,
  };
}

/** The list's share of the stacked pane's height. */
const SPLIT_SHARES: Record<CompactSplit, number> = { "10%": 0.1, "20%": 0.2, "30%": 0.3, "40%": 0.4, "50%": 0.5 };

/**
 * The stacked layout: the list above the preview, a rule between them, both as wide as the pane. The list has
 * `listColumns` columns of `listWidth` with a column between; the rows below the top bar are shared by `split`.
 */
export function stackedLayout(columns: number, rows: number, listColumns: CompactColumns, split: CompactSplit): Layout {
  const count = Number(listColumns);
  const total = Math.max(5, rows - 1);
  const listHeight = Math.min(total - 3, Math.max(3, Math.round(total * SPLIT_SHARES[split])));
  return {
    columns,
    rows,
    listWidth: Math.max(8, Math.floor((columns - (count - 1)) / count)),
    previewWidth: Math.max(MIN_PREVIEW, columns - 1),
    bodyHeight: Math.max(3, total - listHeight - 1),
    listHeight,
    listColumns: count,
    compact: true,
    stacked: true,
    headerHeight: 4,
  };
}

/**
 * The Remote Control Viewer's layout (`cco rc-viewer`): its sessions column of `sessions` width on the left (`aside`, 0 when hidden, the
 * whole window when full), and in what it leaves, after its border and padding, the turns of `turns` width and the chat.
 * `columns` stays the window's, for the top bar.
 */
export function rcViewerLayout(columns: number, rows: number, sessions: ListWidth, turns: ListWidth): { layout: Layout; aside: number } {
  const aside = sessions === "hidden" ? 0 : sessions === "full" ? columns : listColumns(columns, sessions);
  const rest = aside > 0 && aside < columns ? columns - aside - 2 : columns;
  return { aside, layout: { ...layoutOf(rest, rows, turns), columns, rows } };
}

/** `layout` with `rows` fewer at the bottom, for what is drawn below the view (a session viewer's or the Remote Control Viewer's prompt line). */
export function shorter(layout: Layout, rows: number): Layout {
  const less = (n: number | undefined) => (n === undefined ? undefined : Math.max(1, n - rows));
  return { ...layout, rows: Math.max(4, layout.rows - rows), bodyHeight: less(layout.bodyHeight)!, listHeight: less(layout.listHeight), headerHeight: less(layout.headerHeight) };
}

/** The layout of each view, with the list width its setting gives (and a drilled detail); without a view, the normal width (dialogs). */
export function useLayouts(): (mode?: Mode, drilled?: boolean) => Layout {
  const { columns, rows } = useWindowSize();
  const settings = useSettings();
  const stack = { columns: settings.compactColumns, split: settings.compactSplit };
  return (mode, drilled) => layoutOf(columns, rows, mode ? settings[LIST_WIDTH_SETTINGS[mode]] : "normal", drilled, mode ? settings.compactView : "off", stack);
}

export interface Scroll {
  /** First visible line, clamped to the content. */
  scroll: number;
  max: number;
  set: (n: number) => void;
  by: (delta: number) => void;
  /** Where the view is: "all", "top", "end", or the lines shown in between, e.g. "121–160/300". */
  position: string;
}

/**
 * Scroll helpers over a position kept elsewhere (`raw` may exceed the content,
 * e.g. after it shrank; it is clamped when read).
 */
export function makeScroll(
  raw: number,
  setRaw: Dispatch<SetStateAction<number>>,
  lineCount: number,
  height: number,
): Scroll {
  const max = Math.max(0, lineCount - height);
  const clamp = (n: number) => Math.max(0, Math.min(max, n));
  const clamped = Math.min(raw, max);
  return {
    scroll: clamped,
    max,
    set: (n) => setRaw(clamp(n)),
    // Functional update so several keys in one input chunk all count.
    by: (delta) => setRaw((s) => clamp(Math.min(s, max) + delta)),
    position: scrollPosition(clamped, max, lineCount, height),
  };
}

/** The status text for a view at `scroll` (see `Scroll.position`). */
export function scrollPosition(scroll: number, max: number, lineCount: number, height: number): string {
  if (lineCount <= height) return "all";
  if (scroll <= 0) return "top";
  if (scroll >= max) return "end";
  return `${scroll + 1}–${scroll + height}/${lineCount}`;
}

/** Vertical scroll position within `lineCount` lines shown `height` at a time. */
export function useScroll(lineCount: number, height: number): Scroll {
  const [scroll, setScroll] = useState(0);
  return makeScroll(scroll, setScroll, lineCount, height);
}

/**
 * Navigation shared by all views, one modifier per thing it moves: ↑↓ and Ctrl+↑↓ switch item, Home/End and
 * Ctrl+Home/End (also Shift+Home/End) go to the first/last item; Alt is the preview's: Alt+↑↓ scroll it by line,
 * Alt+Home/End to its top/bottom (Alt+←→ sideways, in the views that have it), PgUp/PgDn by page. Shift+↑↓ (marks,
 * see markKeys) is swallowed here, so lists without marks do not take it for a plain ↑↓. ←→ do nothing.
 * Returns true when the key was handled.
 */
export function handleNavigation(
  input: string,
  key: Key,
  nav: { select: (delta: number) => void; first: () => void; last: () => void; scroll: Scroll; page: number },
): boolean {
  const { select, scroll, page } = nav;
  if (key.upArrow || key.downArrow) {
    const dir = key.upArrow ? -1 : 1;
    if (key.meta) scroll.by(dir);
    else if (!key.shift) select(dir);
  } else if (key.pageUp) scroll.by(-page);
  else if (key.pageDown) scroll.by(page);
  else if (key.home) (key.meta ? scroll.set(0) : nav.first());
  else if (key.end) (key.meta ? scroll.set(scroll.max) : nav.last());
  else if (input === "g") nav.first();
  else if (input === "G") nav.last();
  else return false;
  return true;
}

/** Alt+← or Alt+→: the preview sideways (`HSCROLL_STEP`), while wrap is off. */
export function sidewaysKey(key: Key): -1 | 1 | undefined {
  if (!key.meta || key.ctrl || key.shift) return undefined;
  return key.leftArrow ? -1 : key.rightArrow ? 1 : undefined;
}

/**
 * ↑↓ or Home/End with Shift, Ctrl or Alt, or ←→ with Alt: in a viewer's prompt line these move through the sessions
 * (Shift), the turns (Ctrl) and the answer (Alt), so the line leaves them alone.
 */
export function isModifiedNav(key: Key): boolean {
  if ((key.upArrow || key.downArrow || key.home || key.end) && (key.shift || key.ctrl || key.meta)) return true;
  return Boolean((key.leftArrow || key.rightArrow) && key.meta);
}

/**
 * Alt with a letter or digit: the key itself (`t`, `A`, `1`), for the view it belongs to, from a viewer's prompt line
 * and every column, the keys staying where they are. Ink reports Alt only with letters and digits (`ESC <` arrives as
 * a plain `<`), so other keys have no Alt variant.
 */
export function altKey(input: string, key: Key): string | undefined {
  return key.meta && !key.ctrl && /^[a-zA-Z0-9]$/.test(input) ? input : undefined;
}

/** A key a viewer's prompt line leaves to the views: Alt with a letter or digit (`altKey`), Ctrl+F (the chat's filter). */
export const isViewKey = (input: string, key: Key): boolean => altKey(input, key) !== undefined || (key.ctrl === true && input === "f");

/**
 * Marks (favourites) work the same in every list: Space marks or unmarks the
 * selected entry, Shift+↑/↓ jump to the previous / next marked one.
 */
export function markKeys(input: string, key: Key): "toggle" | 1 | -1 | undefined {
  if (input === " ") return "toggle";
  if (key.shift && !key.ctrl && !key.meta && key.upArrow) return -1;
  if (key.shift && !key.ctrl && !key.meta && key.downArrow) return 1;
  return undefined;
}

/**
 * Help-line items for marks: highlighted while the selected entry is marked;
 * `␣ mark` only where the selected entry can be marked (`canMark`).
 */
export function markFooter(currentMarked: boolean, markedCount: number, canMark = true): FooterItem[] {
  return [
    ...(canMark || currentMarked ? [{ text: "␣ mark", on: currentMarked }] : []),
    ...(markedCount > 0 ? [{ text: "⇧↑↓ marked", priority: 2 }] : []),
  ];
}

/** The ★ that starts a marked entry in a list. */
export function Star() {
  return <Text color="yellow">★ </Text>;
}

/** The part of `text` between columns `start` and `start + width`. */
export function sliceColumns(text: string, start: number, width: number): string {
  let col = 0;
  let out = "";
  for (const ch of text) {
    const w = stringWidth(ch);
    if (col >= start && col + w <= start + width) out += ch;
    col += w;
  }
  return out;
}

const MARQUEE_STEP_MS = 100;
/** Ticks to rest at either end before moving on. */
const MARQUEE_PAUSE = 12;
/** A marquee moves at most this many columns, then starts over; long prompts would take minutes otherwise. */
export const MARQUEE_MAX_SCROLL = 250;

/**
 * Columns a marquee is shifted at `tick`: rest at the start, move one column
 * per tick up to the end of the text but at most `MARQUEE_MAX_SCROLL`, rest,
 * then start over.
 */
export function marqueeOffset(tick: number, overflow: number): number {
  const distance = Math.min(overflow, MARQUEE_MAX_SCROLL);
  if (distance <= 0) return 0;
  const pos = tick % (distance + 2 * MARQUEE_PAUSE);
  return Math.min(distance, Math.max(0, pos - MARQUEE_PAUSE));
}

/**
 * Text that fits `width` columns on one line, scrolling when it is longer
 * (see `marqueeOffset`). Line breaks and runs of spaces become one space.
 * Owns its timer so only this element re-renders while it moves.
 */
export function Marquee({ text, width, active, lead }: { text: string; width: number; active: boolean; lead?: Lead }) {
  const line = text.replace(/\s+/g, " ").trim();
  const overflow = Math.max(0, stringWidth(line) - width);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    setTick(0);
    if (!active || overflow === 0) return;
    const timer = setInterval(() => setTick((n) => n + 1), MARQUEE_STEP_MS);
    return () => clearInterval(timer);
  }, [line, width, active, overflow]);

  if (overflow === 0) return <Led text={line} offset={0} lead={lead} />;
  const offset = marqueeOffset(tick, overflow);
  return <Led text={sliceColumns(line, offset, width)} offset={offset} lead={lead} />;
}

/** The first `columns` of an entry's text in their own colour, e.g. the name of a slash command. */
export interface Lead {
  columns: number;
  color: string;
}

/** `text`, the visible part of an entry from column `offset` on, split into what is left of its lead and the rest. */
export function leadParts(text: string, offset: number, lead?: Lead): [string, string] {
  const n = lead ? Math.max(0, lead.columns - offset) : 0;
  return n === 0 ? ["", text] : [sliceColumns(text, 0, n), sliceColumns(text, n, Infinity)];
}

function Led({ text, offset, lead }: { text: string; offset: number; lead?: Lead }) {
  const [head, rest] = leadParts(text, offset, lead);
  if (!head) return <>{text}</>;
  return (
    <>
      <Text color={lead!.color}>{head}</Text>
      {rest}
    </>
  );
}

const SPINNER_FRAMES = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
const SPINNER_STEP_MS = 80;

/** One column that spins while `active`, like Claude Code's own; owns its timer so only it re-renders. */
export function Spinner({ active }: { active: boolean }) {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setFrame((n) => (n + 1) % SPINNER_FRAMES.length), SPINNER_STEP_MS);
    return () => clearInterval(timer);
  }, [active]);
  return <Text color="#d97757">{SPINNER_FRAMES[frame]}</Text>;
}

/**
 * A list entry's text in `width` columns: the selected entry scrolls when it
 * is too long (while the view is `active` and the `marquee` setting is on),
 * the others are cut with "…".
 */
export function EntryText({ text, width, selected, active, lead }: { text: string; width: number; selected: boolean; active: boolean; lead?: Lead }) {
  const [marquee] = useSetting("marquee");
  return selected && marquee ? <Marquee text={text} width={width} active={active} lead={lead} /> : <Led text={truncate(text, width)} offset={0} lead={lead} />;
}

export const dim = (s: string) => `\u001b[2m${s}\u001b[22m`;
export const bold = (s: string) => `\u001b[1m${s}\u001b[22m`;

/**
 * Heading shown at the top of the preview: `text` wrapped after a two-column
 * marker, optional dim detail lines, then a separator rule.
 */
export function previewHeader(
  text: string,
  width: number,
  opts: {
    marker: string;
    style: (s: string) => string;
    details?: string[];
    wrap?: (text: string, width: number) => string[];
  },
): string[] {
  const wrap = opts.wrap ?? ((t: string, w: number) => wrapRows(t, w, { hard: true }));
  const wrapped = wrap(text, width - 2);
  return [
    ...wrapped.map((l, i) => (i === 0 ? opts.marker : "  ") + opts.style(l)),
    ...(opts.details ?? []).map((d) => "  " + dim(d)),
    dim("─".repeat(width)),
  ];
}

/**
 * Dim horizontal rule, optionally with a label such as a key hint, and with `right` the first of
 * those texts that fits at its right end (`── label ──── right ──`); none when none does.
 */
export function rule(width: number, label?: string, right: string[] = []): string {
  const text = label ? `── ${label} ` : "";
  const tail = ruleTail(width, label, right);
  return dim(text + "─".repeat(Math.max(0, width - stringWidth(text) - stringWidth(tail))) + tail);
}

/** The end of `rule(width, label, right)` that holds the right text, `" right ──"`, or "" when none fits. */
export function ruleTail(width: number, label: string | undefined, right: string[]): string {
  const used = label ? stringWidth(`── ${label} `) : 0;
  // At least three dashes stay between the label and the right text.
  const fit = right.find((r) => used + 3 + stringWidth(` ${r} ──`) <= width);
  return fit ? ` ${fit} ──` : "";
}

/** Wraps a file path after "/" or "\" separators, splitting a segment only when it alone is too wide. */
export function wrapPath(path: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const segment of path.split(/(?<=[/\\])/)) {
    if (line && stringWidth(line + segment) > width) {
      lines.push(line);
      line = "";
    }
    line += segment;
    while (stringWidth(line) > width) {
      const head = sliceColumns(line, 0, width);
      lines.push(head);
      line = line.slice(head.length);
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** Wraps `text` to `width` columns (ANSI kept), its lines after the first behind `indent`; line breaks stay. */
export function wrapLines(text: string, width: number, indent = ""): string[] {
  const room = Math.max(4, width - stringWidth(indent));
  // Each part keeps its own leading spaces (a command's indentation); a row it breaks into does not.
  const rows = text.split("\n").flatMap((part) =>
    wrapRows(part, room, { hard: true, trim: false })
      .map((row, i) => (i === 0 ? row : row.replace(/^ +/, ""))),
  );
  return rows.map((row, i) => (i === 0 ? row : indent + row));
}

/** At most `max` lines; what is left over is named in a dim last line. */
export function capLines(lines: string[], max: number): string[] {
  if (lines.length <= max) return lines;
  const left = lines.length - max;
  return [...lines.slice(0, max), dim(`… ${left} more line${left === 1 ? "" : "s"}`)];
}

export function truncate(text: string, width: number): string {
  const line = text.split("\n")[0].replace(/\s+/g, " ").trim();
  if (stringWidth(line) <= width) return line;
  let out = "";
  for (const ch of line) {
    if (stringWidth(out + ch) > width - 1) break;
    out += ch;
  }
  return out + "…";
}

/** Background of the top bar while the viewer has the focus: a dark blue that keeps its text readable. */
const FOCUS_BAR = "#0e2f55";
/**
 * Top bar backgrounds for the session colours of /color, as Claude Code names
 * them: dark enough for white text, and darker still while the focus is
 * elsewhere, so the bar keeps showing the focus.
 */
export const SESSION_BARS: Record<string, { focused: string; unfocused: string }> = {
  red: { focused: "#7a1f1f", unfocused: "#3d1616" },
  orange: { focused: "#7a3f0e", unfocused: "#3d240e" },
  yellow: { focused: "#6b5a0e", unfocused: "#36300f" },
  green: { focused: "#1e5e2c", unfocused: "#15311b" },
  cyan: { focused: "#0e5a60", unfocused: "#0f3134" },
  blue: { focused: "#1c4b8c", unfocused: "#13263f" },
  purple: { focused: "#4f2d80", unfocused: "#2a1b42" },
  pink: { focused: "#7a2a5e", unfocused: "#3f1a33" },
};
/** The colour of the shown session (/color); undefined for none, or one cco does not know. */
export const SessionColorContext = createContext<string | undefined>(undefined);

/** The account's colour for the "cco" in the top bar; undefined for none (no account, or the badge off). */
export const AccountBadgeContext = createContext<AccountColorName | undefined>(undefined);
/** The account's avatar in place of the "cco"; undefined keeps "cco". */
export const AccountAvatarContext = createContext<string | undefined>(undefined);

/** A cco run from a checkout: the top bar ends in DEV, a click on it calls this (the switch to the release). Undefined for an installed one. */
export const DevContext = createContext<(() => void) | undefined>(undefined);
/** The top bar's mark of a cco run from a checkout. */
export const DEV_LABEL = " DEV ";
/** Its background: brighter than the red session bar, so it stands out on it too. */
const DEV_BACKGROUND = "#d02020";

/** A viewer of one session (`--session`, `--remote`): its top bar shows the session's title after its two tabs. Undefined for the project's viewer. */
export const OneSessionContext = createContext<{ title: string } | undefined>(undefined);

/** The top bar's background: the session colour's, else the blue focus bar while focused. */
export function barBackground(color: string | undefined, focused: boolean): string | undefined {
  const bar = color ? SESSION_BARS[color] : undefined;
  if (bar) return focused ? bar.focused : bar.unfocused;
  return focused ? FOCUS_BAR : undefined;
}
/** Background of the list selection while the focus is elsewhere, like an inactive editor list. */
const INACTIVE_SELECTION = "#3a3d41";

/** What a tab of the top bar does instead of showing a view: the Remote Control Viewer's 9 starts a new session. */
export type TabAction = "new-session";

/** A tab of the top bar: its number key, its name and the view it shows, or the action it opens (never shown as the open one). */
export type Tab = { key: string; label: string } & ({ mode: Mode; action?: undefined } | { action: TabAction; mode?: undefined });

/** The top bar's tabs, in order, with their number key. */
const TABS: (Tab & { mode: Mode })[] = [
  { key: "1", label: "Chat", mode: "chat" },
  { key: "2", label: "Changes", mode: "git" },
  { key: "3", label: "Plan", mode: "plan" },
  { key: "4", label: "Sessions", mode: "sessions" },
  { key: "5", label: "Monitor", mode: "monitor" },
  { key: "6", label: "Settings", mode: "settings" },
  { key: "7", label: "Todo", mode: "todo" },
];
/**
 * The Remote Control Viewer's tabs (`cco rc-viewer`): its three columns, drawn by the chat, the sessions of every project, the
 * Monitor of every account, its own settings, and 9, which starts a new session (a dialog over the view shown).
 */
export const RC_VIEWER_TABS: Tab[] = [
  { key: "1", label: "Remote Control", mode: "chat" },
  { key: "2", label: "Sessions", mode: "sessions" },
  { key: "3", label: "Monitor", mode: "monitor" },
  { key: "4", label: "Settings", mode: "settings" },
  { key: "9", label: "New Session", action: "new-session" },
];

/** Tabs of its own instead of the views' (the Remote Control Viewer's); undefined for the views'. */
export const TabSetContext = createContext<Tab[] | undefined>(undefined);

/** A tab's text; in the compact view only the open one has its name, the others just their number. */
const tabText = (tab: Tab, short = false) => (short ? ` ${tab.key} ` : ` ${tab.key} ${tab.label} `);

/** The tabs shown while `mode` is open: a hidden view shows its tab only while it is open (opened by a /cco:… command). Tabs of one's own all show. */
function shownTabs(settings: Settings, mode: Mode, own?: Tab[]) {
  return own ?? TABS.filter((t) => t.mode === mode || isViewShown(settings, t.mode));
}

/**
 * The view whose tab is at column `x` of the top bar, or undefined; the "cco" (or the account's `avatar`) at its
 * start is the Accounts view's (0), unless that is off.
 */
export function tabAt(x: number, settings: Settings, mode: Mode, avatar?: string, own?: Tab[]): Mode | undefined {
  const lead = stringWidth(avatarLead(avatar));
  if (x >= 0 && x < lead) return !own && isViewShown(settings, "accounts") ? "accounts" : undefined;
  return tabHit(x - lead - 1, settings, mode, own)?.mode;
}

/** The action of the tab at column `x` of the top bar (the Remote Control Viewer's 9), or undefined. */
export function tabActionAt(x: number, settings: Settings, mode: Mode, avatar?: string, own?: Tab[]): TabAction | undefined {
  return tabHit(x - stringWidth(avatarLead(avatar)) - 1, settings, mode, own)?.action;
}

/** The tab at column `x` counted from the first tab's start. */
function tabHit(x: number, settings: Settings, mode: Mode, own?: Tab[]): Tab | undefined {
  let start = 0;
  for (const tab of shownTabs(settings, mode, own)) {
    const end = start + tabText(tab, settings.compactView !== "off" && tab.mode !== mode).length;
    if (x >= start && x < end) return tab;
    start = end;
  }
  return undefined;
}

/** After the last tab: the status that follows is the view's, not a tab. */
export const TAB_SEPARATOR = " │";

/** The columns the session's title takes at most in the top bar of a viewer of one session. */
const VIEWER_TITLE_WIDTH = 40;

function Tabs({ mode, focused }: { mode: Mode; focused: boolean }) {
  const settings = useSettings();
  const badge = useContext(AccountBadgeContext);
  const avatar = useContext(AccountAvatarContext);
  const viewer = useContext(OneSessionContext);
  const own = useContext(TabSetContext);
  const compact = settings.compactView !== "off" && !own;
  const lead = (
    <Text bold inverse={mode === "accounts"} color={badge ? ACCOUNT_COLORS[badge] : focused ? "whiteBright" : "cyan"} backgroundColor={badge}>
      {avatarLead(avatar)}
    </Text>
  );
  return (
    <Text>
      {/* Cyan is hard to read on the blue focus bar. On the account's colour the text takes the colour readable on it. */}
      {/* The "cco" (or the avatar) is the Accounts view's tab (0): shown inverse like a tab while that view is open. */}
      {lead}
      <Text> </Text>
      {shownTabs(settings, mode, own).map((tab) =>
        tab.mode === mode ? (
          <Text key={tab.key} inverse bold>
            {tabText(tab)}
          </Text>
        ) : (
          <Text key={tab.key} dimColor={!focused}>
            {tabText(tab, compact)}
          </Text>
        ),
      )}
      {/* A viewer of one session: its two tabs, then whose chat it is. */}
      {viewer && <Text dimColor={!focused}>{` ${truncate(viewer.title, VIEWER_TITLE_WIDTH)}`}</Text>}
      {/* Where the tabs end and the status (counts, positions) begins. */}
      <Text dimColor>{TAB_SEPARATOR}</Text>
    </Text>
  );
}

/**
 * A column left of the view's list (the Remote Control Viewer's sessions), drawn by `Screen` in the same frame: the view's list and
 * preview share what it leaves (the layout the view gets says how wide they are).
 */
export interface ScreenAside {
  node: ReactNode;
  /** Its columns: 0 folds it away, the window's whole width hides the view. */
  width: number;
  /** The help line while the column has the keys, in place of the view's. */
  footer?: string | FooterItem[];
  /** Items ahead of the view's help line while the view has the keys. */
  lead?: FooterItem[];
  /** The status ahead of the view's. */
  status?: ReactNode;
  /** Whether the window has the focus, for the top bar and the help line (the view's own focus may say its list has none). */
  focused?: boolean;
}
export const ScreenAsideContext = createContext<ScreenAside | undefined>(undefined);

interface ScreenProps {
  layout: Layout;
  mode: Mode;
  status: ReactNode;
  list: ReactNode;
  preview: ReactNode;
  /** Key help: a plain message, or items of which switched-on options are highlighted. */
  footer: string | FooterItem[];
  /** The keys are in a prompt line below, which types `i` and `q`: the help line leaves them out. */
  typing?: boolean;
}

export interface FooterItem {
  /** Key and action, e.g. "f follow". */
  text: string;
  /** The option is currently on or open; shown highlighted. */
  on?: boolean;
  /**
   * 1 (dropped first) to 4 (kept longest) when the line is too narrow;
   * default 3. Items that are on are never dropped.
   */
  priority?: number;
}

const SEPARATOR = "  ";
const INFO_ITEM: FooterItem = { text: "i info" };
const MORE_ITEM: FooterItem = { text: "i more" };
const QUIT_ITEM: FooterItem = { text: "q quit" };

const itemWidth = (item: FooterItem) => stringWidth(item.text) + (item.on ? 2 : 0);
const lineWidth = (items: FooterItem[]) =>
  items.reduce((sum, item) => sum + itemWidth(item), 0) + SEPARATOR.length * Math.max(0, items.length - 1);
/**
 * The key help that fits `width` columns. `i` and `q` always stay at the end.
 * When not everything fits, the lowest-priority items (rightmost first) are
 * dropped and `i` points to the full key list in the info dialog. Switched-on
 * options stay, since they also show state; if the line is still too long,
 * the terminal cuts it off. Without `fixed` (keys typed into a prompt line),
 * `i` and `q` are left out.
 */
export function fitFooter(items: FooterItem[], width: number, fixed = true): FooterItem[] {
  const all = fixed ? [...items, INFO_ITEM, QUIT_ITEM] : items;
  if (lineWidth(all) <= width) return all;
  const tail = fixed ? [MORE_ITEM, QUIT_ITEM] : [];
  const dropOrder = items
    .map((item, index) => ({ index, item }))
    .filter(({ item }) => !item.on)
    .sort((a, b) => (a.item.priority ?? 3) - (b.item.priority ?? 3) || b.index - a.index);
  const dropped = new Set<number>();
  const kept = () => items.filter((_, i) => !dropped.has(i));
  for (const { index } of dropOrder) {
    if (lineWidth([...kept(), ...tail]) <= width) break;
    dropped.add(index);
  }
  return [...kept(), ...tail];
}

function Footer({ items }: { items: string | FooterItem[] }) {
  if (typeof items === "string") return <Text dimColor>{items}</Text>;
  return (
    <>
      {items.map((item, i) => (
        <Text key={item.text}>
          {i > 0 && <Text>{SEPARATOR}</Text>}
          {item.on ? (
            <Text inverse bold>
              {` ${item.text} `}
            </Text>
          ) : (
            <Text dimColor>{item.text}</Text>
          )}
        </Text>
      ))}
    </>
  );
}

/**
 * Common frame: tab/status bar, list | preview body, key help footer.
 * The top bar shows whether the viewer or Claude Code has the focus; the
 * footer then names the key that switches panes.
 */
const VERSION_LABEL = ` v${VERSION} `;

/** The status while the view reloads (F5), ahead of the view's own. */
function ReloadStatus() {
  const { status } = useReload();
  if (status === "loading")
    return (
      <Text>
        <Spinner active /> reloading… ·{" "}
      </Text>
    );
  return status === "done" ? <Text color="green">reloaded · </Text> : null;
}

/**
 * The label right of the top bar: the version, or the update on offer (` v0.7.0 → 0.8.0 `,
 * ` ↻ 0.8.0 ` once another viewer installed it) with a short form for narrow panes.
 */
export function versionLabels(state: ReturnType<typeof useUpdateInfo>["state"]): { full: string; short?: string } {
  if (state.kind === "update") return { full: ` v${VERSION} → ${state.target} `, short: ` ↑ ${state.target} ` };
  if (state.kind === "restart") return { full: ` ↻ ${state.target} `, short: ` ↻ ${state.target} ` };
  return { full: VERSION_LABEL };
}

/** A side folded away keeps its size, far below the screen, so no click or wheel reaches it. */
const hiddenArea = (width: number, height: number) => ({ x: 0, y: 1_000_000, width, height });

/**
 * The notice takes the bottom row for a moment, over whatever `content` shows there (also a plain message).
 * Ink does not clip the content here (its own overflow replaces this clip), so the row is filled to `fill`
 * columns to cover the content's last row.
 */
function withNotice(content: ReactNode, notice: string | undefined, width: number, height: number, fill = width): ReactNode {
  if (!notice) return content;
  return (
    <Box flexDirection="column" height={height}>
      <Box flexDirection="column" height={height - 1}>
        {content}
      </Box>
      <Text wrap="truncate">{padColumns(centredBadge(notice, width), fill)}</Text>
    </Box>
  );
}

export function Screen({ layout, mode, status, list, preview, footer: viewFooter, typing = false }: ScreenProps) {
  const notice = useContext(ScreenNoticeContext);
  // The Remote Control Viewer's sessions column left of the view, with its own help line while it has the keys.
  const aside = useContext(ScreenAsideContext);
  const asideWidth = aside ? Math.min(layout.columns, aside.width) : 0;
  const asideFull = aside !== undefined && asideWidth >= layout.columns;
  // Where the view's list starts: after the column, its border and padding.
  const offset = asideWidth > 0 && !asideFull ? asideWidth + 2 : 0;
  // The view's notice (a string) shows also while the column has the keys: what Alt+c or Alt+o did from there.
  const footer = typeof viewFooter === "string" ? viewFooter : (aside?.footer ?? (aside?.lead ? [...aside.lead, ...viewFooter] : viewFooter));
  const viewFocused = useFocused();
  const focused = aside?.focused ?? viewFocused;
  const background = barBackground(useContext(SessionColorContext), focused);
  const update = useUpdateInfo();
  const labels = versionLabels(update.state);
  // DEV stays at the right end whatever else fits.
  const dev = useContext(DevContext);
  const devWidth = dev ? DEV_LABEL.length : 0;
  // The version goes right of the tabs and status, only if they leave room for it; an update always shows.
  const screenRef = useRef<DOMElement>(null);
  const barRef = useRef<DOMElement>(null);
  const [fits, setFits] = useState(false);
  useLayoutEffect(() => {
    if (!barRef.current) return;
    const now = measureElement(barRef.current).width + labels.full.length + devWidth <= layout.columns;
    if (now !== fits) setFits(now);
  });
  // The snow lands above the help line of the view shown (the others, not displayed, have no height).
  useLayoutEffect(() => {
    if (screenRef.current && measureElement(screenRef.current).height > 0) snowGround.row = layout.rows - (layout.compact ? 0 : 1);
  });
  // The compact view leaves out the version; an update on offer still shows.
  const label = layout.compact && !labels.short ? undefined : fits ? labels.full : labels.short;
  // A click on the update opens it in Settings; one on DEV offers the switch to the release.
  useMouse((e) => {
    if (e.kind !== "click" || e.y !== 0) return;
    if (dev && e.x >= layout.columns - devWidth) dev();
    else if (labels.short !== undefined && label && e.x >= layout.columns - devWidth - label.length) update.open();
  }, labels.short !== undefined || dev !== undefined);
  const help = focused
    ? typeof footer === "string"
      ? footer
      : fitFooter([{ text: paneSwitchKey("left"), priority: 3 }, ...footer], layout.columns, !typing)
    : `${paneSwitchKey("right")} focus cco`;
  return (
    <Box ref={screenRef} flexDirection="column" width={layout.columns} height={layout.rows}>
      <Box width={layout.columns} backgroundColor={background}>
        <Box flexGrow={1} flexShrink={1} overflow="hidden">
          <Box ref={barRef} flexShrink={0}>
            <Text wrap="truncate">
              <Tabs mode={mode} focused={focused} />
              <Text> </Text>
              {update.notice && <Text color="green">{`updated to v${update.notice} · restart Claude Code for the plugin · `}</Text>}
              <ReloadStatus />
              {/* The status dimmed, set off from the tabs. */}
              <Text dimColor>
                {!layout.compact && aside?.status}
                {!layout.compact && status}
              </Text>
            </Text>
          </Box>
        </Box>
        {label &&
          (labels.short ? (
            <Text color="yellowBright" bold>
              {label}
            </Text>
          ) : (
            <Text dimColor={!focused}>{label}</Text>
          ))}
        {dev && (
          <Box flexShrink={0}>
            <Text bold color="whiteBright" backgroundColor={DEV_BACKGROUND}>
              {DEV_LABEL}
            </Text>
          </Box>
        )}
      </Box>
      {layout.stacked ? (
        <>
          <Box flexDirection="column" width={layout.columns} height={layout.listHeight} flexShrink={0}>
            <AreaContext.Provider value={{ x: 0, y: 1, width: layout.columns, height: layout.listHeight!, columns: layout.listColumns }}>
              {list}
            </AreaContext.Provider>
          </Box>
          <Text wrap="truncate" dimColor>
            {"─".repeat(layout.columns)}
          </Text>
          <Box height={layout.bodyHeight} width={layout.columns} flexShrink={0}>
            <AreaContext.Provider value={{ x: 0, y: 2 + layout.listHeight!, width: layout.previewWidth, height: layout.bodyHeight }}>
              {/* Filled to the scroll bar's column. */}
              {withNotice(preview, notice, layout.previewWidth, layout.bodyHeight, layout.previewWidth + 1)}
            </AreaContext.Provider>
          </Box>
        </>
      ) : (
      <Box height={layout.bodyHeight}>
        {aside && (
          <Box display={asideWidth > 0 ? "flex" : "none"} flexDirection="column" width={Math.max(1, asideWidth)} height={layout.bodyHeight} flexShrink={0}>
            <AreaContext.Provider value={asideWidth > 0 ? { x: 0, y: 1, width: asideWidth, height: layout.bodyHeight } : hiddenArea(1, layout.bodyHeight)}>
              {asideFull ? withNotice(aside.node, notice, asideWidth, layout.bodyHeight) : aside.node}
            </AreaContext.Provider>
          </Box>
        )}
        <Box
          display={asideFull ? "none" : "flex"}
          borderStyle="single"
          borderTop={false}
          borderBottom={false}
          borderRight={false}
          borderLeft={offset > 0}
          borderDimColor
          paddingLeft={offset > 0 ? 1 : 0}
          height={layout.bodyHeight}
        >
        {/* Not shrunk by a preview of plain text, whose width Yoga counts in full (Plan's "No plan in this session yet…"). */}
        {/* The side folded away stays rendered, out of sight and out of the mouse's reach, so it keeps its state. */}
        <Box
          display={layout.fold === "hidden" ? "none" : "flex"}
          flexDirection="column"
          width={layout.listWidth}
          height={layout.bodyHeight}
          flexShrink={0}
        >
          <AreaContext.Provider value={layout.fold === "hidden" || asideFull ? hiddenArea(layout.listWidth, layout.bodyHeight) : { x: offset, y: 1, width: layout.listWidth, height: layout.bodyHeight }}>
            {layout.fold === "full" ? withNotice(list, notice, layout.listWidth, layout.bodyHeight) : list}
          </AreaContext.Provider>
        </Box>
        <Box
          display={layout.fold === "full" ? "none" : "flex"}
          borderStyle="single"
          borderTop={false}
          borderBottom={false}
          borderRight={false}
          borderLeft={layout.fold !== "hidden"}
          borderDimColor
          paddingLeft={layout.fold === "hidden" ? 0 : 1}
          height={layout.bodyHeight}
        >
          <AreaContext.Provider
            value={
              layout.fold === "full" || asideFull
                ? hiddenArea(layout.previewWidth, layout.bodyHeight)
                : { x: offset + (layout.fold === "hidden" ? 0 : layout.listWidth + 2), y: 1, width: layout.previewWidth, height: layout.bodyHeight }
            }
          >
            {/* Filled to the scroll bar's column. */}
            {layout.fold === "full" ? preview : withNotice(preview, notice, layout.previewWidth, layout.bodyHeight, layout.previewWidth + 1)}
          </AreaContext.Provider>
        </Box>
        </Box>
      </Box>
      )}
      {!layout.compact && (
        <Text wrap="truncate">
          <Footer items={help} />
        </Text>
      )}
    </Box>
  );
}

interface ListProps<T> {
  items: T[];
  selected: number;
  height: number;
  empty: string;
  itemKey: (item: T, index: number) => string;
  /** `pinnedCopy`: the row is the entry's copy in the Pinned group. */
  render: (item: T, selected: boolean, pinnedCopy?: boolean) => ReactNode;
  /**
   * What a row starts with, drawn outside the selection's style, so its colour shows on the selected row too
   * (Sessions: the account's bar); `render` then draws the rest.
   */
  lead?: (item: T) => ReactNode;
  /** Mouse: a click selects the entry under it, the wheel the previous or next one. */
  onPick?: (index: number) => void;
  /** A click on an entry, after `onPick` selected it (the wheel only picks). */
  onClick?: (index: number) => void;
  /** Show the items bottom-up (newest first for a chronological list). */
  reversed?: boolean;
  /** The time of an item: a separator starts each day, or with `period` each year (see `entryGroups`). */
  time?: (item: T) => string | number | undefined;
  period?: Period;
  /** The named group of an item (Settings): a separator with its name starts each group, whatever `dateSeparators` says. */
  group?: (item: T) => string;
  /** A filter's entries (natural indexes); the others are left out. `selected` and `onPick` stay natural indexes. */
  shown?: number[];
  /** The filter in effect, shown in the top row: its text and "12 of 340". */
  filter?: { query: string; count: string };
  /**
   * The Pinned group (`ListFilter.pinned`): the rows in screen order, which replaces `shown` and `reversed`,
   * and the selected row; `choose` hears which row a click or the wheel picks, before `onPick`.
   */
  pinned?: PinnedRows & { choose?: (row: number) => void };
  /** A value whose change centres the selection once, e.g. when a view restored the selection stored last time. */
  centre?: unknown;
}

/** Where a part of the Screen (list or preview) sits on the terminal, for mapping mouse positions to it. */
export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
  /** A list with several columns (stacked): `width` is all of them. */
  columns?: number;
}
export const AreaContext = createContext<Area>({ x: 0, y: 0, width: 0, height: 0 });

/** The width of one column of the list in `area` (the whole width with one column), with a column between the columns. */
export function columnWidthOf(area: Area): number {
  const columns = area.columns ?? 1;
  return columns > 1 ? Math.max(4, Math.floor((area.width - (columns - 1)) / columns)) : area.width || 40;
}

/** The position of a mouse event inside `area`, or undefined when it is outside. */
export function inArea(area: Area, x: number, y: number): { col: number; row: number } | undefined {
  const col = x - area.x;
  const row = y - area.y;
  return col >= 0 && col < area.width && row >= 0 && row < area.height ? { col, row } : undefined;
}

export interface ListWindow {
  /** The first item of the window, counting the ▲ row's place: what the next window starts from. */
  start: number;
  /** Items shown as entries: indices from..to (exclusive). */
  from: number;
  to: number;
  /** Items hidden above and below; a row with ▲/▼ takes the place of the first/last entry. */
  above: number;
  below: number;
}

/**
 * The rows a list keeps between the selection and its top or bottom edge:
 * it scrolls once the selection reaches its upper or lower third. Below six
 * rows only the ▲/▼ row, and with fewer than three not even that.
 */
export function scrollMargin(height: number): number {
  return height < 3 ? 0 : Math.max(1, Math.ceil(height / 3) - 1);
}

/**
 * Which of `count` items fit in `height` rows. The window stays at `previous`
 * (its last `start`) and moves only as far as needed to keep `margin` rows
 * around the selection; without `previous` the selection is centred. When
 * items are cut off, the first or last row becomes a "more" indicator.
 */
export function listWindow(count: number, selected: number, height: number, previous?: number, margin = scrollMargin(height)): ListWindow {
  if (count <= height) return { start: 0, from: 0, to: count, above: 0, below: 0 };
  const wanted =
    previous === undefined
      ? selected - Math.floor(height / 2)
      : Math.min(Math.max(previous, selected - (height - 1 - margin)), selected - margin);
  const start = Math.max(0, Math.min(wanted, count - height));
  // With fewer than three rows there is no room for indicators around the selection.
  const top = start > 0 && height >= 3;
  const bottom = start + height < count && height >= 3;
  const from = start + (top ? 1 : 0);
  const to = start + height - (bottom ? 1 : 0);
  return { start, from, to, above: from, below: count - to };
}

/** What a list keeps of its last window: where it started, the selected entry (key) and its row. */
export interface WindowState {
  start: number;
  key?: string;
  row: number;
  /** The entry picked with a click, while it stays selected. */
  clicked?: string;
  centre?: unknown;
}

/**
 * The window after `prev`, with the entry `key` selected in `row`. A new list
 * (or a new `centre`) centres it; an entry that only moved because entries
 * came or went around it keeps its place on screen; one picked with a click
 * stays under the pointer, also in the margin.
 */
export function nextWindow(prev: WindowState | undefined, count: number, row: number, height: number, key?: string, centre?: unknown): ListWindow {
  if (!prev || !Object.is(prev.centre, centre)) return listWindow(count, row, height);
  const same = key !== undefined && key === prev.key;
  const margin = key !== undefined && key === prev.clicked ? scrollMargin(Math.min(height, 3)) : undefined;
  return listWindow(count, row, height, same ? prev.start + row - prev.row : prev.start, margin);
}

/** "▲ 7 more Home": how many entries of a list are hidden and the key that jumps to the far end. */
export function MoreRow({ arrow, count, jumpKey, group }: { arrow: string; count: number; jumpKey: string; group?: string }) {
  return (
    <Text dimColor wrap="truncate">
      {` ${arrow} ${count} more${group ? ` · ${group}` : ""}  `}
      <Text color="yellow">{jumpKey}</Text>
    </Text>
  );
}

/**
 * A list of entries with one selected, scrolled once the selection reaches
 * its upper or lower third (`nextWindow`). With `reversed`, it shows `items`
 * bottom-up: `selected` and `onPick` stay indexes into `items`, so a view
 * keeps its data in its natural order and only the display is mirrored.
 */
export function List<T>(props: ListProps<T>) {
  const area = useContext(AreaContext);
  if (!props.filter) return <ListBody {...props} />;
  // The filter in effect takes the top row; the entries (and the mouse) start below it.
  const height = Math.max(1, props.height - 1);
  return (
    <>
      <FilterRow filter={props.filter} width={area.width || 40} />
      <AreaContext.Provider value={{ ...area, y: area.y + 1, height }}>
        <ListBody {...props} height={height} />
      </AreaContext.Provider>
    </>
  );
}

/** The top row of a filtered list: the filter text, how many entries match, and the key that drops it. */
function FilterRow({ filter, width }: { filter: { query: string; count: string }; width: number }) {
  return (
    <Text wrap="truncate">
      <Text color="black" backgroundColor="yellow">{" ⌕ "}</Text>
      <Text color="yellow" bold>{` ${truncate(filter.query, Math.max(4, width - filter.count.length - 16))}`}</Text>
      <Text dimColor>
        {` · ${filter.count} · `}
        <Text color="yellow">^F</Text> clear
      </Text>
    </Text>
  );
}

function ListBody<T>(all: ListProps<T>) {
  const [separators] = useSetting("dateSeparators");
  if (all.pinned) return <PinnedList {...all} pinned={all.pinned} separators={separators} />;
  const props = all.shown ? shownOnly(all, all.shown) : all;
  const groups = groupKeys(props, props.items, separators);
  if (!props.reversed) return <ListRows {...props} {...separatorRows(props, groups)} />;
  const last = props.items.length - 1;
  const flip = (i: number) => last - i;
  return (
    <ListRows
      {...props}
      {...separatorRows(props, groups && [...groups].reverse())}
      items={[...props.items].reverse()}
      selected={flip(props.selected)}
      itemKey={(item, i) => props.itemKey(item, flip(i))}
      onPick={props.onPick && ((i) => props.onPick!(flip(i)))}
      onClick={props.onClick && ((i) => props.onClick!(flip(i)))}
    />
  );
}

/**
 * The group of each of `items` (in natural order): its named group, else its
 * day or year while separators are on. Days are taken in the natural order,
 * so an item without a time joins the one before it.
 */
function groupKeys<T>(props: ListProps<T>, items: T[], separators: boolean): string[] | undefined {
  const period = props.period ?? "day";
  if (props.group) return items.map(props.group);
  return separators && props.time ? entryGroups(items.map((item) => periodOf(props.time!(item), period)), period) : undefined;
}

/** How a group key reads: a named group as it is, a day (or year) by its label, with the year in a separator. */
const groupLabel = <T,>(props: ListProps<T>, key: string, full: boolean) => (props.group ? key : periodLabel(key, full ? "always" : "other"));

/** The separators above the items (groups in display order) and the group the ▲ row names for each. */
function separatorRows<T>(props: ListProps<T>, groups: string[] | undefined): Pick<RowsProps, "heads" | "tops"> {
  return {
    heads: separatorsAt(groups).map((key) => (key === undefined ? undefined : [groupLabel(props, key, true)])),
    tops: groups?.map((key) => groupLabel(props, key, false)),
  };
}

/**
 * The list with a Pinned group: `pinned.order` from the top, the pinned
 * entries under "★ Pinned", then the whole list with its own separators, as
 * without the group, after a plain line where it starts without one. An
 * entry can show twice, so the rows are what is selected and picked.
 */
function PinnedList<T>({ pinned, separators, ...props }: ListProps<T> & { pinned: NonNullable<ListProps<T>["pinned"]>; separators: boolean }) {
  const { order, count, row, choose } = pinned;
  // The rest's groups are taken in natural order, like without the group.
  const rest = order.slice(count).sort((a, b) => a - b);
  const keys = groupKeys(props, rest.map((i) => props.items[i]), separators);
  const keyOf = new Map(rest.map((i, n) => [i, keys?.[n]]));
  const heads: (string[] | undefined)[] = [];
  const tops: (string | undefined)[] = [];
  let previous: string | undefined;
  order.forEach((i, at) => {
    if (at < count) {
      heads.push(at === 0 ? [PINNED_LABEL] : undefined);
      tops.push(PINNED_LABEL);
      return;
    }
    const key = keyOf.get(i);
    if (key !== undefined && (at === count || key !== previous)) heads.push([groupLabel(props, key, true)]);
    else heads.push(at === count ? [""] : undefined);
    previous = key;
    tops.push(key === undefined ? undefined : groupLabel(props, key, false));
  });
  const pick = (handler: ((index: number) => void) | undefined) =>
    handler &&
    ((at: number) => {
      choose?.(at);
      handler(order[at]);
    });
  return (
    <ListRows
      {...props}
      items={order.map((i) => props.items[i])}
      selected={row}
      // The pinned copies keyed apart from their rows below.
      itemKey={(item, at) => (at < count ? "★" : "") + props.itemKey(item, order[at])}
      onPick={pick(props.onPick)}
      onClick={props.onClick && ((at) => props.onClick!(order[at]))}
      heads={heads}
      tops={tops}
      copies={count}
    />
  );
}

/**
 * The list of the entries a filter shows (`shown`: natural indexes), with
 * `selected`, `onPick` and `itemKey` mapped like for `reversed`, which applies after it.
 */
function shownOnly<T>(props: ListProps<T>, shown: number[]): ListProps<T> {
  return {
    ...props,
    shown: undefined,
    items: shown.map((i) => props.items[i]),
    selected: shown.indexOf(props.selected),
    itemKey: (item, i) => props.itemKey(item, shown[i]),
    onPick: props.onPick && ((i) => props.onPick!(shown[i])),
    onClick: props.onClick && ((i) => props.onClick!(shown[i])),
  };
}

/** A row of a list: an item (by index) or a separator (its label) before a group's (day's) first item. */
type ListRow = { item: number } | { group: string; before: number };

/** The rows of `count` items with the separators of `heads` (labels, in display order) above them. */
export function listRows(count: number, heads: (string[] | undefined)[]): ListRow[] {
  const rows: ListRow[] = [];
  for (let i = 0; i < count; i++) {
    for (const group of heads[i] ?? []) rows.push({ group, before: i });
    rows.push({ item: i });
  }
  return rows;
}

/** What ListRows adds to a list's props: the separators above each item, and each item's group for the ▲ row. */
interface RowsProps {
  heads: (string[] | undefined)[];
  tops: (string | undefined)[] | undefined;
  /** The first rows that are pinned copies. */
  copies?: number;
}

/**
 * Navigation of a list shown `reversed`: ↑/↓ and Home/End follow what is on
 * screen, so a step down the display is a step back in the list's own order.
 */
export function orderedNav<N extends { select: (delta: number) => void; first: () => void; last: () => void }>(reversed: boolean, nav: N): N {
  return reversed ? { ...nav, select: (delta: number) => nav.select(-delta), first: nav.last, last: nav.first } : nav;
}

/** s: the other order of a time-ordered list. */
export const flipOrder = (order: ListOrder): ListOrder => (order === "newest-first" ? "oldest-first" : "newest-first");

/** The help line item of s: the current order, highlighted when it is not the list's default. */
export function orderFooter(order: ListOrder, byDefault: ListOrder): FooterItem {
  return { text: order === "newest-first" ? "s newest first" : "s oldest first", on: order !== byDefault, priority: 3 };
}

function ListRows<T>({ items, selected, height, empty, itemKey, render, lead, onPick, onClick, heads, tops, copies = 0, centre }: ListProps<T> & RowsProps) {
  const focused = useFocused();
  const area = useContext(AreaContext);
  const rows = listRows(items.length, heads);
  const selectedRow = Math.max(0, rows.findIndex((r) => "item" in r && r.item === selected));
  const key = items[selected] === undefined ? undefined : itemKey(items[selected], selected);
  // The window is kept from render to render, but only while the list is longer than its rows.
  const kept = useRef<WindowState | undefined>(undefined);
  // Columns (stacked) are filled one after the other, like one list of `columns * height` rows cut into pieces.
  const columns = area.columns ?? 1;
  const columnWidth = columnWidthOf(area);
  const capacity = columns * height;
  const { start, from, to } = nextWindow(kept.current, rows.length, selectedRow, capacity, key, centre);
  const clicked = key !== undefined && key === kept.current?.clicked ? key : undefined;
  kept.current = rows.length > capacity ? { start, key, row: selectedRow, clicked, centre } : undefined;
  const itemsIn = (part: ListRow[]) => part.filter((r) => "item" in r).length;
  const above = itemsIn(rows.slice(0, from));
  const below = itemsIn(rows.slice(to));
  // With the group's separator scrolled away, the ▲ row names the group (day) of the first entry shown.
  const topRow = rows[from];
  const topGroup = from > 0 && tops && topRow && "item" in topRow ? tops[topRow.item] : undefined;
  useMouse((e) => {
    const at = inArea(area, e.x, e.y);
    if (!at || !onPick || items.length === 0 || (e.kind !== "click" && e.kind !== "wheel")) return;
    if (e.kind === "wheel") return onPick(Math.max(0, Math.min(items.length - 1, selected + e.delta)));
    // The place in the list's own order: a column's rows follow the one before it; the column between them picks nothing.
    const column = Math.floor(at.col / (columnWidth + 1));
    if (column >= columns || at.col - column * (columnWidth + 1) >= columnWidth) return;
    const place = column * height + at.row;
    // The ▲/▼ rows jump to the far end, like Home and End.
    if (from > 0 && place === 0) return onPick(0);
    const index = from + place - (from > 0 ? 1 : 0);
    if (index >= to) return to < rows.length && place === capacity - 1 ? onPick(items.length - 1) : undefined;
    // A separator picks the first entry of its group.
    const row = rows[index];
    const picked = "item" in row ? row.item : row.before;
    // The picked entry stays under the pointer, also in the margin.
    if (e.kind === "click" && kept.current) kept.current.clicked = itemKey(items[picked], picked);
    onPick(picked);
    if ("item" in row && e.kind === "click") onClick?.(row.item);
  });
  if (items.length === 0) return <Text dimColor>{empty}</Text>;
  const width = columnWidth;
  const cells = [
    ...(from > 0 ? [<MoreRow key="more-up" arrow="▲" count={above} jumpKey="Home" group={topGroup} />] : []),
    ...rows.slice(from, to).map((row) => {
        if ("group" in row)
          return (
            // Keyed by the item below it: a day could come twice in an unordered list.
            <Text key={`group-${row.group}-${itemKey(items[row.before], row.before)}`} dimColor wrap="truncate">
              {ruleText(row.group, width)}
            </Text>
          );
        const index = row.item;
        const item = items[index];
        const isSelected = index === selected;
        if (!isSelected)
          return (
            <Text key={itemKey(item, index)} wrap="truncate">
              {lead?.(item)}
              {render(item, false, index < copies)}
            </Text>
          );
        // The selection spans the list's width, also past a short entry: a row of spaces in the
        // same style fills the rest. Without focus the selection stays visible but quiet.
        const style = { inverse: focused, bold: focused, backgroundColor: focused ? undefined : INACTIVE_SELECTION };
        return (
          <Box key={itemKey(item, index)} width={width} height={1}>
            {lead && (
              <Box flexShrink={0}>
                <Text>{lead(item)}</Text>
              </Box>
            )}
            <Box overflow="hidden">
              <Text wrap="truncate" {...style}>
                {render(item, true, index < copies)}
              </Text>
            </Box>
            <Box flexGrow={1} flexBasis={0} overflow="hidden">
              <Text wrap="wrap" {...style}>
                {" ".repeat(width)}
              </Text>
            </Box>
          </Box>
        );
    }),
    ...(to < rows.length ? [<MoreRow key="more-down" arrow="▼" count={below} jumpKey="End" />] : []),
  ];
  if (columns === 1) return <>{cells}</>;
  return (
    <Box height={height} width={area.width}>
      {Array.from({ length: columns }, (_, c) => (
        <Box key={c} flexShrink={0}>
          {c > 0 && (
            <Box flexDirection="column" width={1}>
              {Array.from({ length: height }, (_, r) => (
                <Text key={r} dimColor>
                  │
                </Text>
              ))}
            </Box>
          )}
          <Box flexDirection="column" width={columnWidth} height={height} overflow="hidden">
            {cells.slice(c * height, (c + 1) * height)}
          </Box>
        </Box>
      ))}
    </Box>
  );
}

/** Modal box centred over the view (info dialog, confirmations). `width` and `height` include the border. */
export function Dialog({
  layout,
  width,
  height,
  borderColor = "cyan",
  children,
}: {
  layout: Layout;
  width: number;
  height: number;
  borderColor?: string;
  children: ReactNode;
}) {
  const top = Math.max(0, Math.floor((layout.rows - height) / 2));
  const left = Math.max(0, Math.floor((layout.columns - width) / 2));
  return (
    <Box
      position="absolute"
      top={top}
      left={left}
      width={width}
      height={height}
      flexDirection="column"
      borderStyle="round"
      borderColor={borderColor}
      backgroundColor="#1b1f27"
      paddingX={1}
      overflow="hidden"
    >
      {children}
    </Box>
  );
}
