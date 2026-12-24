import { readSettings, subscribeSettings } from "../settings.js";
import { snowflakes, snowing, snowPile, type Snowing, type SnowTimes } from "../snow.js";
import { TIMING } from "../timing.js";
import type { FrameBuffer } from "./frameBuffer.js";
import { snowGround } from "./snowGround.js";

/**
 * Lets it snow on `buffer`'s screen as the setting `snow` says; returns the function that ends it. Outside React: a
 * step writes a few cells and renders nothing. The snow lands on `snowGround` and piles up there, and melts once the
 * shower is over; with the setting `on` the next one follows after a pause. What decides (setting, season, `/snow` in Claude Code) is looked at
 * every `TIMING.snowCheck` and at once when this viewer changes a setting; the steps only run while it snows.
 */
export function startSnowfall(buffer: FrameBuffer): () => void {
  let kind: Snowing = "off";
  let began = 0;
  let seed = 0;
  let steps: NodeJS.Timeout | undefined;
  /** Until the next shower. */
  let pause: NodeJS.Timeout | undefined;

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
        const now = { ...times(), seed };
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
  /** One shower: the snow falls, lies and melts; with `again` the next one follows after a pause. */
  const shower = () => {
    began = Date.now();
    seed = Math.floor(Math.random() * 2 ** 31);
    const until = TIMING.snowLasts / 1000;
    run(TIMING.snowStep, () => ({ until }), (flakes) => {
      if (flakes > 0 || Date.now() - began <= TIMING.snowLasts) return false;
      // The pause began with the last flake; the snow melted meanwhile.
      if (kind === "again") pause = setTimeout(shower, Math.max(0, TIMING.snowPause + Math.random() * TIMING.snowPauseSpread - TIMING.snowMelts));
      return true;
    });
  };
  const check = () => {
    const next = snowing(readSettings().snow);
    if (next === kind) return;
    kind = next;
    clearTimeout(pause);
    if (kind === "off") {
      // Nothing left to take away: it had ended by itself.
      if (!steps) return;
      const from = Date.now();
      const until = (from - began) / 1000;
      const gone = () => (Date.now() - from) / TIMING.snowLeaves;
      run(TIMING.snowLeaves / 10, () => ({ until, leaving: gone() }), () => gone() >= 1);
      return;
    }
    shower();
  };

  check();
  const checks = setInterval(check, TIMING.snowCheck);
  const unsubscribe = subscribeSettings(check);
  return () => {
    clearInterval(checks);
    clearTimeout(pause);
    unsubscribe();
    clear();
  };
}
