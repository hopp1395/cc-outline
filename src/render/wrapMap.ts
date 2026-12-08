import stringWidth from "string-width";
import wrapAnsi from "wrap-ansi";
import { joinsIn, plainOf } from "./tableMap.js";

/**
 * Which preview lines are rows a longer line was wrapped into, so that a
 * selection copies the original line and not the rows (setting `wrap` or
 * not). Like the tables (`tableMap.ts`), the lines reach the preview as plain
 * strings, often behind a prefix (a bar, a frame, a gutter, an indentation),
 * so every wrap notes each row after the first under its text, together with
 * the row before it, and the preview finds them again by that text. Only
 * exact pairs count, so two lines that only look alike stay apart.
 */

/** How a row continues the one above: its text starts at column `at`, and `join` goes between the two. */
export interface Continuation {
  at: number;
  join: string;
}

/** Rows kept at most; the oldest are dropped first (their lines then copy as they are shown). */
const LIMIT = 20_000;
/** Columns a prefix the views put before the wrapped rows may take. */
const MAX_PREFIX = 60;
/** Per row's text (without colours, leading and trailing spaces): the texts of the rows it continues, with what joins them. */
const rows = new Map<string, Map<string, string>>();
/** The same pairs in the order noted, `prev` NUL `row`, for dropping the oldest. */
const order = new Set<string>();

function remember(prev: string, row: string, join: string) {
  const key = `${prev}\u0000${row}`;
  order.delete(key);
  order.add(key);
  const known = rows.get(row) ?? new Map<string, string>();
  known.set(prev, join);
  rows.set(row, known);
  if (order.size <= LIMIT) return;
  const oldest = order.values().next().value!;
  order.delete(oldest);
  const [p, r] = oldest.split("\u0000");
  const set = rows.get(r);
  set?.delete(p);
  if (set?.size === 0) rows.delete(r);
}

/**
 * Notes that `wrapped` are the rows `full` (one line, without line breaks)
 * was wrapped into. Each row's text (its indentation left out) joins the row
 * above with the whitespace that stood there in `full` ("" where a word was
 * broken).
 */
export function noteWrap(full: string, wrapped: readonly string[]): void {
  if (wrapped.length < 2) return;
  const parts = wrapped.map((r) => plainOf(r).trim());
  const joins = joinsIn(plainOf(full), parts, true);
  for (let k = 1; k < parts.length; k++) if (parts[k - 1] && parts[k]) remember(parts[k - 1], parts[k], joins[k]);
}

/** `wrapAnsi(text, width, options).split("\n")`, with the rows of each of its lines noted. */
export function wrapRows(text: string, width: number, options?: Parameters<typeof wrapAnsi>[2]): string[] {
  return text.replaceAll("\r\n", "\n").split("\n").flatMap((line) => {
    const out = wrapAnsi(line, width, options).split("\n");
    noteWrap(line, out);
    return out;
  });
}

/**
 * Whether line `index` of `lines` is a row the line above was wrapped into:
 * the column its text starts at and what joins it to the line above.
 */
export function continuesLine(lines: readonly string[], index: number): Continuation | undefined {
  if (index < 1 || rows.size === 0) return undefined;
  const plain = plainOf(lines[index]).trimEnd();
  const above = plainOf(lines[index - 1]).trimEnd();
  for (let p = 0; p < Math.min(plain.length, MAX_PREFIX); p++) {
    const known = rows.get(plain.slice(p));
    if (!known) continue;
    for (const [prev, join] of known) if (above.endsWith(prev)) return { at: stringWidth(plain.slice(0, p)), join };
  }
  return undefined;
}
