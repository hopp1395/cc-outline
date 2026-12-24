import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Snow } from "./settings.js";
import { claudeDir, isDefaultClaudeDir, readJson } from "./transcript/locate.js";

/** One flake: its cell (from 0) and what is drawn there. */
export interface Flake {
  x: number;
  y: number;
  glyph: string;
  /** `r;g;b`, for a truecolor sequence. */
  color: string;
  /** Part of the snow that lies: it may touch a line between two columns, which a falling flake keeps clear of. */
  lies?: boolean;
}

interface Layer {
  /** Flakes per 1000 cells. */
  density: number;
  /** Rows a second. */
  speed: number;
  /** Columns a flake swings to each side. */
  sway: number;
  color: string;
  /** None: a speck, a dot smaller than a cell. */
  glyph?: string;
}

/** Far to near: the nearer, the bigger, brighter and faster, and the fewer. Values, start, paths and end as Claude Code's `/snow` has them (measured in 2.1.357). */
const LAYERS: readonly Layer[] = [
  { density: 12, speed: 0.85, sway: 0.8, color: "92;96;104" },
  { density: 8, speed: 1.2, sway: 1.3, color: "163;169;179" },
  { density: 2.5, speed: 1.6, sway: 1.5, color: "139;145;155", glyph: "*" },
  { density: 2, speed: 2, sway: 2, color: "242;245;250", glyph: "✻" },
];

/** The bits of a braille character's dots, by row and column: a speck moves by a quarter of a row and half a column. */
const DOTS = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80],
];

/** How long a swing to one side and back takes, in seconds: each flake its own time between these. */
const SWING = [5, 10] as const;
/** How much a flake's speed differs from its layer's, at most. */
const SPEED_SPREAD = 0.18;

/** A number in [0, 1) that only depends on its arguments, so a flake needs no state between two frames. */
function scatter(...parts: number[]): number {
  let h = 0x811c9dc5;
  for (const part of parts) {
    h = Math.imul(h ^ (part + 0x9e37), 0x01000193);
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h ^= h >>> 12;
  }
  return (h >>> 0) / 2 ** 32;
}

export interface SnowTimes {
  /** When the last flake comes in at the top, in seconds: those on their way still fall to the bottom. None: it snows on. */
  until?: number;
  /** The snow is taken away: how far that is, 0 to 1. Flakes go one by one, on the left a little earlier. */
  leaving?: number;
  /** Which shower it is: each number has its flakes and drifts in other places. */
  seed?: number;
}

/**
 * The flakes of a screen `seconds` after the snow began. The sky is empty at first: each flake comes in at the top at
 * a time of its own within the first fall, and once it fell out, comes in again in another column.
 */
export function snowflakes(columns: number, rows: number, seconds: number, { until = Infinity, leaving = 0, seed = 0 }: SnowTimes = {}): Flake[] {
  const flakes: Flake[] = [];
  LAYERS.forEach(({ density, speed, sway, color, glyph }, layer) => {
    const count = Math.round((columns * rows * density) / 1000);
    for (let i = 0; i < count; i++) {
      const wait = scatter(seed, layer, i, 0) * rows;
      const own = speed * (1 + (scatter(seed, layer, i, 1) * 2 - 1) * SPEED_SPREAD);
      const fallen = seconds * own - wait;
      if (fallen < 0) continue;
      const pass = Math.floor(fallen / rows);
      if ((pass * rows + wait) / own > until) continue;
      const y = fallen - pass * rows;
      const swing = seconds / (SWING[0] + scatter(seed, layer, i, 2) * (SWING[1] - SWING[0])) + scatter(seed, layer, i, 3);
      const x = scatter(seed, layer, i, 4, pass) * columns + Math.sin(swing * 2 * Math.PI) * sway;
      if (x < 0 || x >= columns) continue;
      if (leaving > 0 && (x / columns + scatter(seed, layer, i, 5)) / 2 <= leaving) continue;
      const dot = DOTS[Math.floor((y % 1) * 4)][Math.floor((x % 1) * 2)];
      flakes.push({ x: Math.floor(x), y: Math.floor(y), glyph: glyph ?? String.fromCharCode(0x2800 + dot), color });
    }
  });
  return flakes;
}

/** The colour of the snow that lies: a muted white, since it is an area. */
const PILE_COLOR = "186;193;204";
/** A cell filled from below by eighths. */
const EIGHTHS = " ▁▂▃▄▅▆▇█";
/** How high the snow lies at most, in rows, and on a low screen as a share of its rows. */
const PILE_ROWS = 3;
const PILE_SHARE = 0.1;

