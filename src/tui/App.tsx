import { Box, useApp, useInput, useStdout } from "ink";
import { basename } from "node:path";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { repoRoot } from "../git/git.js";
import { detectTerminal, moveViewer } from "../open.js";
import { suspendPositionWrites } from "../positions.js";
import { clearProjectData } from "../projectData.js";
import { readSessionView, resolvePlacement, saveSessionPlacement, saveSessionView } from "../sessionViews.js";
import { COMPACT_COLUMNS_VALUES, isListFold, isSessionViewer, isViewShown, LIST_WIDTH_SETTINGS, nextShownView, readSettings, shownView, updateSettings, type ColumnWidth, type Placement } from "../settings.js";
import { detailFold, stepFold, toggleFold, UNFOLDED, type FoldState } from "./listFold.js";
import { continueSession } from "../transcript/locate.js";
import type { Turn } from "../transcript/parse.js";
import { detachViewer, isAlive, pairViewer, setViewerView, writeTargetSession, type EditRequest, type PairTarget, type ViewerAction } from "../viewer.js";
import { readFileSync, writeFileSync } from "node:fs";
import { writeReply } from "../promptEdit.js";
import { clearDraft } from "../promptDraft.js";
import { claudeDir, projectSlug } from "../transcript/locate.js";
import type { CommandSource } from "../slashCommands.js";
import { canFocusViewer, focusClaude, focusViewerPane, keysInClaude, prepareConsoleInput, promptSteps, resumeHereMethod, switchToSession, typePromptInClaude, typesIntoConsole, type ConsoleTyper } from "../switchSession.js";
import { PromptEditor } from "./PromptEditor.js";
import { useClipboard } from "./useClipboard.js";
import { ChatView } from "./ChatView.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { DevSwitchDialog } from "./DevSwitchDialog.js";
import { devInstall } from "../update.js";
import { FocusContext, useTerminalFocus } from "./focus.js";
import { GitView } from "./GitView.js";
import { InfoDialog, type InfoPage } from "./InfoDialog.js";
import { MonitorView } from "./MonitorView.js";
import { MouseContext, parseMouse, useMouseReporting } from "./mouse.js";
import { PlacementDialog } from "./PlacementDialog.js";
import { ProgressHostProvider, REOPEN_BY_HAND, useProgressHost } from "./ProgressDialog.js";
import { WhatsNewDialog } from "./WhatsNewDialog.js";
import { AccountAvatarContext, AccountBadgeContext, altKey, DevContext, ScreenAsideContext, ScreenNoticeContext, SessionColorContext, tabAt, OneSessionContext, shorter, useLayouts, type Mode } from "./layout.js";
import { PlanView } from "./PlanView.js";
import { TodoView } from "./TodoView.js";
import { KeepFilterContext } from "./FilterDialog.js";
import { COPIED_MS, CopySelectionContext } from "./Preview.js";
import { onCtrlC } from "./ctrlC.js";
import { isEmptySession } from "./resumeChoice.js";
import { ReloadContext, useReloadKey } from "./reload.js";
import { SessionsView } from "./SessionsView.js";
import { AccountsView } from "./AccountsView.js";
import { restartDetail, SettingsView } from "./SettingsView.js";
import { useTerminalTitle } from "./title.js";
import { AccountContext, useAccounts } from "./useAccount.js";
import { UpdateContext, useUpdate } from "./useUpdate.js";
import { useSetting, useSettings } from "./useSetting.js";
import { useSessionPath, useTranscript } from "./useTranscript.js";
import { useRemoteTranscript } from "./useRemoteTranscript.js";
import { PEER_PROMPT_NOTE, promptHistory, SESSION_VIEWER_NAV_KEYS, SessionComposer, type PromptChannel } from "./SessionComposer.js";
import { describeRemoteError, remotePath } from "../remote/index.js";
import { sendInterrupt, sendPrompt, sendResponse } from "../remote/api.js";
import { terminalOf, useLocalPrompt } from "./useLocalPrompt.js";
import { useLocalRequest } from "./useLocalRequest.js";
import { useViewerControl } from "./useViewerControl.js";
import { useRunningSession } from "./useRunningSession.js";
import { TIMING } from "../timing.js";

interface Props {
  cwd: string;
  sessionId?: string;
  /** The view to start with; without it, the session's last view (setting rememberView), else the chat. */
  initialMode?: Mode;
  /** The pane was opened without taking the focus (focus stayed in Claude Code). */
  unfocused?: boolean;
  /** The Claude Code process the viewer belongs to; its session is shown. */
  claudePid?: number;
  /** Where the viewer was opened (passed on by `cco open`); p moves it elsewhere. */
  placement?: Placement;
  /** An entry to select in the start view (`releases` in Settings, from /cco:releases). */
  select?: string;
  /** The viewer reopened after an update to this version. */
  updatedTo?: string;
  /** Started by /cco:update: check for an update at once and offer it. */
  action?: ViewerAction;
  /** Pairs the viewer with a running Claude Code process (Sessions); the viewer then shows its session. */
  onPair?: (cwd: string, claudePid: number) => void;
  /** Detaches the viewer from its Claude Code (Sessions); it then follows the project's newest session. */
  onDetach?: (cwd: string) => void;
  /** A remote viewer (`--remote`): the Remote Control session of this id, read from claude.ai, in the chat only. */
  remoteId?: string;
}

const VIEW_KEYS: Record<string, Mode> = { "0": "accounts", "1": "chat", "2": "git", "3": "plan", "4": "sessions", "5": "monitor", "6": "settings", "7": "todo" };

/**
 * When the last prompt was typed in Claude Code, if that was after `since`: the
 * focus is there then. Notifications are not typed; turns loaded at the start are older.
 */
