import sliceAnsi from "slice-ansi";
import stringWidth from "string-width";
import { type Piece, type PlacedTable, type TableMap, tablesIn } from "../render/tableMap.js";
import { continuesLine } from "../render/wrapMap.js";
import { stripAnsi } from "./links.js";

/** A cell of the preview's lines: the line's index and a column of it before scrolling sideways. */
export interface Point {
  line: number;
  col: number;
}

/**
 * Text selected with the mouse in the preview, from where the drag started
 * (`anchor`) to where the mouse is (`focus`), both cells included. With
 * `from` set, every line is selected from that column on: a drag that starts
 * right of a gutter (line numbers) leaves the gutter out.
 */
export interface Selection {
  anchor: Point;
  focus: Point;
  from: number;
}

const before = (a: Point, b: Point) => a.line < b.line || (a.line === b.line && a.col < b.col);

/** The selection's first and last cell, in the order of the lines. */
export function orderedEnds(sel: Selection): [Point, Point] {
  return before(sel.focus, sel.anchor) ? [sel.focus, sel.anchor] : [sel.anchor, sel.focus];
}

/** Columns of line `index` that are selected, `[start, end)`, or undefined when none are. */
export function selectedColumns(sel: Selection, index: number): [number, number] | undefined {
  const [start, end] = orderedEnds(sel);
  if (index < start.line || index > end.line) return undefined;
  const from = Math.max(sel.from, index === start.line ? start.col : 0);
  const to = index === end.line ? end.col + 1 : Infinity;
  return to > from ? [from, to] : undefined;
}

const INVERSE_ON = "\u001b[7m";
const INVERSE_OFF = "\u001b[27m";

/**
 * `line` with columns `[from, to)` shown inverted, without their colours so
 * that nested resets cannot end the inversion early. An empty part (a blank
 * line inside the selection) shows as one inverted space.
 */
export function highlightColumns(line: string, from: number, to: number): string {
  const width = stringWidth(stripAnsi(line));
  const part = stripAnsi(sliceAnsi(line, from, Math.min(to, width)));
  if (!part && from < width) return line;
  const rest = to < width ? sliceAnsi(line, to) : "";
  return sliceAnsi(line, 0, from) + INVERSE_ON + (part || " ") + INVERSE_OFF + rest;
}

/**
 * `line` with each of `ranges` (`[from, to)` columns, as `resolveSelection`
 * gives them) shown inverted.
 */
export function highlightRanges(line: string, ranges: readonly (readonly [number, number])[]): string {
  // Right to left, so that each range's columns are still those of the line.
  return [...ranges].sort((a, b) => b[0] - a[0]).reduce((out, [from, to]) => highlightColumns(out, from, to), line);
}

/** The selected text of `lines`, without colours or trailing spaces, one line per preview line. */
export function selectedText(lines: string[], sel: Selection): string {
  const [start, end] = orderedEnds(sel);
  const parts: string[] = [];
  for (let i = start.line; i <= end.line && i < lines.length; i++) {
    const cols = selectedColumns(sel, i);
    const plain = stripAnsi(lines[i]);
    parts.push(cols ? sliceAnsi(plain, cols[0], Math.min(cols[1], stringWidth(plain))).trimEnd() : "");
  }
  return parts.join("\n");
}

/** A selection as the preview shows and copies it: per line the columns to invert, the text and what it is. */
export interface Resolved {
  cols: Map<number, [number, number][]>;
  text: string;
  /** For the "copied" badge: "1 cell", "3×2 cells", "4 lines". */
  what: string;
}

const linesWhat = (text: string) => {
  const count = text.split("\n").length;
  return count === 1 ? "1 line" : `${count} lines`;
};

/** Where line `index` lies in a table: in row `row` on its line `sub`, or on a border below row `row` (-1: the top border). */
type TableLine = { row: number; sub: number } | { row: number; border: true };

function tableLine(t: PlacedTable, index: number): TableLine {
  const rel = index - t.top;
  for (let r = 0; r < t.map.rows.length; r++) {
    const row = t.map.rows[r];
    if (rel < row.line) return { row: r - 1, border: true };
    if (rel < row.line + row.height) return { row: r, sub: rel - row.line };
  }
  return { row: t.map.rows.length - 1, border: true };
}

