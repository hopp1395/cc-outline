import { lastActive, type SessionSummary } from "../transcript/sessions.js";
import type { RunningSession } from "../transcript/trash.js";

/**
 * Where a session stands for the Remote Control Viewer: Claude waits for the user (a permission, a question), works, is idle
 * but waits for an event (`pending`: a background shell or monitor runs, or a /loop wakeup is set), is idle (waits for
 * the next prompt), or the session runs nowhere any more.
 */
export type RcViewerState = "waiting" | "busy" | "pending" | "idle" | "ended";

/** The order of the Remote Control Viewer's groups, top to bottom: what needs the user first. */
export const RC_VIEWER_STATES: readonly RcViewerState[] = ["waiting", "busy", "pending", "idle", "ended"];

/** The group separators of the Remote Control Viewer's list. */
export const RC_VIEWER_GROUPS: Record<RcViewerState, string> = { waiting: "Waiting", busy: "Working", pending: "Pending", idle: "Idle", ended: "Ended" };

/** What the row says after its age: "waiting 3m", "idle 12m". */
export const RC_VIEWER_STATE_TEXT: Record<RcViewerState, string> = { waiting: "waiting", busy: "working", pending: "pending", idle: "idle", ended: "ended" };

/**
 * When the /loop wakeup of a session of this machine is due (epoch ms): the one its transcript holds as not fired yet,
 * set by the Claude Code that runs it now (one set before, by a Claude Code that ended, died with it).
 */
export function rcViewerWakeup(s: SessionSummary, running?: RunningSession): number | undefined {
  if (s.remote || !running || !s.wakeup) return undefined;
  return running.started === undefined || s.wakeup.set >= running.started ? s.wakeup.at : undefined;
}

/**
 * A session's state. One of this machine's: what its Claude Code says in `~/.claude/sessions/<pid>.json` (`running`;
 * without a status, before Claude Code 2.1.283, it counts as idle), ended without a process; idle while a background
 * shell runs (`shell`) or a wakeup is set (`rcViewerWakeup`) is pending. A remote one: what claude.ai lists
 * (`requires_action` or a pending request waits, `running` works); a worker no longer connected has ended.
 */
export function rcViewerState(s: SessionSummary, running?: RunningSession): RcViewerState {
  if (s.remote) {
    const { workerStatus, connectionStatus, pending } = s.remote;
    if (workerStatus === "requires_action" || pending) return "waiting";
    if (connectionStatus !== undefined && connectionStatus !== "connected") return "ended";
    return workerStatus === "running" ? "busy" : "idle";
  }
  if (!running) return "ended";
  if (running.activity === "waiting") return "waiting";
  if (running.activity === "busy") return "busy";
  return running.shell || rcViewerWakeup(s, running) !== undefined ? "pending" : "idle";
}

/** Claude is done with the session for now: idle, or pending (it comes back by itself). */
export const resting = (state: RcViewerState) => state === "idle" || state === "pending";

/**
 * What a pending session's row shows in place of its age: the time its wakeup is due ("14:30", "! 14:30" once it is
 * past and has not fired), else "sh" for the background shell it waits for.
 */
export function pendingText(e: RcViewerEntry, now: number): string {
  if (e.wakeup === undefined) return "sh";
  const at = new Date(e.wakeup);
  const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  return e.wakeup <= now ? `! ${time}` : time;
}

/** A session in the Remote Control Viewer's list. */
export interface RcViewerEntry {
  /** `sessionKey`: the id, another account's with its folder. */
  key: string;
  session: SessionSummary;
  state: RcViewerState;
  /** Since when it is in this state (ms): first seen with it, else its last write. */
  since: number;
  running?: RunningSession;
  /** A pending one's wakeup: when it is due (epoch ms, `rcViewerWakeup`). */
  wakeup?: number;
}

/** When each session was first seen in its state, by key: the Remote Control Viewer keeps it between reads. */
export type SeenStates = Map<string, { state: RcViewerState; since: number }>;

const activeAt = (s: SessionSummary) => {
  const at = lastActive(s);
  const ms = at ? Date.parse(at) : NaN;
  return Number.isNaN(ms) ? undefined : ms;
};

/**
 * The Remote Control Viewer's list: the sessions that run (this machine's in a Claude Code, remote ones still connected) and those
 * last written since `cutoff` (setting rcViewerRange, today by default), grouped by state (`RC_VIEWER_STATES`). The waiting ones come oldest first (the
 * longest waiting on top); the pending ones with the wakeup due first on top, then those waiting for a shell; the others
 * newest first. `seen` keeps since when each was in its state; it is updated in place and loses the sessions no longer listed.
 */
