import stringWidth from "string-width";
import type { Flake } from "../snow.js";

const ESC = "\u001b[";
/** Synchronized output (DEC 2026): the terminal shows what lies between these at once. */
const BSU = `${ESC}?2026h`;
const ESU = `${ESC}?2026l`;

/**
 * What Ink writes before a frame: a clear of the whole screen (on Windows at
 * full height, `ansi-escapes` `clearTerminal`, old and new form) or
 * `eraseLines` of the previous frame.
 */
const FRAME_PREFIX = /^(?:\u001b\[2J(?:\u001b\[3J\u001b\[H|\u001b\[0f)|(?:\u001b\[2K(?:\u001b\[1A)?)+\u001b\[G)?/;
/** A control sequence other than a colour (SGR) at the start. */
const CURSOR_START = /^\u001b\[[0-9;?<>=]*[ -/]*[@-ln-~]/;
/** Only escape sequences, no text: mode switches, cursor, queries. */
const CONTROL_ONLY = /^(?:\u001b\[[0-9;?<>=]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_])*$/;
/** Only OSC sequences (the window title): they neither draw nor move the cursor. */
const OSC_ONLY = /^(?:\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\))+$/;

/** Only modes switched on or off (mouse, focus, cursor), not the alternate screen: what is on the screen stays. */
const MODES_ONLY = /^(?:\u001b\[\?(?!1049|1047|47[hl])[0-9;]*[hl])+$/;
/** One escape sequence or one run of text. */
const TOKENS = /\u001b\[([0-9;:?<>=]*)[ -/]*([@-~])|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]|[^\u001b]+/g;
const graphemes = new Intl.Segmenter();

/** Whether a space is drawn as something (a background, inverse, a line) after the colours `params`, given it `was` before. */
function drawsSpaces(params: string, was: Set<string>): Set<string> {
  const now = new Set(was);
  const codes = params.split(";");
  for (let i = 0; i < codes.length; i++) {
    const [code, sub] = codes[i].split(":");
    const n = Number(code || 0);
    if (n === 0) now.clear();
    else if (n === 4 && sub !== "0") now.add("underline");
    else if (n === 24 || n === 4) now.delete("underline");
    else if (n === 7) now.add("inverse");
    else if (n === 27) now.delete("inverse");
    else if (n === 9) now.add("strike");
    else if (n === 29) now.delete("strike");
    else if ((n >= 40 && n <= 48) || (n >= 100 && n <= 107)) now.add("background");
    else if (n === 49) now.delete("background");
    // The colour's own numbers (38;5;n, 48;2;r;g;b) are no codes.
    if ((n === 38 || n === 48 || n === 58) && sub === undefined) i += codes[i + 1] === "2" ? 4 : 2;
  }
  return now;
}

/** What a cell holds, for the snow: nothing, a line between two columns, or anything else. */
type Cell = "empty" | "line" | "taken";

/** Calls `visit` for each character of `line` with its column and width; `drawn`: a space would show there (a background, inverse, a line). */
function eachCharacter(line: string, visit: (character: string, x: number, width: number, drawn: boolean) => void): void {
  let x = 0;
  let drawn = new Set<string>();
  for (const [token, params, final] of line.matchAll(TOKENS)) {
    if (token[0] === "\u001b") {
      if (final === "m") drawn = drawsSpaces(params, drawn);
      continue;
    }
    for (const { segment } of graphemes.segment(token)) {
      const width = segment >= " " && segment <= "~" ? 1 : stringWidth(segment);
      visit(segment, x, width, drawn.size > 0);
      x += width;
    }
  }
}

/** The cells of `line`. A space with a background or inverse (bars, the selection, the scroll bar) is taken. */
function cellsOf(line: string, columns: number): Cell[] {
  const cells: Cell[] = Array(columns).fill("empty");
  eachCharacter(line, (character, x, width, drawn) => {
    if (character !== " " || drawn) cells.fill(character === "│" ? "line" : "taken", x, x + width);
  });
  return cells;
}

interface Frame {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** The dialogs on the screen, by their round corners: snow lies behind them, also where they are empty. */
export function framesOf(lines: string[]): Frame[] {
  const frames: Frame[] = [];
  /** The upper corners still without a lower one: the row of each, by its columns. */
  const tops = new Map<string, number>();
  lines.forEach((line, y) => {
    if (!/[╭╰]/.test(line)) return;
    let left: number | undefined;
    eachCharacter(line, (character, x) => {
      if (character === "╭" || character === "╰") left = x;
      if (left === undefined) return;
      const key = `${left} ${x}`;
      if (character === "╮") tops.set(key, y);
      const top = character === "╯" ? tops.get(key) : undefined;
      if (top === undefined) return;
      frames.push({ left, right: x, top, bottom: y });
      tops.delete(key);
    });
  });
  return frames;
}

/**
 * The columns of `line` where a flake may be: empty ones with empty neighbours, so none touches a word or falls
 * between two. Snow that `lies` may touch the line between two columns, so it reaches from one to the next.
 */
export function openCells(line: string, columns: number, lies = false): boolean[] {
  const cells = cellsOf(line, columns);
  const free = (cell: Cell | undefined) => cell === undefined || cell === "empty" || (lies && cell === "line");
  return cells.map((cell, i) => cell === "empty" && free(cells[i - 1]) && free(cells[i + 1]));
}

/** The flakes of a screen of this size. */
export type Snowfall = (columns: number, rows: number) => Flake[];

/** The part of a stream the frame buffer needs. */
export interface FrameStream {
  write(chunk: string): unknown;
  columns?: number;
  rows?: number;
  on(event: "resize", listener: () => void): unknown;
}

/**
 * Double buffering between Ink and the terminal. Ink redraws every frame in
 * full: on Windows it clears the whole screen first whenever the output fills
 * the terminal (which the viewer always does), elsewhere it erases the old
 * lines one by one. When the terminal gets that in pieces, e.g. under high
 * CPU load, it shows the empty screen in between: the pane flickers.
 *
 * This keeps the screen last written (`front`) and, for each new frame, writes
 * only the lines that changed, each at its absolute position, with no erase
 * before it, as one write wrapped in synchronized output. Everything that is
 * not a frame passes through unchanged and makes the next frame a full redraw.
 *
 * It also draws the snow (`setSnow`), since it knows which cells are empty: single cells between two frames, and with
 * a frame those of the lines it writes.
 */
export class FrameBuffer {
  /** The lines on the screen; undefined when it is not known (start, resize, other output). */
  private front: string[] | undefined;

  /** The lines the snow falls behind: `front`, but kept when only modes were switched; undefined while no frame of ours is on the screen. */
  private scene: string[] | undefined;
  private snow: Snowfall | undefined;
  /** What is drawn in the cells with a flake, by row and column. */
  private flakes = new Map<number, Map<number, string>>();
  /** `openCells` of the lines, by row, while they stay the same. */
  private open: (boolean[] | undefined)[] = [];
  /** The same for the snow that lies. */
  private openLying: (boolean[] | undefined)[] = [];
  /** The dialogs, while the lines stay the same. */
  private frames: Frame[] | undefined;

  constructor(private out: FrameStream) {
    out.on("resize", () => this.invalidate());
  }

  invalidate(): void {
    this.front = undefined;
    this.scene = undefined;
    this.forget();
  }

  /** Draws the flakes of `snow` in place of those shown now; undefined takes them away. */
  setSnow(snow: Snowfall | undefined): void {
    this.snow = snow;
    const out = this.snowChanges();
    if (out) this.out.write(BSU + out + ESU);
  }

  /** Row `y` (all without one) is written anew: its flakes are gone, and its empty cells may be others. */
  private forget(y?: number): void {
    this.frames = undefined;
    if (y === undefined) {
      this.flakes.clear();
      this.open = [];
      this.openLying = [];
    } else {
      this.flakes.delete(y);
      this.open[y] = undefined;
      this.openLying[y] = undefined;
    }
  }

  /** Writes the cells whose flake came, went or changed, and keeps what is shown now. */
  private snowChanges(): string {
    const { scene, out: { columns = 80, rows = 0 } } = this;
    if (!scene || (!this.snow && this.flakes.size === 0)) return "";
    const next = new Map<number, Map<number, string>>();
    for (const { x, y, glyph, color, lies = false } of this.snow?.(columns, rows) ?? []) {
      const open = ((lies ? this.openLying : this.open)[y] ??= openCells(scene[y] ?? "", columns, lies));
      // No flake in the last column: a glyph the terminal draws wider would wrap.
      if (!open[x] || (!lies && x >= columns - 1)) continue;
      if (lies && (this.frames ??= framesOf(scene)).some((f) => y >= f.top && y <= f.bottom && x >= f.left && x <= f.right)) continue;
      if (!next.has(y)) next.set(y, new Map());
      next.get(y)!.set(x, `${ESC}38;2;${color}m${glyph}${ESC}0m`);
    }
    let out = "";
    for (const [y, row] of this.flakes) for (const x of row.keys()) if (!next.get(y)?.has(x)) out += `${ESC}${y + 1};${x + 1}H `;
    for (const [y, row] of next) for (const [x, cell] of row) if (this.flakes.get(y)?.get(x) !== cell) out += `${ESC}${y + 1};${x + 1}H${cell}`;
    this.flakes = next;
    return out && `${ESC}0m${out}`;
  }

  write(text: string): void {
    // Ink's own synchronization around a frame: the frame gets ours.
    if (text === BSU || text === ESU) return;
    // The title spins while Claude works; redrawing the screen for it each time would flicker.
    if (OSC_ONLY.test(text)) {
      this.out.write(text);
      return;
    }
    const body = text.replace(FRAME_PREFIX, "");
    // Without a known prefix, a frame starts with text or a colour, not with cursor movement.
    const unknown = body === text && CURSOR_START.test(body);
    if (body === "" || unknown || CONTROL_ONLY.test(body)) {
      if (text !== "") this.out.write(text);
      if (MODES_ONLY.test(text)) this.front = undefined;
      else this.invalidate();
      return;
    }
    this.frame(body);
  }

  private frame(body: string): void {
    const rows = this.out.rows || Infinity;
    const columns = this.out.columns || 80;
    const lines = body.split("\n");
    // Ink ends a frame that is shorter than the terminal with a newline.
    if (lines.length > 1 && lines.at(-1) === "") lines.pop();
    const next = lines.slice(0, rows);
    const full = this.front === undefined;
    const front = this.front ?? [];
    // Windows Terminal moves what a clear (2J) erases into its scrollback, which the mouse wheel then
    // scrolls to, showing old frames: clear that too (3J), as Ink does.
    if (full) this.forget();
    let out = full ? `${ESC}2J${ESC}3J` : "";
    next.forEach((line, i) => {
      if (!full && front[i] === line) return;
      this.forget(i);
      // Erasing the rest of a full-width line would take its last character (pending wrap).
      const rest = stringWidth(line) < columns ? `${ESC}0m${ESC}K` : "";
      out += `${ESC}${i + 1};1H${line}${rest}`;
    });
    for (let i = next.length; i < front.length; i++) {
      this.forget(i);
      out += `${ESC}${i + 1};1H${ESC}2K`;
    }
    this.front = next;
    this.scene = next;
    if (out) out += this.snowChanges();
    if (out) this.out.write(BSU + out + ESU);
  }
}

/**
 * `stdout` with its writes going through a `FrameBuffer`; everything else
 * (size, resize events, isTTY) is the real stream's, so Ink and the hooks
 * that write to `useStdout()` need no change.
 */
export function frameBufferedStdout(stdout: NodeJS.WriteStream, buffer = new FrameBuffer(stdout)): NodeJS.WriteStream {
  const write = (chunk: string | Uint8Array, encoding?: unknown, callback?: unknown) => {
    buffer.write(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString());
    const done = typeof encoding === "function" ? encoding : callback;
    if (typeof done === "function") process.nextTick(done as () => void);
    return true;
  };
  return new Proxy(stdout, {
    get(target, key) {
      if (key === "write") return write;
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