/** The table column whose cell (text and padding) holds column `col`, or undefined on a border or outside. */
function cellAt(t: PlacedTable, col: number): number | undefined {
  const rel = col - t.left;
  const c = t.map.starts.findIndex((s, i) => rel >= s - 1 && rel <= s + t.map.widths[i]);
  return c < 0 ? undefined : c;
}

/** The nearest table column for column `col`: borders count to the cell on their left. */
function nearestCell(t: PlacedTable, col: number): number {
  const rel = col - t.left;
  let c = 0;
  t.map.starts.forEach((s, i) => {
    if (rel >= s - 1) c = i;
  });
  return c;
}

const tableAt = (tables: PlacedTable[], index: number) => tables.find((t) => index >= t.top && index < t.top + t.map.lines.length);

/** A cell's text: its pieces joined. */
const cellText = (pieces: readonly (Piece | undefined)[]) =>
  pieces.reduce((text, p) => (p ? (text ? text + p.join : "") + p.text : text), "");

/** The table's header and `rows` (indexes into `map.rows`, past the header) as a Markdown table. */
function markdownTable(map: TableMap, rows: number[]): string {
  const cell = (r: number, c: number) => cellText(map.rows[r].cells[c].pieces).replace(/\|/g, "\\|");
  const line = (r: number) => `| ${map.widths.map((_, c) => cell(r, c)).join(" | ")} |`;
  const rule = map.align.map((a) => (a === "center" ? ":---:" : a === "right" ? "---:" : a === "left" ? ":---" : "---"));
  return [line(0), `| ${rule.join(" | ")} |`, ...rows.map(line)].join("\n");
}

/**
 * How the preview shows and copies `sel` over `lines`: a drag that starts in
 * a table's cell stays in it (a part of its text, the wrapped lines joined
 * again) or, once it reaches another cell, takes whole cells, copied as tab
 * separated lines; any other drag selects lines, and copies the table rows it
 * touches as a Markdown table with its header, and a line wrapped into rows
 * (`wrapMap.ts`, also a "header: value" field) as the one line it was.
 */
export function resolveSelection(lines: readonly string[], sel: Selection): Resolved {
  const tables = tablesIn(lines);
  const table = tableAt(tables, sel.anchor.line);
  const at = table && tableLine(table, sel.anchor.line);
  const cell = table && at && !("border" in at) ? cellAt(table, sel.anchor.col) : undefined;
  if (table && at && !("border" in at) && cell !== undefined) return resolveCells(table, at, cell, sel.anchor.col, sel.focus);
  return resolveLines(lines, sel, tables);
}

