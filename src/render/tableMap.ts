import sliceAnsi from "slice-ansi";
import stringWidth from "string-width";

/**
 * What the Markdown renderer drew where, so that a selection in the preview
 * can copy a table's cells instead of its frame: the lines reach the preview
 * as plain strings, often with a prefix (a frame, a bar, an indentation), so
 * the renderer notes each table under its text, and the preview finds them
 * in its lines again by that text (wrapped lines: `wrapMap.ts`).
 * Only exact matches count, so a `│` in code or a quote is never taken for one.
 */

/**
 * A wrapped line's part of a longer text: `text` (without colours) starts at
 * column `at` of the line, counted from the table's left edge;
 * `join` goes before it when joined to the part above (" " where the text
 * broke at a space, "" where it broke after "-", "/" or inside a word).
 */
export interface Piece {
  text: string;
  at: number;
  join: string;
}

export interface TableCell {
  /** The cell's part on each line of its row; undefined on the lines below its text. */
  pieces: (Piece | undefined)[];
}

export interface TableRow {
  /** The row's first line, counted from the table's top border. */
  line: number;
  height: number;
  cells: TableCell[];
}

export type Align = "left" | "center" | "right" | null;

export interface TableMap {
  /** The drawn lines without colours, from the top border to the bottom one. */
  lines: string[];
  /** Columns the table is wide. */
  width: number;
  /** The column each cell's text area starts at, per table column. */
  starts: number[];
  widths: number[];
  align: Align[];
  /** The header first, then the data rows. */
  rows: TableRow[];
}

/** Rendered tables kept at most; the oldest are dropped first (the preview then selects their lines as text). */
const LIMIT = 2000;
const tables = new Map<string, TableMap>();

export function registerTable(table: TableMap) {
  const key = table.lines.join("\n");
  const known = tables.get(key);
  tables.delete(key);
  tables.set(key, known ?? table);
  if (tables.size > LIMIT) tables.delete(tables.keys().next().value!);
}

const SPACE = /\s/;

/**
 * The `join` of each of `parts` (the lines a text was wrapped into, without
 * colours) in `full`: " " where whitespace lies between two parts (with
 * `exact`, that whitespace itself). Tolerates spaces the wrapping added or
 * dropped inside a part.
 */
export function joinsIn(full: string, parts: string[], exact = false): string[] {
  let pos = 0;
  return parts.map((part, k) => {
    const start = pos;
    while (pos < full.length && SPACE.test(full[pos])) pos++;
    const gap = k > 0 && pos > start ? (exact ? full.slice(start, pos) : " ") : "";
    for (const ch of part.trim()) {
      if (SPACE.test(ch)) {
        while (pos < full.length && SPACE.test(full[pos])) pos++;
        continue;
      }
      let at = pos;
      while (at < full.length && SPACE.test(full[at])) at++;
      if (full.startsWith(ch, at)) pos = at + ch.length;
    }
    return gap;
  });
}

/** Columns `[from, to)` of a line without colours. */
export const sliceColumns = (plain: string, from: number, to?: number) => sliceAnsi(plain, from, to);

/** A table found in the preview's lines: its top border is line `top`, its left edge column `left`. */
export interface PlacedTable {
  map: TableMap;
  top: number;
  left: number;
}

const found = new WeakMap<readonly string[], PlacedTable[]>();
const ANSI = /\u001b\[[0-9;]*m|\u001b\]8;[^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
export const plainOf = (line: string) => line.replace(ANSI, "");

/** The rendered tables in `lines`, top to bottom. */
export function tablesIn(lines: readonly string[]): PlacedTable[] {
  const known = found.get(lines);
  if (known) return known;
  const out: PlacedTable[] = [];
  if (tables.size > 0) {
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].includes("┌")) continue;
      const plain = plainOf(lines[i]);
      for (let p = plain.indexOf("┌"); p >= 0; p = plain.indexOf("┌", p + 1)) {
        const end = plain.indexOf("┐", p);
        if (end < 0) break;
        const left = stringWidth(plain.slice(0, p));
        const width = stringWidth(plain.slice(p, end + 1));
        const drawn = [plain.slice(p, end + 1)];
        for (let j = i + 1; j < lines.length; j++) {
          const part = sliceColumns(plainOf(lines[j]), left, left + width);
          if (!/^[│├└]/.test(part)) break;
          drawn.push(part);
          if (part.startsWith("└")) break;
        }
        const map = tables.get(drawn.join("\n"));
        if (map) {
          out.push({ map, top: i, left });
          i += map.lines.length - 1;
          break;
        }
      }
    }
  }
  found.set(lines, out);
  return out;
}
