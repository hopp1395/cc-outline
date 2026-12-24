import { readSettings, subscribeSettings } from "../settings.js";
import { snowflakes, snowing, snowPile, type Snowing, type SnowTimes } from "../snow.js";
import { TIMING } from "../timing.js";
import type { FrameBuffer } from "./frameBuffer.js";
import { snowGround } from "./snowGround.js";

/**
 * Lets it snow on `buffer`'s screen as the setting `snow` says; returns the function that ends it. Outside React: a
 * step writes a few cells and renders nothing. The snow lands on `snowGround` and piles up there, and melts once the
 * shower is over. What decides (setting, season, `/snow` in Claude Code) is looked at
 * every `TIMING.snowCheck` and at once when this viewer changes a setting; the steps only run while it snows.
 */
export function startSnowfall(buffer: FrameBuffer): () => void {
  let kind: Snowing = "off";
  let began = 0;
  let steps: NodeJS.Timeout | undefined;

  const clear = () => {
    clearInterval(steps);
    steps = undefined;
    buffer.setSnow(undefined);
  };
  /** Draws the snow every `every` ms until `over` says that it is. */
  const run = (every: number, times: () => SnowTimes, over: (flakes: number) => boolean) => {
    clearInterval(steps);
    const step = () => {
      let flakes = Infinity;
      buffer.setSnow((columns, rows) => {
        const seconds = (Date.now() - began) / 1000;
        const now = times();
        const ground = Math.min(rows, snowGround.row ?? rows);
        // The flakes' paths follow from the screen's size, not from the ground: a prompt line that grows must not move them.
        const falling = snowflakes(columns, rows, seconds, now).filter((f) => f.y < ground);
        const shown = [...falling, ...snowPile(columns, rows, ground, seconds, { ...now, melts: TIMING.snowMelts / 1000 })];
        flakes = shown.length;
        return shown;
      });
      if (over(flakes)) clear();
    };
    steps = setInterval(step, every);
    step();
  };
  const check = () => {
    const next = snowing(readSettings().snow);
    if (next === kind) return;
    kind = next;
    if (kind === "off") {
      // Nothing left to take away: it had ended by itself.
      if (!steps) return;
      const from = Date.now();
      const until = (from - began) / 1000;
      const gone = () => (Date.now() - from) / TIMING.snowLeaves;
      run(TIMING.snowLeaves / 10, () => ({ until, leaving: gone() }), () => gone() >= 1);
      return;
    }
    began = Date.now();
    const until = kind === "while" ? TIMING.snowLasts / 1000 : undefined;
    run(TIMING.snowStep, () => ({ until }), (flakes) => until !== undefined && flakes === 0 && Date.now() - began > until * 1000);
  };

  check();
  const checks = setInterval(check, TIMING.snowCheck);
  const unsubscribe = subscribeSettings(check);
  return () => {
    clearInterval(checks);
    unsubscribe();
    clear();
  };
}