function resolveCells(t: PlacedTable, at: { row: number; sub: number }, cell: number, anchorCol: number, focus: Point): Resolved {
  const { map, left } = t;
  const rows = map.rows;
  const last = rows.length - 1;
  // Where the focus is, kept within the table: a border counts to the row the drag has not left yet.
  let row: number, sub: number, col: number;
  if (focus.line < t.top + rows[0].line) [row, sub, col] = [0, 0, -Infinity];
  else if (focus.line >= t.top + rows[last].line + rows[last].height) [row, sub, col] = [last, rows[last].height - 1, Infinity];
  else {
    const place = tableLine(t, focus.line);
    if (!("border" in place)) [row, sub, col] = [place.row, place.sub, focus.col];
    else if (place.row >= at.row) [row, sub, col] = [place.row, rows[place.row].height - 1, Infinity];
    else [row, sub, col] = [place.row + 1, 0, -Infinity];
  }
  const focusCell = nearestCell(t, focus.col);
  const cols = new Map<number, [number, number][]>();
  if (row === at.row && focusCell === cell) {
    // Within the cell, like text: from one end to the other, the cell's lines between them whole.
    const start = left + map.starts[cell];
    const end = start + map.widths[cell];
    const clamp = (c: number) => Math.max(start, Math.min(end - 1, c));
    const ends = [
      { sub: at.sub, col: clamp(anchorCol) },
      { sub, col: clamp(col) },
    ].sort((a, b) => a.sub - b.sub || a.col - b.col);
    const pieces = rows[row].cells[cell].pieces;
    let text = "";
    for (let s = ends[0].sub; s <= ends[1].sub; s++) {
      const from = s === ends[0].sub ? ends[0].col : start;
      const to = s === ends[1].sub ? ends[1].col + 1 : end;
      cols.set(t.top + rows[row].line + s, [[from, to]]);
      const piece = pieces[s];
      if (!piece) continue;
      const pieceStart = left + piece.at;
      const width = stringWidth(piece.text);
      const part = sliceAnsi(piece.text, Math.max(0, Math.min(width, from - pieceStart)), Math.max(0, Math.min(width, to - pieceStart)));
      if (part) text = text ? text + piece.join + part : part;
    }
    return { cols, text: text.trim(), what: "1 cell" };
  }
  // Whole cells, from the anchor's to the focus's.
  const [r0, r1] = [Math.min(at.row, row), Math.max(at.row, row)];
  const [c0, c1] = [Math.min(cell, focusCell), Math.max(cell, focusCell)];
  const out: string[] = [];
  for (let r = r0; r <= r1; r++) {
    const cells: string[] = [];
    const ranges: [number, number][] = [];
    for (let c = c0; c <= c1; c++) {
      cells.push(cellText(rows[r].cells[c].pieces).replace(/[\t\n]/g, " "));
      ranges.push([left + map.starts[c] - 1, left + map.starts[c] + map.widths[c] + 1]);
    }
    for (let s = 0; s < rows[r].height; s++) cols.set(t.top + rows[r].line + s, ranges);
    out.push(cells.join("\t"));
  }
  return { cols, text: out.join("\n"), what: `${r1 - r0 + 1}×${c1 - c0 + 1} cells` };
}

/** The rows of `t` (indexes into its rows, the header 0) of which the line selection takes a part. */
function touchedRows(t: PlacedTable, sel: Selection, first: number, last: number): number[] {
  return t.map.rows.flatMap((row, r) => {
    for (let s = 0; s < row.height; s++) {
      const i = t.top + row.line + s;
      if (i < first || i > last) continue;
      const range = selectedColumns(sel, i);
      if (range && range[0] < t.left + t.map.width && range[1] > t.left) return [r];
    }
    return [];
  });
}

function resolveLines(lines: readonly string[], sel: Selection, tables: PlacedTable[]): Resolved {
  const [start, end] = orderedEnds(sel);
  const cols = new Map<number, [number, number][]>();
  const parts: string[] = [];
  const done = new Set<PlacedTable>();
  // Whether the last part is a line of text, which the next row of its wrapped line joins.
  let text = false;
  for (let i = start.line; i <= end.line && i < lines.length; i++) {
    const t = tableAt(tables, i);
    if (t) {
      text = false;
      if (done.has(t)) continue;
      done.add(t);
      const touched = touchedRows(t, sel, start.line, end.line);
      if (!touched.length) continue;
      // Shown as copied: the header and the touched rows whole, and the borders between two of them.
      const shown = new Set([0, ...touched]);
      const whole: [number, number][] = [[t.left, t.left + t.map.width]];
      for (const r of shown) {
        const row = t.map.rows[r];
        for (let s = 0; s < row.height + (shown.has(r + 1) ? 1 : 0); s++) cols.set(t.top + row.line + s, whole);
      }
      parts.push(markdownTable(t.map, touched.filter((r) => r > 0)));
      continue;
    }
    const range = selectedColumns(sel, i);
    if (range) cols.set(i, [range]);
    const plain = stripAnsi(lines[i]);
    const width = stringWidth(plain);
    const row = text && range ? continuesLine(lines, i) : undefined;
    if (row && range) {
      const rest = sliceAnsi(plain, Math.max(range[0], row.at), Math.min(range[1], width)).trimEnd();
      const last = parts[parts.length - 1];
      parts[parts.length - 1] = last && rest ? last + row.join + rest : last + rest;
    } else parts.push(range ? sliceAnsi(plain, range[0], Math.min(range[1], width)).trimEnd() : "");
    text = range !== undefined;
  }
  const copied = parts.join("\n");
  return { cols, text: copied, what: linesWhat(copied) };
}