export function rcViewerEntries(
  sessions: SessionSummary[],
  running: Map<string, RunningSession>,
  keyOf: (s: SessionSummary) => string,
  seen: SeenStates,
  now: number,
  cutoff: number,
): RcViewerEntry[] {
  const entries: RcViewerEntry[] = [];
  const listed = new Set<string>();
  for (const session of sessions) {
    const key = keyOf(session);
    const run = running.get(key);
    const state = rcViewerState(session, run);
    const at = activeAt(session);
    const live = state !== "ended" && (run !== undefined || session.remote !== undefined);
    // A remote session claude.ai still lists counts as running only while it is not idle for days.
    if (!(run !== undefined || (live && state !== "idle") || (at !== undefined && at >= cutoff))) continue;
    listed.add(key);
    const before = seen.get(key);
    const since = before?.state === state ? before.since : before ? now : (at ?? now);
    seen.set(key, { state, since });
    const wakeup = state === "pending" ? rcViewerWakeup(session, run) : undefined;
    entries.push({ key, session, state, since, running: run, ...(wakeup !== undefined && { wakeup }) });
  }
  for (const key of [...seen.keys()]) if (!listed.has(key)) seen.delete(key);
  const rank = (e: RcViewerEntry) => RC_VIEWER_STATES.indexOf(e.state);
  return entries.sort((a, b) => {
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    if (a.state === "waiting") return a.since - b.since;
    if (a.state === "pending" && (a.wakeup ?? b.wakeup) !== undefined && a.wakeup !== b.wakeup) return (a.wakeup ?? Infinity) - (b.wakeup ?? Infinity);
    return (activeAt(b.session) ?? 0) - (activeAt(a.session) ?? 0);
  });
}

/**
 * A stand-in for a session that runs in a Claude Code but was not read (no prompt yet, or not written since today):
 * its id, name and folder, from `~/.claude/sessions/<pid>.json`, and where its transcript will be.
 */
export function runningStandIn(id: string, run: RunningSession, path: string, account?: string): SessionSummary {
  return { id, path, name: run.name, cwd: run.cwd, prompts: [], plans: [], files: [], ...(account ? { account } : {}) };
}

/** A short age: 12s, 3m, 2h, 1d. */
export function formatAge(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

/**
 * The entry `n` goes to from `from` (an index of `entries`): the waiting ones first (the longest waiting first, as
 * listed), then those that just finished (`fresh`, the one finished first first), round and round; undefined while
 * none of them is listed.
 */
export function nextWaiting(entries: RcViewerEntry[], from: number, fresh: (e: RcViewerEntry) => boolean = () => false): number | undefined {
  const waiting = entries.flatMap((e, i) => (e.state === "waiting" ? [i] : []));
  const finished = entries
    .flatMap((e, i) => (resting(e.state) && fresh(e) ? [i] : []))
    .sort((a, b) => entries[a]!.since - entries[b]!.since);
  const order = [...waiting, ...finished];
  if (order.length === 0) return undefined;
  const at = order.indexOf(from);
  return order[(at + 1) % order.length];
}

/**
 * The sessions that just finished, by key, with when their mark stops blinking: a session the Remote Control Viewer saw go from
 * working or waiting to idle or pending (`resting`), unseen since. Seen: selected while the Remote Control Viewer has the focus; one selected as it finished
 * blinks a moment anyway (`short`).
 */
export type FreshIdle = Map<string, { until: number; short: boolean }>;

/**
 * `fresh` after the Remote Control Viewer read `entries`, whose states before were `before`: a session that went from working or
 * waiting to idle or pending blinks until `long` (`short` when it is `selected` with the Remote Control Viewer focused); one
 * working or waiting again, or no longer listed, drops out. Returns the same map when nothing changed.
 */
export function updateFresh(
  fresh: FreshIdle,
  before: Map<string, RcViewerState>,
  entries: RcViewerEntry[],
  now: number,
  selected: string | undefined,
  focused: boolean,
  times: { long: number; short: number },
): FreshIdle {
  let next = fresh;
  const change = () => (next === fresh ? (next = new Map(fresh)) : next);
  const listed = new Set(entries.map((e) => e.key));
  for (const e of entries) {
    const was = before.get(e.key);
    if (resting(e.state) && (was === "busy" || was === "waiting")) {
      const short = focused && e.key === selected;
      change().set(e.key, { until: now + (short ? times.short : times.long), short });
    } else if (!resting(e.state) && fresh.has(e.key)) change().delete(e.key);
  }
  for (const key of fresh.keys()) if (!listed.has(key)) change().delete(key);
  return next;
}
