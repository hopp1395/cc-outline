import { render } from "ink";
import { createElement, useState } from "react";
import { setOwnSettings, setSessionViewer, takeOverKeeperSettings, type Placement } from "./settings.js";
import { App } from "./tui/App.js";
import { RcViewerApp } from "./tui/RcViewerApp.js";
import type { RcViewerSelect } from "./rcViewer/registry.js";
import { withoutCtrlC } from "./tui/ctrlC.js";
import { FrameBuffer, frameBufferedStdout } from "./tui/frameBuffer.js";
import type { Mode } from "./tui/layout.js";
import { startSnowfall } from "./tui/snowfall.js";
import type { ViewerAction } from "./viewer.js";

export interface WatchOptions {
  cwd: string;
  sessionId?: string;
  initialMode?: Mode;
  unfocused?: boolean;
  claudePid?: number;
  placement?: Placement;
  /** An entry to select in the start view (`releases` in Settings). */
  select?: string;
  /** Reopened after an update to this version. */
  updatedTo?: string;
  /** Started by /cco:update: check for an update at once and offer it. */
  action?: ViewerAction;
  /** A remote viewer: the Remote Control session of this id, in the chat only. */
  remoteId?: string;
}

/**
 * The app for the viewer's current target. Pairing (Enter on a running session in Sessions,
 * for a viewer started without a Claude Code process) remounts it for that process and
 * its project, in the chat; the viewer stays where it runs.
 */
export function Viewer(opts: WatchOptions) {
  const [target, setTarget] = useState(opts);
  return createElement(App, {
    ...target,
    key: `${target.cwd}#${target.claudePid ?? ""}`,
    onPair: (cwd: string, claudePid: number) =>
      setTarget({ cwd, claudePid, placement: target.placement, initialMode: "chat" }),
    // Detached, it follows the project's newest session and stays in the Sessions view it was detached from.
    onDetach: (cwd: string) => setTarget({ cwd, placement: target.placement, initialMode: "sessions" }),
  });
}

/**
 * Runs the viewer until it quits. Kept out of `cli.ts` and loaded only by
 * `cco watch`: Ink, React and the renderers take a second to load, and
 * `cco hook` runs on every prompt, before Claude Code writes it down.
 */
export async function runViewer(opts: WatchOptions): Promise<void> {
  // A viewer of one session shows its chat and its own settings, kept apart from the project's viewer's.
  if (opts.remoteId || opts.sessionId) setSessionViewer(true);
  await renderUntilExit(createElement(Viewer, opts));
}

/** Runs the Remote Control Viewer (`cco rc-viewer`) until it quits: the sessions of every project and account, with its own settings. */
export async function runRcViewer(opts: { unfocused?: boolean; select?: RcViewerSelect; requestsSince?: number } = {}): Promise<void> {
  takeOverKeeperSettings();
  setOwnSettings("rcViewer");
  await renderUntilExit(createElement(RcViewerApp, opts));
}

async function renderUntilExit(element: ReturnType<typeof createElement>): Promise<void> {
  // Only changed lines, in one write: no flicker under load. CCO_FRAME_BUFFER=0 turns it off (and the snow, which it draws).
  const buffer = process.stdout.isTTY && process.env.CCO_FRAME_BUFFER !== "0" ? new FrameBuffer(process.stdout) : undefined;
  const endSnow = buffer && startSnowfall(buffer);
  const app = render(element, {
    stdout: buffer ? frameBufferedStdout(process.stdout, buffer) : process.stdout,
    // Ctrl+C does not quit: copying out of habit closed the pane. The filter hands it to App instead.
    stdin: process.stdin.isTTY ? withoutCtrlC(process.stdin) : process.stdin,
    alternateScreen: true,
    exitOnCtrlC: false,
  });
  try {
    await app.waitUntilExit();
  } finally {
    endSnow?.();
  }
}