function typedInClaude(turns: Turn[], since: number): number | undefined {
  const last = [...turns].reverse().find((t) => !t.notification && !t.continuation && !t.compacted);
  const at = last?.timestamp ? Date.parse(last.timestamp) : NaN;
  return at > since ? at : undefined;
}

const sessionOf = (path?: string) => (path ? basename(path, ".jsonl") : undefined);

/** A control-only write: the frame buffer draws the next frame in full, clearing the screen. */
const REDRAW = "\u001b[?25l";
const NO_RELOADS: Record<Mode, number> = { chat: 0, git: 0, plan: 0, sessions: 0, settings: 0, monitor: 0, accounts: 0, todo: 0 };

export function App({ cwd, sessionId, initialMode, unfocused = false, claudePid, placement, select: initialSelect, updatedTo, action: initialAction, onPair, onDetach, remoteId }: Props) {
  const { exit } = useApp();
  const [startedAt] = useState(Date.now);
  // Each view's list has its own width (< and >); the dialogs take the normal one.
  const layoutOf = useLayouts();
  const layout = layoutOf();
  const { stdout } = useStdout();
  // F5 reloads the shown view: how often each was reloaded, and the one reloading now.
  const [reloads, setReloads] = useState(NO_RELOADS);
  const [reloading, setReloading] = useState<{ mode: Mode; done: boolean }>();
  // The chat and the plan view share the transcript: a reload of either reads it afresh.
  const transcriptReload = reloads.chat + reloads.plan;
  const opened = useSessionPath(cwd, sessionId, claudePid, transcriptReload);
  // Parsed once for the chat and the plan view; a remote viewer's from the session's events on claude.ai.
  const local = useTranscript(remoteId ? undefined : opened, transcriptReload);
  const remote = useRemoteTranscript(remoteId, transcriptReload);
  const transcript = remoteId ? remote : local;
  // What ↑ brings back at the prompt line: the session's prompts.
  const history = useMemo(() => promptHistory(transcript.turns), [transcript.turns]);
  // The transcript read now: the session may have continued in another one.
  const path = remoteId ? remotePath(remoteId) : (transcript.file ?? opened);
  // A viewer of one session (--session, --remote) stays where it is: it does not move, restart or follow another.
  const fixed = sessionId !== undefined || remoteId !== undefined;
  const focused = useTerminalFocus(!unfocused, typedInClaude(transcript.turns, startedAt));
  // A viewer of one session of this machine shows Claude working only while the session runs in a Claude Code,
  // and types its prompts into that one.
  const running = useRunningSession(sessionId !== undefined ? sessionOf(path) : undefined);
  const live = sessionId === undefined || running !== undefined;
  // The taskbar and the tab show the session, like Claude Code's own, instead of "cco".
  // Like Claude Code's title: ◐/◑ while the last turn runs, ✳ when it waits; a viewer of one session that runs nowhere shows no status.
  const lastTurn = transcript.turns.at(-1);
  const working = lastTurn !== undefined && !lastTurn.done && !lastTurn.interrupted;
  // The title ends with the shown account's avatar, if one is chosen; the "cco" (or the avatar) takes its colour.
  const account = useAccounts(claudePid);
  const [accountTitle] = useSetting("accountTitle");
  const [accountColor] = useSetting("accountColor");
  const sessionTitle = remoteId ? `◈ ${transcript.title ?? remoteId}` : (transcript.title ?? basename(cwd));
  // A viewer of one session has a prompt line below its chat, as Claude Code does; a remote session's needs steer remote.
  const [remoteControl] = useSetting("remoteControl");
  // Like its own settings, it comes with the process (watch.ts).
  const composer = fixed && isSessionViewer();
  useTerminalTitle(
    sessionTitle,
    !live ? undefined : working ? "working" : "idle",
    accountTitle ? account.avatar : undefined,
  );
  const [rememberView] = useSetting("rememberView");
  // An explicit --view opens its view even when hidden; a remembered or default one only if shown.
  const [mode, setMode] = useState<Mode>(() => {
    const settings = readSettings();
    return initialMode ?? shownView(settings, (settings.rememberView ? readSessionView(cwd, sessionOf(path)) : undefined) ?? "chat");
  });
  const [infoOpen, setInfoOpen] = useState(false);
  const [infoPage, setInfoPage] = useState<InfoPage>("keys");
  // Bumped by the project data reset: the views mount afresh and read the now empty files.
  const [generation, setGeneration] = useState(0);
  // p: where the viewer runs (right, left, own window).
  const [placementOpen, setPlacementOpen] = useState(false);
  // A view's confirmation dialog takes all keys while it is open.
  const [modal, setModal] = useState(false);
  // A view's filter dialog takes the typed keys; the mouse still reaches the list.
  const [typing, setTyping] = useState(false);
  // q asks before quitting; the viewer still closes by itself when the session ends.
  const [quitAsked, setQuitAsked] = useState(false);
  const [confirmQuit] = useSetting("confirmQuit");
  // The one progress dialog of all runs the user starts (update, doctor, export, import, attaching, restart).
  const progress = useProgressHost(layout);
  const [mouse] = useSetting("mouse");
  // A viewer of one session: its prompt line keeps the keys (Alt+L, l in the chat).
  const [promptLock, setPromptLock] = useSetting("promptLock");
  useMouseReporting(mouse);
  // Mouse events go to the shown view only, and to none while a dialog is open.
  const mouseFor = (m: Mode) => mouse && mode === m && !blocked && !modal;
  const quit = () => (confirmQuit ? setQuitAsked(true) : exit());
  // r: like quitting, asks first unless confirm quit is off.
  const [restartAsked, setRestartAsked] = useState(false);
  const restart = () => (confirmQuit ? setRestartAsked(true) : restartViewer());
  // A click on the top bar's DEV (a cco run from a checkout): the switch to the release.
  const [dev] = useState(() => devInstall.get());
  const [devOpen, setDevOpen] = useState(false);
  const openDev = useCallback(() => setDevOpen(true), []);
  const [gitRoot, setGitRoot] = useState<string | null>();
  // |, < and > past the ends fold a view's list away or spread it over the pane (stored as its width);
  // which end | takes next and a detail shown over the pane are kept until the viewer quits.
  const [folds, setFolds] = useState<Record<Mode, FoldState>>(() => ({
    chat: UNFOLDED,
    git: UNFOLDED,
    plan: UNFOLDED,
    sessions: UNFOLDED,
    settings: UNFOLDED,
    monitor: UNFOLDED,
    accounts: UNFOLDED,
    todo: UNFOLDED,
  }));
  const setFold = (m: Mode, state: FoldState) => setFolds((f) => (f[m] === state ? f : { ...f, [m]: state }));
  // Whether each view shows a detail (full prompt, whole file, plan changes, …), as it reported last,
  // also between renders: a view may report twice before one. Esc closes the detail in the view itself.
  const reported = useRef<Record<Mode, boolean>>({
    chat: false,
    git: false,
    plan: false,
    sessions: false,
    settings: false,
    monitor: false,
    accounts: false,
    todo: false,
  });
  const setDetail = (m: Mode) => (open: boolean) => {
    const was = reported.current[m];
    reported.current = { ...reported.current, [m]: open };
    // A detail opened from the full list shows over the whole pane.
    // Stacked shows list and preview together: nothing to open over the pane.
    const { compactView: view } = readSettings();
    const width = view === "single" ? "full" : view === "stacked" ? "normal" : readSettings()[LIST_WIDTH_SETTINGS[m]];
    setFolds((f) => ({ ...f, [m]: detailFold(width, f[m], open, was) }));
  };
  // Turning the compact view on or off starts every view on its list again.
  const [compactView] = useSetting("compactView");
  useEffect(() => {
    setFolds((f) => (Object.values(f).some((x) => x.drilled) ? (Object.fromEntries(Object.entries(f).map(([m, x]) => [m, { ...x, drilled: false }])) as Record<Mode, FoldState>) : f));
  }, [compactView]);
  const viewLayout = (m: Mode) => layoutOf(m, folds[m].drilled);
  // The width each view showed before it went to an end, where | goes back to; unknown after a restart.
  const settings = useSettings();
  const before = useRef<Partial<Record<Mode, ColumnWidth>>>({});
  for (const m of Object.keys(LIST_WIDTH_SETTINGS) as Mode[]) {
    const width = settings[LIST_WIDTH_SETTINGS[m]];
    if (!isListFold(width)) before.current[m] = width;
  }

  // An entry the Settings view is asked to select: by /cco:releases or a click on the top bar's update.
  const [settingsSelect, setSettingsSelect] = useState<{ key: string; at: number; ask?: boolean } | undefined>(() =>
    initialSelect && initialAction !== "account" ? { key: initialSelect, at: Date.now() } : undefined,
  );
  // /cco:account: Sessions asks which account to continue the session in; `query` names one (email or folder).
  const [accountRequest, setAccountRequest] = useState<{ at: number; query?: string } | undefined>(() =>
    initialAction === "account" ? { at: Date.now(), query: initialSelect || undefined } : undefined,
  );
  const showView = (view: Mode | undefined, select?: string, ask?: boolean) => {
    if (view) setMode(view);
    if (select) setSettingsSelect({ key: select, at: Date.now(), ask });
  };
  // Requests of cco open: a view, and /cco:restart and /cco:update; Ctrl+G in Claude Code (cco edit): the prompt editor.
  const onRequest = (view: Mode | undefined, select?: string, action?: ViewerAction, edit?: EditRequest) => {
    if (edit) return openEditor(edit);
    if (action === "account") {
      setMode("sessions");
      return setAccountRequest({ at: Date.now(), query: select || undefined });
    }
    showView(view, select);
    if (action === "restart") restartViewer();
    if (action === "update") checkForUpdate();
  };
  // The watcher keeps the first callback; the restart needs the view and session shown now.
  const request = useRef(onRequest);
  request.current = onRequest;
  // The viewer's own session can continue in another account (Accounts view, /cco:account).
  const continuable = claudePid !== undefined && !sessionId && path !== undefined;
  const noSession = continuable ? undefined : sessionId ? "a viewer of one session (--session) continues none" : !claudePid ? "this viewer follows no Claude Code: attach it in Sessions" : "there is no session yet";
  // A viewer of one session takes no requests of cco open: those belong to the project's viewer.
  useViewerControl({ cwd, claudePid, followActive: !fixed, control: !fixed, onView: (...args) => request.current(...args), onSessionEnd: exit });

  // After an update or the switch to the release: the viewer reopens where it is, running the new version's CLI.
  // A viewer of one session was not opened by cco open, which cannot reopen it.
  const reopenWith = (version: string, cli?: string) => {
    if (fixed) return false;
    const where = placement ?? resolvePlacement(cwd, sessionOf(path));
    if (!moveViewer(cwd, mode, where, claudePid, version, undefined, cli)) return false;
    exit();
    return true;
  };
  // The update check runs once at the start, unless the setting is off then.
  const [updateMode] = useState(() => readSettings().updateMode);
  const update = useUpdate({
    mode: updateMode,
    updatedTo,
    // A viewer of one session has no update entry: its Settings are its own.
    onOpen: () => !fixed && showView("settings", "update"),
    onRestart: (version, cli) => reopenWith(version, cli),
  });

  // After an update: the notes of every version since the one run before, until closed.
  const whatsNewOpen = update.whatsNew.length > 0;
  // Views take no keys while a dialog of the app is open.
  // The prompt line below the chat: the chat has the keys at first, Tab or i hand them to the prompt line, Tab (or
  // Esc on an empty line) back. The chat leaves it the rows it takes.
  const [composing, setComposing] = useState(false);
  const [composerRows, setComposerRows] = useState(3);
  // Each prompt sent from the line: the chat follows the newest turn again.
  const [sentPrompts, setSentPrompts] = useState(0);
  const typingInComposer = composer && composing && mode === "chat";
  // Locked, the prompt line has the keys from the start and keeps them; the chat still scrolls and selects.
  const locked = composer && promptLock;
  useEffect(() => {
    if (locked) setComposing(true);
  }, [locked]);
  // Where the prompt line sends: claude.ai for a remote session, the Claude Code that runs it for one of this machine.
  const localChannel = useLocalPrompt(running, typingInComposer);
  const remoteChannel = useMemo((): PromptChannel | undefined => {
    if (!remoteId) return undefined;
    const readable = (p: Promise<void>) => p.catch((err) => Promise.reject(new Error(describeRemoteError(err))));
    return {
      blocked: remoteControl ? undefined : "steer remote is off (the project's viewer's Settings)",
      note: PEER_PROMPT_NOTE,
      send: (text) => readable(sendPrompt(remoteId, text)),
      interrupt: () => readable(sendInterrupt(remoteId)),
      respond: (requestId, response) => readable(sendResponse(remoteId, requestId, response)),
    };
  }, [remoteId, remoteControl]);
  const channel = remoteChannel ?? localChannel;
  // Where the `/` commands come from, for the prompt line's and the prompt editor's list: claude.ai for a remote session.
  const commandSource: CommandSource = remoteId ? { remoteId } : { transcript: path, cwd, configDir: claudeDir() };
  const remotePending = remoteId ? (remote.pending[0] ?? remote.session?.pending) : undefined;
  // A session of this machine that waits: what it asks, as its hooks recorded it, in the prompt line's place.
  const asked = useLocalRequest(sessionId !== undefined && !remoteId ? sessionOf(path) : undefined, path, running?.activity === "waiting", undefined, running?.since);
  // The terminal its Claude Code runs in: Enter in the prompt line brings it to the front while Claude waits there.
  const terminal = remoteId || !running ? undefined : terminalOf(running, () => void switchToSession(running, [sessionTitle]).then((text) => setNotice({ text })));
  // e (or Ctrl+G in Claude Code): the prompt editor over the whole pane. With `edit`, cco edit waits for it.
  const [editor, setEditor] = useState<{ id: number; edit?: EditRequest; initialText?: string }>();
  const blocked = infoOpen || quitAsked || restartAsked || devOpen || placementOpen || whatsNewOpen || progress.host.open || editor !== undefined;

  // update: auto: the check at the start found a newer version, so Settings shows it and asks to install it, once.
  const offered = useRef(false);
  useEffect(() => {
    if (!update.offer || offered.current || fixed) return;
    offered.current = true;
    showView("settings", "update", true);
  }, [update.offer]);

  // /cco:update: Settings on the update entry, a check now whatever the setting says, then the update found, asked for.
  const [updateChecked, setUpdateChecked] = useState<number>();
  const checkForUpdate = () => {
    showView("settings", "update");
    void update.recheck().then(() => setUpdateChecked(Date.now()));
  };
  useEffect(() => {
    if (updateChecked !== undefined && update.state.kind === "update" && !update.run) showView("settings", "update", true);
  }, [updateChecked]);
  useEffect(() => {
    if (initialAction === "update") checkForUpdate();
  }, []);

  // The process's session went on in another transcript: it is the process's session now.
  const { continuedFrom } = transcript;
  useEffect(() => {
    if (claudePid && !sessionId && continuedFrom && transcript.file) continueSession(cwd, claudePid, continuedFrom, transcript.file);
  }, [cwd, claudePid, sessionId, continuedFrom, transcript.file]);

  // Remember the shown view so the viewer reopens with it after a restart.
  useEffect(() => setViewerView(cwd, mode, claudePid), [cwd, mode, claudePid]);

  // Each session keeps its own last view: switching to another session (/resume) brings back its view,
  // and the view shown is recorded for the session shown.
  const shownPath = useRef(path);
  useEffect(() => {
    const id = sessionOf(path);
    if (path !== shownPath.current) {
      shownPath.current = path;
      const remembered = rememberView ? readSessionView(cwd, id) : undefined;
      const view = remembered && isViewShown(readSettings(), remembered) ? remembered : undefined;
      // Recorded on the next run, with the view switched.
      if (view && view !== mode) return setMode(view);
    }
    // A viewer of one session shows the chat only: it chose no view.
    if (rememberView && id && !fixed) saveSessionView(cwd, id, mode);
  }, [cwd, path, mode, rememberView]);

  useEffect(() => {
    repoRoot(cwd).then((r) => setGitRoot(r ?? null));
  }, [cwd]);

  /**
   * Deletes the project's marks, positions, per-session views and restore
   * state, then remounts the views so none keeps them in memory. Their
   * unmount would save positions again, so writes pause until the new ones are up.
   */
  /** Sessions: detaches this viewer from its Claude Code; the views remount for the project's newest session. */
  const detach = () => {
    if (!claudePid || !onDetach) return;
    detachViewer(cwd, claudePid, mode);
    onDetach(cwd);
  };
  /** Sessions: pairs this viewer with a running Claude Code process; false if a viewer runs for it already. */
  const pairWith = (target: PairTarget) => {
    if (!onPair || !pairViewer({ cwd, claudePid }, target)) return false;
    onPair(target.cwd, target.claudePid);
    return true;
  };
  /**
   * Sessions: this viewer (without a Claude Code) started one for a session, which runs now `where`
   * (`resumeForPairing`): the viewer reopens next to it, paired, in the chat.
   */
  const pairWithStarted = (target: PairTarget, where: string) => {
    writeTargetSession(target);
    if (moveViewer(target.cwd, "chat", resolvePlacement(target.cwd, target.sessionId), target.claudePid, undefined, where)) exit();
  };
  // Reset: restart, and /cco:restart. The viewer says so for a moment, then reopens where it is, running the CLI on disk now.
  const restarting = useRef(false);
  const restartViewer = () => {
    // A viewer of one session (--session) was not opened by cco open, which cannot reopen it.
    if (fixed || restarting.current) return;
    restarting.current = true;
    const title = "Restart the viewer";
    progress.host.set("restart", { title, status: "running", text: "Restarting" });
    setTimeout(() => {
      if (moveViewer(cwd, mode, placement ?? resolvePlacement(cwd, sessionOf(path)), claudePid)) return exit();
      restarting.current = false;
      progress.host.set("restart", {
        title,
        status: "failed",
        text: "The viewer did not reopen",
        lines: [REOPEN_BY_HAND],
        onClose: () => progress.host.set("restart", undefined),
      });
    }, TIMING.restartDelay);
  };
  const resetProjectData = () => {
    suspendPositionWrites(true);
    clearProjectData(cwd);
    setGeneration((g) => g + 1);
  };
  useEffect(() => {
    if (generation > 0) suspendPositionWrites(false);
  }, [generation]);

  const finishReload = useCallback(
    (m: Mode) => setReloading((r) => (r?.mode === m && !r.done ? { mode: m, done: true } : r)),
    [],
  );
  useEffect(() => {
    if (!reloading?.done) return;
    const timer = setTimeout(() => setReloading(undefined), TIMING.reloaded);
    return () => clearTimeout(timer);
  }, [reloading]);
  // The transcript is read synchronously; it is loaded once it reports the reload.
  useEffect(() => {
    if (transcriptReload > 0 && transcript.loaded === transcriptReload) finishReload(reloading?.mode === "plan" ? "plan" : "chat");
  }, [transcript.loaded]);
  // A reload still running is not started again.
  const reload = () => {
    if (reloading && !reloading.done) return;
    stdout.write(REDRAW);
    setReloads((r) => ({ ...r, [mode]: r[mode] + 1 }));
    setReloading({ mode, done: false });
  };
  useReloadKey(reload, !(modal || typing || blocked));
  const reloadOf = (m: Mode) => ({
    count: reloads[m],
    status: reloading?.mode === m ? (reloading.done ? ("done" as const) : ("loading" as const)) : undefined,
    done: () => finishReload(m),
  });

  // < and > make the shown view's list narrower or wider, stopping at the ends; the preview says how wide for a moment.
  const [notice, setNotice] = useState<{ text: string }>();
  // A to-do list just made in Chat: the Todo view goes to it.
  const [todoGoTo, setTodoGoTo] = useState<{ id: string; n: number }>();
  // A remote viewer says why claude.ai could not be read; the turns read so far stay.
  useEffect(() => {
    if (remoteId && remote.error) setNotice({ text: remote.error });
  }, [remote.error]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), COPIED_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  // Past narrow the list folds away, past wider it takes the pane.
  const stepWidth = (step: 1 | -1) => {
    const { compactView: view, compactColumns } = readSettings();
    // Stacked: the list's columns, up to four; single has one column.
    if (view === "stacked") {
      const next = COMPACT_COLUMNS_VALUES[Math.max(0, Math.min(COMPACT_COLUMNS_VALUES.length - 1, COMPACT_COLUMNS_VALUES.indexOf(compactColumns) + step))]!;
      if (next !== compactColumns) updateSettings({ compactColumns: next });
      return setNotice({ text: `columns: ${next}` });
    }
    if (view !== "off") return;
    const key = LIST_WIDTH_SETTINGS[mode];
    const width = readSettings()[key];
    const next = stepFold(width, folds[mode], step);
    setFold(mode, next.state);
    if (next.width !== width) updateSettings({ [key]: next.width });
    setNotice({ text: `width: ${next.width}` });
  };
  // | goes to an end and back to the width before, to the other end next time.
  const toggleWidth = () => {
    // The compact view has one column: | swaps list and preview.
    const { compactView: view } = readSettings();
    if (view === "stacked") return;
    if (view === "single") return setFold(mode, { ...folds[mode], drilled: !folds[mode].drilled });
    const key = LIST_WIDTH_SETTINGS[mode];
    const width = readSettings()[key];
    const next = toggleFold(width, folds[mode], before.current[mode]);
    setFold(mode, next.state);
    if (next.width !== width) updateSettings({ [key]: next.width });
    setNotice({ text: `width: ${next.width}` });
  };

  // Ctrl+C (taken out before Ink, see ctrlC.ts) copies the preview's selection again, else says how to quit.
  const copySelection = useRef<{ current?: () => boolean }>({}).current;
  // The open filter dialog's Enter, for a click on the top bar.
  const keepFilter = useRef<{ current?: () => void }>({}).current;
  useEffect(() => onCtrlC(() => {
    if (!copySelection.current?.()) setNotice({ text: "Ctrl+C does not quit: q does" });
  }), []);

  // The chosen place is remembered for the followed session; the viewer then reopens there and quits.
  const choosePlacement = (choice: Placement) => {
    const id = sessionOf(path);
    if (id) saveSessionPlacement(cwd, id, choice);
    if (choice !== placement && moveViewer(cwd, mode, choice, claudePid)) exit();
  };

  // The prompt editor's hand-over: back to cco edit (Ctrl+G), else typed into this viewer's Claude Code, else copied.
  const where = () => placement ?? resolvePlacement(cwd, sessionOf(path));
  const draftKey = sessionOf(path) ?? `project-${projectSlug(cwd)}`;
  const types = claudePid !== undefined && !fixed && resumeHereMethod() === "keys";
  // e only beside a Claude Code that the keys and the focus go to after the hand-over.
  const editable = types && canFocusViewer(where());
  const typer = useRef<ConsoleTyper>(undefined);
  const copy = useClipboard();
  const openEditor = (edit?: EditRequest) => {
    if (edit) {
      // Ctrl+G: only where the viewer can take the focus and nothing else has the keys; else cco edit edits in Claude Code's pane.
      if (!claudePid || fixed || modal || typing || !canFocusViewer(where())) return writeReply(edit.file, "declined");
      let initialText = "";
      try {
        initialText = readFileSync(edit.file, "utf8");
      } catch {
        return writeReply(edit.file, "declined");
      }
      setEditor({ id: Date.now(), edit, initialText });
      writeReply(edit.file, "open");
      return focusViewerPane(where());
    }
    if (!editable) return setNotice({ text: fixed || claudePid === undefined ? "e: only in a viewer beside its Claude Code" : "e: only beside Claude Code (p: right or left)" });
    setEditor({ id: Date.now() });
  };
  // Starting PowerShell takes a second and spawning it blocks for a moment: it starts once the editor is shown and
  // gets the text when handed over.
  useEffect(() => {
    if (!editor || editor.edit || !types || !typesIntoConsole()) return;
    const timer = setTimeout(() => {
      if (!typer.current) typer.current = prepareConsoleInput(claudePid!);
    }, 100);
    return () => clearTimeout(timer);
  }, [editor?.id]);
  const closeEditor = () => {
    typer.current?.cancel();
    typer.current = undefined;
    setEditor(undefined);
  };
  // cco edit gone (Ctrl+C in Claude Code's pane): the editor hands over by typing instead.
  useEffect(() => {
    const pid = editor?.edit?.pid;
    if (pid === undefined) return;
    const timer = setInterval(() => {
      if (!isAlive(pid)) setEditor((e) => (e?.edit?.pid === pid ? { ...e, edit: undefined } : e));
    }, TIMING.editPoll * 5);
    return () => clearInterval(timer);
  }, [editor?.edit?.pid]);
  const handOver = (text: string) => {
    const edit = editor?.edit;
    if (edit && isAlive(edit.pid)) {
      writeFileSync(edit.file, text);
      writeReply(edit.file, "done");
      clearDraft(draftKey);
      closeEditor();
      void focusClaude(where(), claudePid!);
      return setNotice({ text: "handed over: Enter in Claude Code sends it" });
    }
    const used = typer.current;
    typer.current = undefined;
    closeEditor();
    const copied = (why: string) =>
      void copy(text).then(
        () => setNotice({ text: `${why}: copied, paste it into Claude Code` }),
        () => setNotice({ text: `${why}, and copying failed: the draft is kept (e)` }),
      );
    if (!types) return copied(fixed ? "a viewer of one session types into no Claude Code" : "no Claude Code to type into");
    // Once typed (or copied), the keys go to Claude Code's prompt line.
    void typePromptInClaude(claudePid!, text, used).then((typed) => {
      void focusClaude(where(), claudePid!);
      if (!typed) return copied("it could not be typed into Claude Code");
      clearDraft(draftKey);
      setNotice({ text: "in Claude Code's prompt line: Enter there sends it" });
    });
  };
  // The to-do list's items go into Claude Code's prompt line and are sent there.
  const todoBlocked = !types ? (fixed ? "a viewer of one session types into no Claude Code" : "no Claude Code beside this viewer to type into") : undefined;
  const sendTodo = async (text: string) => {
    const typed = await keysInClaude(claudePid!, promptSteps(text.replace(/\r\n?/g, "\n")));
    // The focus stays here, in the list: Claude works on it in its own pane.
    return typed.typed ? "sent to Claude Code" : `it could not be typed into Claude Code: ${typed.message}`;
  };
  const cancelEditor = () => {
    const edit = editor?.edit;
    closeEditor();
    if (edit) {
      writeReply(edit.file, "cancelled");
      void focusClaude(where(), claudePid!);
    }
  };

  useInput((input, key) => {
    if (editor) return;
    const dialogOpen = modal || quitAsked || restartAsked || devOpen || placementOpen || whatsNewOpen || progress.host.open;
    const busy = dialogOpen || typing;
    // Alt+L (l in the chat): lock the prompt line, or unlock it.
    if (!busy && !infoOpen && composer && mode === "chat" && (altKey(input, key) === "l" || (!typingInComposer && input === "l" && !key.ctrl && !key.meta))) {
      setPromptLock(!promptLock);
      return setNotice({ text: promptLock ? "prompt line unlocked" : "prompt line locked: the keys stay in it" });
    }
    if (dialogOpen) return;
    // The info dialog is modal: it takes all keys until it is closed.
    if (infoOpen) {
      if (input === "i" || key.escape) setInfoOpen(false);
      else if (input === "q") quit();
      // Two pages, keys and legend: ← → and Tab go to the other.
      else if (key.leftArrow || key.rightArrow || key.tab) setInfoPage((p) => (p === "keys" ? "legend" : "keys"));
      return;
    }
    // A click on a tab of the top bar switches to its view, also while the prompt line or a filter being typed
    // has the keys; the filter is kept, as with Enter.
    if (input.startsWith("[<")) {
      if (!mouse) return;
      const click = parseMouse(input).find((e) => e.kind === "click" && e.y === 0);
      const view = click && tabAt(click.x, readSettings(), mode, account.avatar);
      if (view && view !== mode) {
        keepFilter.current?.();
        setMode(view);
      }
      return;
    }
    if (typing || typingInComposer) return;
    // A remote viewer's chat: Tab and i go back to the prompt line; the views switch with their number, ← and → there.
    // A blocked one (the session runs nowhere, steer remote is off) leaves Tab and i to the view switch and the info,
    // except while Claude waits in a terminal it can bring to the front.
    if (composer && mode === "chat" && (key.tab || input === "i") && (!channel.blocked || remotePending || (asked?.kind === "question" && channel.answerQuestion) || (terminal?.waits && terminal.front)))
      return setComposing(true);
    // Only q quits: Esc closes what is open and otherwise does nothing.
    if (input === "q") quit();
    else if (input === "i") {
      setInfoPage("keys");
      setInfoOpen(true);
    }
    // A viewer of one session has its prompt line below the chat.
    else if (input === "e" && !key.ctrl && !composer) openEditor();
    else if (input === "<" || input === ">") stepWidth(input === "<" ? -1 : 1);
    else if (input === "|") toggleWidth();
    // Only a viewer that follows the live session moves; one started with --session stays.
    else if (input === "p" && !fixed) setPlacementOpen(true);
    // r restarts like Reset's entry (Settings keeps r for back to the default); Ctrl+R reloads.
    else if (input === "r" && !key.ctrl && mode !== "settings" && !fixed) restart();
    // Tab and Shift+Tab step through the shown views, wrapping around.
    else if (key.tab) setMode(nextShownView(readSettings(), mode, key.shift ? -1 : 1));
    // ← and → do the same; with Ctrl they scroll sideways in the views.
    else if ((key.leftArrow || key.rightArrow) && !key.ctrl && !key.meta && !key.shift) setMode(nextShownView(readSettings(), mode, key.leftArrow ? -1 : 1));
    // A hidden view's key does nothing; its number stays reserved.
    else if (VIEW_KEYS[input] && isViewShown(readSettings(), VIEW_KEYS[input])) setMode(VIEW_KEYS[input]);
  });

  // All views stay mounted so the chat keeps following the transcript while hidden.
  return (
    <FocusContext.Provider value={focused}>
    <UpdateContext.Provider value={update}>
    <ProgressHostProvider host={progress.host}>
    <AccountContext.Provider value={account}>
    <AccountBadgeContext.Provider value={accountColor !== "off" ? account.color : undefined}>
    <AccountAvatarContext.Provider value={account.avatar}>
    <SessionColorContext.Provider value={transcript.color}>
    <ScreenNoticeContext.Provider value={notice?.text}>
    <CopySelectionContext.Provider value={copySelection}>
    <KeepFilterContext.Provider value={keepFilter}>
    <OneSessionContext.Provider value={fixed ? { title: sessionTitle } : undefined}>
    <DevContext.Provider value={dev ? openDev : undefined}>
      <Box flexDirection="column" width={layout.columns} height={layout.rows}>
        <Fragment key={generation}>
        <Box display={mode === "chat" ? "flex" : "none"}>
          <ReloadContext.Provider value={reloadOf("chat")}>
          <MouseContext.Provider value={mouseFor("chat")}>
          {/* A viewer of one session: Alt+L, ahead of the chat's keys in the help line, highlighted while the prompt line is locked. */}
          <ScreenAsideContext.Provider value={composer ? { node: null, width: 0, lead: [{ text: "Alt+l lock", on: promptLock, priority: 2 }] } : undefined}>
          <ChatView
            cwd={cwd}
            path={path}
            transcript={transcript}
            layout={composer ? shorter(viewLayout("chat"), composerRows) : viewLayout("chat")}
            active={mode === "chat" && !blocked}
            onPromptOpen={setDetail("chat")}
            onTyping={setTyping}
            onModal={setModal}
            onTodoMade={(id) => {
              setTodoGoTo({ id, n: Date.now() });
              setMode("todo");
            }}
            liveSession={live}
            scrollOnly={typingInComposer}
            followNow={sentPrompts}
          />
          </ScreenAsideContext.Provider>
          </MouseContext.Provider>
          </ReloadContext.Provider>
        </Box>
        <Box display={mode === "git" ? "flex" : "none"}>
          <ReloadContext.Provider value={reloadOf("git")}>
          <MouseContext.Provider value={mouseFor("git")}>
          <GitView
            cwd={cwd}
            layout={viewLayout("git")}
            active={mode === "git" && !blocked}
            onFileOpen={setDetail("git")}
            onTyping={setTyping}
          />
          </MouseContext.Provider>
          </ReloadContext.Provider>
        </Box>
        <Box display={mode === "plan" ? "flex" : "none"}>
          <ReloadContext.Provider value={reloadOf("plan")}>
          <MouseContext.Provider value={mouseFor("plan")}>
          <PlanView
            cwd={cwd}
            plans={transcript.plans}
            planMode={transcript.planMode}
            hasSession={path !== undefined}
            layout={viewLayout("plan")}
            active={mode === "plan" && !blocked}
            onDiffOpen={setDetail("plan")}
            onTyping={setTyping}
          />
          </MouseContext.Provider>
          </ReloadContext.Provider>
        </Box>
        <Box display={mode === "sessions" ? "flex" : "none"}>
          <ReloadContext.Provider value={reloadOf("sessions")}>
          <MouseContext.Provider value={mouseFor("sessions")}>
          <SessionsView
            cwd={cwd}
            activePath={path}
            layout={viewLayout("sessions")}
            visible={mode === "sessions"}
            active={mode === "sessions" && !blocked}
            onTyping={setTyping}
            onModal={setModal}
            // Any viewer attaches to another Claude Code, leaving its own if it has one.
            onPair={onPair ? pairWith : undefined}
            onPairStarted={onPair ? pairWithStarted : undefined}
            accountRequest={accountRequest}
            onDetach={claudePid !== undefined && !sessionId && onDetach ? detach : undefined}
            // A viewer of its Claude Code's live session can continue another session there (/resume).
            paired={
              claudePid !== undefined && !sessionId
                ? { claudePid, empty: isEmptySession(transcript.turns), placement: placement ?? resolvePlacement(cwd, sessionOf(path)) }
                : undefined
            }
          />
          </MouseContext.Provider>
          </ReloadContext.Provider>
        </Box>
        <Box display={mode === "settings" ? "flex" : "none"}>
          <ReloadContext.Provider value={reloadOf("settings")}>
          <MouseContext.Provider value={mouseFor("settings")}>
          <SettingsView
            cwd={cwd}
            layout={viewLayout("settings")}
            active={mode === "settings" && !blocked}
            onModal={setModal}
            onTyping={setTyping}
            onResetData={resetProjectData}
            onRestart={fixed ? undefined : restartViewer}
            // Its own settings come with the process (watch.ts), like the views it has.
            oneSession={isSessionViewer()}
            select={settingsSelect}
            sessionPath={continuable ? path : undefined}
            noSession={noSession}
            claudePid={claudePid}
          />
          </MouseContext.Provider>
          </ReloadContext.Provider>
        </Box>
        <Box display={mode === "accounts" ? "flex" : "none"}>
          <ReloadContext.Provider value={reloadOf("accounts")}>
          <MouseContext.Provider value={mouseFor("accounts")}>
          <AccountsView
            cwd={cwd}
            layout={viewLayout("accounts")}
            visible={mode === "accounts"}
            active={mode === "accounts" && !blocked}
            onTyping={setTyping}
            onModal={setModal}
            sessionPath={continuable ? path : undefined}
            claudePid={claudePid}
            noSession={noSession}
          />
          </MouseContext.Provider>
          </ReloadContext.Provider>
        </Box>
        <Box display={mode === "todo" ? "flex" : "none"}>
          <ReloadContext.Provider value={reloadOf("todo")}>
          <MouseContext.Provider value={mouseFor("todo")}>
          <TodoView
            cwd={cwd}
            layout={viewLayout("todo")}
            active={mode === "todo" && !blocked}
            blocked={todoBlocked}
            busy={working}
            send={sendTodo}
            onModal={setModal}
            onTyping={setTyping}
            goTo={todoGoTo}
          />
          </MouseContext.Provider>
          </ReloadContext.Provider>
        </Box>
        <Box display={mode === "monitor" ? "flex" : "none"}>
          <ReloadContext.Provider value={reloadOf("monitor")}>
          <MouseContext.Provider value={mouseFor("monitor")}>
          <MonitorView
            cwd={cwd}
            layout={viewLayout("monitor")}
            visible={mode === "monitor"}
            active={mode === "monitor" && !blocked}
            onTableOpen={setDetail("monitor")}
            onTyping={setTyping}
          />
          </MouseContext.Provider>
          </ReloadContext.Provider>
        </Box>
        </Fragment>
        {whatsNewOpen && <WhatsNewDialog layout={layout} releases={update.whatsNew} from={update.whatsNewFrom} onClose={update.closeWhatsNew} />}
        {infoOpen && <InfoDialog layout={layout} mode={mode} cwd={cwd} path={path} gitRoot={gitRoot} oneSession={fixed} page={infoPage} editor={editable} />}
        {composer && mode === "chat" && (
          <MouseContext.Provider value={mouseFor("chat")}>
          <SessionComposer
            layout={layout}
            channel={channel}
            title={sessionTitle}
            working={working || (remoteId ? remote.session?.workerStatus === "running" : running?.activity === "busy")}
            pending={remotePending}
            // The chat's filter or attachments opened from the line (Ctrl+F, Alt+o) take the keys while open.
            focused={typingInComposer && !blocked && !typing && !modal}
            onFocus={setComposing}
            notify={(text) => setNotice({ text })}
            onHeight={setComposerRows}
            asked={asked}
            terminal={terminal}
            commands={commandSource}
            history={history}
            navKeys={SESSION_VIEWER_NAV_KEYS}
            onSent={() => setSentPrompts((n) => n + 1)}
            locked={locked}
          />
          </MouseContext.Provider>
        )}
        {editor && (
          <Box position="absolute" top={0} left={0}>
          <PromptEditor
            key={editor.id}
            layout={layout}
            title={`Prompt for Claude Code · ${sessionTitle}`}
            detail={
              editor.edit
                ? "Ctrl+G: goes back to Claude Code's prompt line; Enter there sends it."
                : types
                  ? "Typed into Claude Code's prompt line; Enter there sends it."
                  : "Copied when handed over: this viewer types into no Claude Code."
            }
            draftKey={draftKey}
            initialText={editor.initialText}
            commands={commandSource}
            active={!progress.host.open}
            onSubmit={handOver}
            onCancel={cancelEditor}
          />
          </Box>
        )}
        {placementOpen && (
          <PlacementDialog
            layout={layout}
            current={placement}
            canMove={detectTerminal() !== undefined}
            onChoose={choosePlacement}
            onClose={() => setPlacementOpen(false)}
          />
        )}
        {quitAsked && (
          <ConfirmDialog
            layout={layout}
            confirmation={{
              title: "Quit cco?",
              lines: [fixed ? "The window closes; Sessions opens another one (Enter)." : "The pane closes; a /cco:… command opens it again."],
              onConfirm: exit,
            }}
            onClose={() => setQuitAsked(false)}
          />
        )}
        {restartAsked && (
          <ConfirmDialog
            layout={layout}
            confirmation={{
              title: "Restart the viewer?",
              lines: [`It opens again here, in this view, with ${restartDetail(update.root)}.`, "Claude Code keeps running; restart it for changes to the plugin."],
              onConfirm: restartViewer,
            }}
            onClose={() => setRestartAsked(false)}
          />
        )}
        {devOpen && <DevSwitchDialog layout={layout} root={update.root} onRestart={fixed ? undefined : reopenWith} onClose={() => setDevOpen(false)} />}
        {progress.dialog}
      </Box>
    </DevContext.Provider>
    </OneSessionContext.Provider>
    </KeepFilterContext.Provider>
    </CopySelectionContext.Provider>
    </ScreenNoticeContext.Provider>
    </SessionColorContext.Provider>
    </AccountAvatarContext.Provider>
    </AccountBadgeContext.Provider>
    </AccountContext.Provider>
    </ProgressHostProvider>
    </UpdateContext.Provider>
    </FocusContext.Provider>
  );
}
