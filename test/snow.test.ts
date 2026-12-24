import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { updateSettings } from "../src/settings.js";
import { claudeSnowOff, isWinter, snowflakes, snowing, snowPile, type Flake, type SnowTimes } from "../src/snow.js";
import { TIMING } from "../src/timing.js";
import { FrameBuffer, openCells } from "../src/tui/frameBuffer.js";
import { snowGround } from "../src/tui/snowGround.js";
import { startSnowfall } from "../src/tui/snowfall.js";

const ESC = "\u001b[";
const CLEAR = `${ESC}2J${ESC}3J${ESC}H`;

/** A terminal that keeps what is on its screen: absolute positions, erasing and text. */
function fakeTerminal(columns = 40, rows = 6) {
  const cells = Array.from({ length: rows }, () => Array<string>(columns).fill(" "));
  const writes: string[] = [];
  const write = (s: string) => {
    writes.push(s);
    let [x, y] = [0, 0];
    for (const [token, params, final] of s.matchAll(/\u001b\[([0-9;?]*)([A-Za-z])|[^\u001b]/gu)) {
      if (final === "H") [y, x] = params.split(";").map((n) => Number(n || 1) - 1);
      else if (final === "K") cells[y].fill(" ", params === "2" ? 0 : x);
      else if (final === "J") cells.forEach((row) => row.fill(" "));
      else if (!final) cells[y][x++] = token;
    }
  };
  const stream = Object.assign(new EventEmitter(), { columns, rows, write });
  return { writes, buffer: new FrameBuffer(stream), screen: () => cells.map((row) => row.join("").trimEnd()) };
}

const flake = (x: number, y: number, glyph = "*"): Flake => ({ x, y, glyph, color: "1;2;3" });
const open = (line: string, columns: number) => openCells(line, columns).map((is) => (is ? "o" : ".")).join("");

describe("snowflakes", () => {
  const at = (s: number, times?: SnowTimes) => snowflakes(100, 40, s, times);
  const lowest = (flakes: Flake[]) => Math.max(...flakes.map((f) => f.y));
  const highest = (flakes: Flake[]) => Math.min(...flakes.map((f) => f.y));

  it("stay on the screen, fall and differ in size", () => {
    for (const s of [0, 3.3, 59, 1000]) for (const { x, y } of at(s)) expect(x >= 0 && x < 100 && y >= 0 && y < 40).toBe(true);
    expect(at(70)).toEqual(at(70));
    expect(at(71)).not.toEqual(at(70));
    const glyphs = at(70).map((f) => f.glyph);
    const count = (g: string) => glyphs.filter((x) => x === g).length;
    expect(count("*")).toBeGreaterThan(0);
    expect(count("✻")).toBeGreaterThan(0);
    // Single braille dots, most of them.
    expect(glyphs.filter((g) => g > "\u2800" && g < "\u2900").length).toBeGreaterThan(count("*") + count("✻"));
  });

  it("begin with an empty sky and come in at the top", () => {
    expect(at(0)).toEqual([]);
    expect(at(2).length).toBeGreaterThan(0);
    expect(lowest(at(2))).toBeLessThan(6);
    expect(lowest(at(8))).toBeLessThan(20);
    expect(at(8).length).toBeLessThan(at(25).length);
    expect(at(25).length).toBeLessThan(at(70).length);
  });

  it("fall out at the end, with none coming in", () => {
    const until = 60;
    expect(at(59, { until })).toEqual(at(59));
    expect(highest(at(70, { until }))).toBeGreaterThan(4);
    expect(at(85, { until }).length).toBeLessThan(at(70, { until }).length);
    expect(at(120, { until })).toEqual([]);
  });

  it("go one by one when it is turned off", () => {
    const all = at(70);
    const half = at(70, { leaving: 0.5 });
    expect(half.length).toBeGreaterThan(0);
    expect(half.length).toBeLessThan(all.length);
    // On the left earlier.
    expect(half.filter((f) => f.x < 50).length).toBeLessThan(half.filter((f) => f.x >= 50).length);
    expect(at(70, { leaving: 1 })).toEqual([]);
  });
});

describe("snowPile", () => {
  const [columns, rows, ground] = [120, 40, 37];
  const at = (s: number, options = {}) => snowPile(columns, rows, ground, s, { until: 60, melts: 120, ...options });
  /** The height at each column, in eighths of a row. */
  const heights = (cells: Flake[]) => Array.from({ length: columns }, (_, x) => cells.filter((c) => c.x === x).reduce((sum, c) => sum + " ▁▂▃▄▅▆▇█".indexOf(c.glyph), 0));
  const amount = (cells: Flake[]) => heights(cells).reduce((a, b) => a + b, 0);

  it("grows once flakes land, to drifts of up to three rows above the ground", () => {
    expect(at(15)).toEqual([]);
    expect(amount(at(40))).toBeGreaterThan(0);
    expect(amount(at(60))).toBeGreaterThan(amount(at(40)));
    const full = at(110);
    expect(amount(full)).toBeGreaterThan(amount(at(60)));
    expect(Math.max(...full.map((c) => c.y))).toBe(ground - 1);
    expect(Math.min(...full.map((c) => c.y))).toBeGreaterThanOrEqual(ground - 3);
    expect(Math.min(...heights(full))).toBeGreaterThan(0);
    // Waves without steps.
    const h = heights(full);
    expect(Math.max(...h) - Math.min(...h)).toBeGreaterThan(8);
    expect(Math.max(...h.slice(1).map((v, x) => Math.abs(v - h[x])))).toBeLessThanOrEqual(6);
  });

  it("melts after the last flake, the hollows first, and is gone then", () => {
    const last = 60 + rows / (0.85 * 0.82);
    expect(amount(at(last + 60))).toBeLessThan(amount(at(last)));
    expect(heights(at(last + 60))).toContain(0);
    expect(at(last + 121)).toEqual([]);
  });

  it("has other drifts in another shower, as the flakes have other places", () => {
    expect(heights(at(110, { seed: 1 }))).not.toEqual(heights(at(110, { seed: 2 })));
    expect(snowflakes(columns, rows, 50, { seed: 1 })).not.toEqual(snowflakes(columns, rows, 50, { seed: 2 }));
    expect(at(110, { seed: 1 })).toEqual(at(110, { seed: 1 }));
  });

  it("sinks when it is turned off", () => {
    expect(amount(at(110, { leaving: 0.5 }))).toBeLessThan(amount(at(110)));
    expect(at(110, { leaving: 1 })).toEqual([]);
  });
});

describe("openCells", () => {
  it("leaves out text, the cells next to it and single gaps", () => {
    expect(open("", 5)).toBe("ooooo");
    expect(open("ab c", 8)).toBe(".....ooo");
    expect(open("a    b", 8)).toBe("..oo...o");
    expect(open("日", 5)).toBe("...oo");
  });

  it("leaves out spaces that are drawn", () => {
    expect(open(`${ESC}44m   ${ESC}49m     `, 8)).toBe("....oooo");
    expect(open(`${ESC}7m   ${ESC}27m     `, 8)).toBe("....oooo");
    expect(open(`${ESC}48;2;0;0;0m   ${ESC}0m     `, 8)).toBe("....oooo");
    // A foreground colour's numbers are no background.
    expect(open(`${ESC}38;5;44m     `, 5)).toBe("ooooo");
    expect(open(`${ESC}38;2;7;44;100m     `, 5)).toBe("ooooo");
  });
});

describe("FrameBuffer.setSnow", () => {
  it("lets lying snow touch the line between columns, but no text", () => {
    const { buffer, screen } = fakeTerminal(12, 2);
    buffer.write(`${CLEAR}ab   │   c`);
    buffer.setSnow(() => Array.from({ length: 12 }, (_, x) => ({ ...flake(x, 0, "█"), lies: true })));
    expect(screen()[0]).toBe("ab ██│██ c █");
  });

  it("leaves a dialog free of lying snow, and fills its place once it closes", () => {
    const { buffer, screen } = fakeTerminal(12, 3);
    const rows = [0, 1, 2].flatMap((y) => Array.from({ length: 12 }, (_, x) => ({ ...flake(x, y, "█"), lies: true })));
    buffer.write(`${CLEAR}   ╭────╮\n   │    │\n   ╰────╯`);
    buffer.setSnow(() => rows);
    expect(screen()).toEqual(["██ ╭────╮ ██", "███│    │███", "██ ╰────╯ ██"]);
    buffer.write(`${CLEAR}\n\n`);
    expect(screen()).toEqual(Array(3).fill("█".repeat(12)));
  });

  it("draws flakes in empty cells only and takes them away again", () => {
    const { buffer, screen } = fakeTerminal();
    buffer.write(`${CLEAR}hello\n\nworld`);
    buffer.setSnow(() => [flake(2, 0), flake(10, 0), flake(3, 1), flake(4, 5)]);
    expect(screen()).toEqual(["hello     *", "   *", "world", "", "", "    *"]);
    buffer.setSnow(() => [flake(3, 2), flake(4, 1)]);
    expect(screen()).toEqual(["hello", "    *", "world", "", "", ""]);
    buffer.setSnow(undefined);
    expect(screen()).toEqual(["hello", "", "world", "", "", ""]);
  });

  it("writes nothing while the flakes stay, and only the lines that changed with a frame", () => {
    const { buffer, writes, screen } = fakeTerminal();
    buffer.write(`${CLEAR}one\ntwo`);
    buffer.setSnow(() => [flake(10, 0), flake(10, 1)]);
    const before = writes.length;
    buffer.setSnow(() => [flake(10, 0), flake(10, 1)]);
    expect(writes).toHaveLength(before);
    // The flake of the changed line comes with it, in the same write.
    buffer.write(`${CLEAR}one\n2`);
    expect(writes).toHaveLength(before + 1);
    expect(writes.at(-1)).not.toContain(`${ESC}1;`);
    expect(screen().slice(0, 2)).toEqual(["one       *", "2         *"]);
    // Text that comes where a flake is replaces it.
    buffer.write(`${CLEAR}one\n2 and more text`);
    expect(screen()[1]).toBe("2 and more text");
  });

  it("goes on after a mode was switched, but not once the screen is another", () => {
    const { buffer, writes, screen } = fakeTerminal();
    buffer.setSnow(() => [flake(10, 0)]);
    expect(writes).toEqual([]);
    buffer.write(`${CLEAR}one`);
    buffer.write(`${ESC}?1004h`);
    buffer.setSnow(() => [flake(12, 0)]);
    expect(screen()[0]).toBe("one         *");
    buffer.write(`${ESC}?1049l`);
    const left = writes.length;
    buffer.setSnow(() => [flake(20, 0)]);
    buffer.setSnow(undefined);
    expect(writes).toHaveLength(left);
  });
});

describe("the setting", () => {
  const before = process.env.CLAUDE_CONFIG_DIR;
  const dir = mkdtempSync(join(tmpdir(), "cco-snow-"));
  const december = new Date(2026, 11, 23);
  let writes = 0;
  /** What `/snow` leaves in Claude Code's state; the size differs each time, so a change within one tick of the clock is seen. */
  const claude = (off: boolean | undefined) => writeFileSync(join(dir, ".claude.json"), JSON.stringify({ isSpindleOff: off, pad: "x".repeat(++writes) }));

  beforeAll(() => {
    process.env.CLAUDE_CONFIG_DIR = dir;
    mkdirSync(join(dir, "cco"), { recursive: true });
  });
  beforeEach(() => {
    // Views other tests showed left theirs.
    snowGround.row = undefined;
    claude(undefined);
    writeFileSync(join(dir, "settings.json"), "{}");
  });
  afterAll(() => {
    process.env.CLAUDE_CONFIG_DIR = before;
  });

  it("winter is December and January", () => {
    expect([10, 11, 0, 1].map((month) => isWinter(new Date(2026, month, 15)))).toEqual([false, true, true, false]);
    expect(snowing("winter", december)).toBe("once");
    expect(snowing("winter", new Date(2026, 6, 1))).toBe("off");
  });

  it("winter follows /snow in Claude Code, on and off do not", () => {
    claude(true);
    expect(claudeSnowOff()).toBe(true);
    expect([snowing("winter", december), snowing("on", december), snowing("off", december)]).toEqual(["off", "again", "off"]);
    claude(false);
    expect([snowing("winter", december), snowing("off", december)]).toEqual(["once", "off"]);
  });

  it("winter shows none with reduced motion", () => {
    writeFileSync(join(dir, "settings.json"), JSON.stringify({ prefersReducedMotion: true }));
    expect(snowing("winter", december)).toBe("off");
    expect(snowing("on", december)).toBe("again");
  });

  it("on: showers with a pause of four to five minutes, in which nothing is written", () => {
    updateSettings({ snow: "on" });
    const shortened = { ...TIMING };
    // The viewer's own times, on a clock the test turns.
    Object.assign(TIMING, { snowStep: 1000, snowCheck: 60_000, snowLasts: 60_000, snowMelts: 120_000, snowPause: 240_000, snowPauseSpread: 60_000 });
    vi.useFakeTimers();
    const { buffer, screen, writes: written } = fakeTerminal(200, 40);
    buffer.write(`${CLEAR}one`);
    const end = startSnowfall(buffer);
    try {
      // Whether something falls (no block of the snow that lies), and whether anything is shown, second by second.
      const seconds = Array.from({ length: 1200 }, () => {
        const before = written.length;
        vi.advanceTimersByTime(1000);
        const text = screen().slice(1).join("");
        return { falls: /[^ ▁▂▃▄▅▆▇█]/.test(text), shows: text.trim() !== "", writes: written.length > before };
      });
      const lastFlake = seconds.findIndex((s, i) => i > 60 && !s.falls);
      const next = seconds.findIndex((s, i) => i > lastFlake && s.falls);
      expect(lastFlake).toBeLessThan(125);
      expect(next - lastFlake).toBeGreaterThan(230);
      expect(next - lastFlake).toBeLessThan(320);
      // The snow on the ground is still there at first, and gone long before the next shower.
      expect(seconds[lastFlake + 30].shows).toBe(true);
      const quiet = seconds.slice(lastFlake + 135, next - 5);
      expect(quiet.length).toBeGreaterThan(60);
      expect(quiet.some((s) => s.shows || s.writes)).toBe(false);
    } finally {
      end();
      vi.useRealTimers();
      Object.assign(TIMING, shortened);
    }
  });

  it("starts and ends the snow in a running viewer", async () => {
    updateSettings({ snow: "off" });
    const { buffer, screen, writes: written } = fakeTerminal(100, 30);
    buffer.write(`${CLEAR}one`);
    const end = startSnowfall(buffer);
    const blank = () => screen().slice(1).every((line) => line === "");
    try {
      expect(blank()).toBe(true);
      updateSettings({ snow: "on" });
      // The sky is empty at first; the snow then comes in by itself.
      expect(blank()).toBe(true);
      await expect.poll(blank, { timeout: 5000 }).toBe(false);
      expect(screen()[0].startsWith("one")).toBe(true);
      updateSettings({ snow: "off" });
      await expect.poll(blank).toBe(true);
      const count = written.length;
      updateSettings({ snow: "on" });
      await expect.poll(() => written.length, { timeout: 5000 }).toBeGreaterThan(count);
    } finally {
      end();
    }
    expect(blank()).toBe(true);
  });
});