/** How high the full pile is at column `x`, 0.3 to 1 of its highest: drifts of uneven width and height. */
function drift(x: number, seed: number): number {
  const from = (wave: number) => scatter(seed, wave, 8) * 2 * Math.PI;
  const wave = 0.6 * Math.sin(x / 3.6 + from(0)) + 0.4 * Math.sin(x / 8.3 + from(1)) + 0.25 * Math.sin(x / 1.9 + from(2));
  return 0.65 + 0.28 * wave;
}

const share = (value: number) => Math.max(0, Math.min(1, value));

/**
 * The snow that lies above row `ground` (the first one it leaves free) `seconds` after the snow began, on a screen of
 * `rows` rows. It grows as fast as flakes arrive at the bottom, so it is full when the last one lands, and then melts
 * for `melts` seconds, the hollows first. While it is taken away (`leaving`) it sinks.
 */
export function snowPile(columns: number, rows: number, ground: number, seconds: number, { until = Infinity, leaving = 0, seed = 0, melts = 120 }: SnowTimes & { melts?: number } = {}): Flake[] {
  // Flakes come in evenly from the start to `until`, and land one fall later.
  const weight = LAYERS.reduce((sum, l) => sum + l.density * l.speed, 0);
  const landed = LAYERS.reduce((sum, l) => sum + (l.density * l.speed * share((seconds - rows / l.speed) / until)) / weight, 0);
  const lastLands = until + rows / (LAYERS[0].speed * (1 - SPEED_SPREAD));
  const melted = share((seconds - lastLands) / melts);
  const highest = Math.min(PILE_ROWS, rows * PILE_SHARE);
  // A column gains or loses its next eighth a little before or after its neighbours; full, the drifts are smooth.
  const uneven = Math.min(1, 4 * (1 - landed) + 8 * melted);
  const cells: Flake[] = [];
  for (let x = 0; x < columns; x++) {
    const height = Math.max(0, drift(x, seed) * landed - melted) * (1 - leaving) * highest;
    const eighths = height === 0 ? 0 : Math.floor(height * 8 + 0.5 + (scatter(x, 7) - 0.5) * uneven);
    for (let row = 0; row * 8 < eighths; row++) {
      const y = ground - 1 - row;
      if (y >= 0) cells.push({ x, y, glyph: EIGHTHS[Math.min(8, eighths - row * 8)], color: PILE_COLOR, lies: true });
    }
  }
  return cells;
}

/** Whether `now` is in the months in which the setting `winter` lets it snow. */
export const isWinter = (now: Date) => now.getMonth() === 11 || now.getMonth() === 0;

/** The file Claude Code keeps its global state in: in the config folder, the default folder's next to it; both can exist, the one written last counts. */
function globalStateFile(): { file: string; stamp: string } | undefined {
  const files = [join(claudeDir(), ".claude.json"), ...(isDefaultClaudeDir(claudeDir()) ? [join(homedir(), ".claude.json")] : [])];
  const found = files.flatMap((file) => {
    const stat = statSync(file, { throwIfNoEntry: false });
    return stat ? [{ file, mtime: stat.mtimeMs, stamp: `${file} ${stat.mtimeMs} ${stat.size}` }] : [];
  });
  return found.sort((a, b) => b.mtime - a.mtime)[0];
}

let lastState: { stamp: string; off: boolean } | undefined;

/** Whether Claude Code's snow was turned off with `/snow` (`isSpindleOff`, an internal key: without it, it counts as on). The file is large, so it is only read after a change. */
export function claudeSnowOff(): boolean {
  try {
    const state = globalStateFile();
    if (!state) return false;
    if (lastState?.stamp !== state.stamp) {
      const stored = readJson<{ isSpindleOff?: unknown }>(state.file);
      // Caught half-written: what it said before still holds, and the next look reads it again.
      if (!stored) return lastState?.off ?? false;
      lastState = { stamp: state.stamp, off: stored.isSpindleOff === true };
    }
    return lastState.off;
  } catch {
    return false;
  }
}

/** Whether Claude Code's settings ask for less motion. */
const reducedMotion = () => readJson<{ prefersReducedMotion?: unknown }>(join(claudeDir(), "settings.json"))?.prefersReducedMotion === true;

/** How it snows now: not at all, one shower, or one after another with pauses between them. */
export type Snowing = "off" | "once" | "again";

export function snowing(setting: Snow, now = new Date()): Snowing {
  if (setting === "on") return "again";
  return setting === "winter" && isWinter(now) && !claudeSnowOff() && !reducedMotion() ? "once" : "off";
}
