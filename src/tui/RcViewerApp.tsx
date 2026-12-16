import { Box, useApp, useInput, useStdout, useWindowSize } from "ink";
import { useCallback, useEffect, useRef, useState } from "react";
import { isListFold, readSettings, updateSettings, type ColumnWidth } from "../settings.js";
import { TIMING } from "../timing.js";
import { ConfirmDialog } from "./ConfirmDialog.js";
import { DevSwitchDialog } from "./DevSwitchDialog.js";
import { devInstall, packageRoot } from "../update.js";
import { onCtrlC } from "./ctrlC.js";
import { FocusContext, useTerminalFocus } from "./focus.js";
import { InfoDialog, type InfoPage } from "./InfoDialog.js";
import { RcViewerView } from "./RcViewerView.js";
import { readRcViewerRequest, type RcViewerSelect } from "../rcViewer/registry.js";
import { reopenRcViewer } from "../open.js";
import { AccountAvatarContext, AccountBadgeContext, DevContext, RC_VIEWER_TABS, rcViewerLayout, layoutOf, ScreenNoticeContext, tabAt, TabSetContext, type Mode } from "./layout.js";
import { detailFold, stepFold, toggleFold, UNFOLDED, type FoldState } from "./listFold.js";
import { MonitorView } from "./MonitorView.js";
import { MouseContext, parseMouse, useMouseReporting } from "./mouse.js";
import { COPIED_MS, CopySelectionContext } from "./Preview.js";
import { ProgressHostProvider, useProgressHost } from "./ProgressDialog.js";
import { ReloadContext, useReloadKey } from "./reload.js";
import { restartDetail, SettingsView } from "./SettingsView.js";
import type { UnsentDrafts } from "./SessionComposer.js";
import { AccountContext, useAccounts, type AccountState } from "./useAccount.js";
import { useSetting, useSettings } from "./useSetting.js";

/** A control-only write: the frame buffer draws the next frame in full, clearing the screen. */
const REDRAW = "\u001b[?25l";

/** Why a restart failed: the window was not opened by cco (started by hand in a terminal), or no supported terminal. */
export const RC_VIEWER_REOPEN_BY_HAND = "The Remote Control Viewer cannot reopen itself here: close it with q and start cco rc-viewer again.";

/** What the restart's question says: what the new one runs and that it starts afresh, and the prompts not sent that go with it. */
export function restartLines(root: string, unsent: number): string[] {
  const lines = [`It opens again in its window with ${restartDetail(root)}, starting afresh: no session selected, every time in its state from 0.`];
  if (unsent > 0) lines.push(unsent === 1 ? "The prompt written but not sent for 1 session is lost." : `The prompts written but not sent for ${unsent} sessions are lost.`);
  return lines;
}

/** The Remote Control Viewer's views: its three columns (in the chat's place), the Monitor of every account and its own settings. */
const RC_VIEWER_VIEW_KEYS: Record<string, Mode> = { "1": "chat", "2": "monitor", "3": "settings" };
/** Its views in the order of `Tab`. */
const RC_VIEWER_MODES: Mode[] = ["chat", "monitor", "settings"];

/** The views with one list whose width `<` `>` `|` change here, and their settings; the columns take those keys themselves. */
const RC_VIEWER_LIST_WIDTHS = { monitor: "monitorListWidth", settings: "settingsListWidth" } as const;
type ListView = keyof typeof RC_VIEWER_LIST_WIDTHS;
const isListView = (m: Mode): m is ListView => m in RC_VIEWER_LIST_WIDTHS;

/**
 * Where the Remote Control Viewer keeps its Monitor's positions and marked days (as a project's in `positions.json` and
 * `favorites.json`, under this name): it belongs to no project, and its days are those of every account.
 */
export const RC_VIEWER_STATE = "rc-viewer";

/**
 * The Remote Control Viewer (`cco rc-viewer`): a window of its own that watches the sessions of every project and account (and claude.ai),
 * with its own settings (`settings.rc-viewer.json`). It belongs to no Claude Code and follows no project. `requestsSince`: when it
 * was started (`rcViewerStarting`); requests to select a session written since then (another click while it started) are taken too.
 */
export function RcViewerApp({ unfocused = false, accounts, select, requestsSince }: { unfocused?: boolean; accounts?: AccountState; select?: RcViewerSelect; requestsSince?: number }) {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const { columns, rows } = useWindowSize();
  const settings = useSettings();
  // No compact view: the Remote Control Viewer needs the width for its columns.
  const dialogLayout = layoutOf(columns, rows);
  const rcViewer = rcViewerLayout(columns, rows, settings.rcViewerSessionsWidth, settings.rcViewerTurnsWidth);
  const focused = useTerminalFocus(!unfocused);
  // Tests hand in the accounts: the ones found are those of the real home folder.
  const found = useAccounts();
  const account = accounts ?? found;
  const [accountColor] = useSetting("accountColor");
  const [mode, setMode] = useState<Mode>("chat");
  // The session to select: the one it was started for, then each one asked for in its control file (Sessions, /cco:rc-viewer).
  const [startedAt] = useState(Date.now);
  const [request, setRequest] = useState<(RcViewerSelect & { at: number }) | undefined>(() => select && { ...select, at: startedAt });
  useEffect(() => {
    let seen = requestsSince ?? startedAt;
    const timer = setInterval(() => {
      const next = readRcViewerRequest();
      if (!next || next.at <= seen) return;
      seen = next.at;
      setRequest(next);
      setMode("chat");
    }, TIMING.activityPoll);
    return () => clearInterval(timer);
  }, []);
  const [infoOpen, setInfoOpen] = useState(false);
  const [infoPage, setInfoPage] = useState<InfoPage>("keys");
  const [modal, setModal] = useState(false);
  const [typing, setTyping] = useState(false);
  // The Remote Control Viewer's chat column takes Tab and i for its prompt line.
  const [claimed, setClaimed] = useState(false);
  const [quitAsked, setQuitAsked] = useState(false);
  const [confirmQuit] = useSetting("confirmQuit");
  const progress = useProgressHost(dialogLayout);
  const [mouse] = useSetting("mouse");
  useMouseReporting(mouse);
  // A click on the top bar's DEV (a cco run from a checkout): the switch to the release; the window then has to be opened again by hand.
  const [dev] = useState(() => devInstall.get());
  const [devOpen, setDevOpen] = useState(false);
  const openDev = useCallback(() => setDevOpen(true), []);
  // r and Reset: restart: asked first like q, and always while a prompt line has a draft not sent (the count when asked).
  const [restartAsked, setRestartAsked] = useState<number>();
  const unsent = useRef<UnsentDrafts>({}).current;
  const blocked = infoOpen || quitAsked || restartAsked !== undefined || devOpen || progress.host.open;
  const mouseFor = (m: Mode) => mouse && mode === m && !blocked && !modal;
  const quit = () => (confirmQuit ? setQuitAsked(true) : exit());
  // The restart: says so for a moment, then a new one starts in this window with the CLI on disk now, once this one has exited.
  const restarting = useRef(false);
  const restartNow = () => {
    if (restarting.current) return;
    restarting.current = true;
    const title = "Restart the Remote Control Viewer";
    progress.host.set("restart", { title, status: "running", text: "Restarting" });
    setTimeout(() => {
      if (reopenRcViewer()) return exit();
      restarting.current = false;
      progress.host.set("restart", {
        title,
        status: "failed",
        text: "The Remote Control Viewer did not reopen",
        lines: [RC_VIEWER_REOPEN_BY_HAND],
        onClose: () => progress.host.set("restart", undefined),
      });
    }, TIMING.restartDelay);
  };
  const restart = () => {
    const drafts = unsent.current?.() ?? 0;
    if (confirmQuit || drafts > 0) setRestartAsked(drafts);
    else restartNow();
  };

  // A short message in the bottom row: the width after < or >, "Ctrl+C does not quit".
  const [notice, setNotice] = useState<{ text: string }>();
  const notify = useCallback((text: string) => setNotice({ text }), []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), COPIED_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  const copySelection = useRef<{ current?: () => boolean }>({}).current;
  useEffect(() => onCtrlC(() => {
    if (!copySelection.current?.()) setNotice({ text: "Ctrl+C does not quit: q does" });
  }), []);

  // F5 reloads the shown view: the Remote Control Viewer reads every session again, the Monitor every transcript, Settings its file.
  const [reloads, setReloads] = useState({ chat: 0, monitor: 0, settings: 0 });
  const [reloading, setReloading] = useState<{ mode: Mode; done: boolean }>();
  const finishReload = useCallback((m: Mode) => setReloading((r) => (r?.mode === m && !r.done ? { mode: m, done: true } : r)), []);
  useEffect(() => {
    if (!reloading?.done) return;
    const timer = setTimeout(() => setReloading(undefined), TIMING.reloaded);
    return () => clearTimeout(timer);
  }, [reloading]);
  const reload = () => {
    if (reloading && !reloading.done) return;
    stdout.write(REDRAW);
    const m = mode === "settings" || mode === "monitor" ? mode : "chat";
    setReloads((r) => ({ ...r, [m]: r[m] + 1 }));
    setReloading({ mode: m, done: false });
  };
  useReloadKey(reload, !(modal || typing || blocked));
  const reloadOf = (m: "chat" | "monitor" | "settings") => ({
    count: reloads[m],
    status: reloading?.mode === m ? (reloading.done ? ("done" as const) : ("loading" as const)) : undefined,
    done: () => finishReload(m),
  });

  // The Monitor's and Settings' list width: < > | as in the viewer. The Monitor's table opened from the full list shows over the window.
  const [folds, setFolds] = useState<Record<ListView, FoldState>>({ monitor: UNFOLDED, settings: UNFOLDED });
  const tableOpen = useRef(false);
  const before = useRef<Partial<Record<ListView, ColumnWidth>>>({});
  for (const m of Object.keys(RC_VIEWER_LIST_WIDTHS) as ListView[]) {
    const width = settings[RC_VIEWER_LIST_WIDTHS[m]];
    if (!isListFold(width)) before.current[m] = width;
  }
  const changeWidth = (m: ListView, input: string) => {
    const key = RC_VIEWER_LIST_WIDTHS[m];
    const width = readSettings()[key];
    const next = input === "|" ? toggleFold(width, folds[m], before.current[m]) : stepFold(width, folds[m], input === "<" ? -1 : 1);
    setFolds((f) => ({ ...f, [m]: next.state }));
    if (next.width !== width) updateSettings({ [key]: next.width });
    setNotice({ text: `width: ${next.width}` });
  };
  const onTableOpen = useCallback((open: boolean) => {
    const was = tableOpen.current;
    tableOpen.current = open;
    setFolds((f) => ({ ...f, monitor: detailFold(readSettings().monitorListWidth, f.monitor, open, was) }));
  }, []);

  useInput((input, key) => {
    if (modal || typing || quitAsked || restartAsked !== undefined || devOpen || progress.host.open) return;
    if (infoOpen) {
      if (input === "i" || key.escape) setInfoOpen(false);
      else if (input === "q") quit();
      else if (key.leftArrow || key.rightArrow || key.tab) setInfoPage((p) => (p === "keys" ? "legend" : "keys"));
      return;
    }
    if (input.startsWith("[<")) {
      if (!mouse) return;
      const click = parseMouse(input).find((e) => e.kind === "click" && e.y === 0);
      const view = click && tabAt(click.x, readSettings(), mode, account.avatar, RC_VIEWER_TABS);
      if (view && view !== mode) setMode(view);
      return;
    }
    if (mode === "chat" && claimed && (key.tab || input === "i")) return;
    if (input === "q") quit();
    else if (input === "i") {
      setInfoPage("keys");
      setInfoOpen(true);
    } else if (key.tab) setMode((m) => RC_VIEWER_MODES[(RC_VIEWER_MODES.indexOf(m) + (key.shift ? RC_VIEWER_MODES.length - 1 : 1)) % RC_VIEWER_MODES.length]);
    else if (RC_VIEWER_VIEW_KEYS[input]) setMode(RC_VIEWER_VIEW_KEYS[input]);
    // r restarts like Reset's entry (Settings keeps r for back to the default); Ctrl+R reloads.
    else if (input === "r" && !key.ctrl && mode !== "settings") restart();
    // The Remote Control Viewer's columns take ← → < > | themselves; the Monitor and Settings have one list.
    else if (isListView(mode) && (input === "<" || input === ">" || input === "|")) changeWidth(mode, input);
  });

  return (
    <FocusContext.Provider value={focused}>
    <ProgressHostProvider host={progress.host}>
    <AccountContext.Provider value={account}>
    <AccountBadgeContext.Provider value={accountColor !== "off" ? account.color : undefined}>
    <AccountAvatarContext.Provider value={account.avatar}>
    <ScreenNoticeContext.Provider value={notice?.text}>
    <CopySelectionContext.Provider value={copySelection}>
    <TabSetContext.Provider value={RC_VIEWER_TABS}>
    <DevContext.Provider value={dev ? openDev : undefined}>
      <Box flexDirection="column" width={columns} height={rows}>
        <Box display={mode === "chat" ? "flex" : "none"}>
          <ReloadContext.Provider value={reloadOf("chat")}>
          <MouseContext.Provider value={mouseFor("chat")}>
            <RcViewerView
              layout={rcViewer.layout}
              aside={rcViewer.aside}
              visible={mode === "chat"}
              active={mode === "chat" && !blocked}
              onTyping={setTyping}
              onModal={setModal}
              notify={notify}
              request={request}
              onClaimKeys={setClaimed}
              unsent={unsent}
            />
          </MouseContext.Provider>
          </ReloadContext.Provider>
        </Box>
        <Box display={mode === "monitor" ? "flex" : "none"}>
          <ReloadContext.Provider value={reloadOf("monitor")}>
          <MouseContext.Provider value={mouseFor("monitor")}>
            <MonitorView
              cwd={RC_VIEWER_STATE}
              layout={layoutOf(columns, rows, settings.monitorListWidth, folds.monitor.drilled)}
              visible={mode === "monitor"}
              active={mode === "monitor" && !blocked}
              onTableOpen={onTableOpen}
              onTyping={setTyping}
              allAccounts
            />
          </MouseContext.Provider>
          </ReloadContext.Provider>
        </Box>
        <Box display={mode === "settings" ? "flex" : "none"}>
          <ReloadContext.Provider value={reloadOf("settings")}>
          <MouseContext.Provider value={mouseFor("settings")}>
            <SettingsView cwd={process.cwd()} layout={layoutOf(columns, rows, settings.settingsListWidth, folds.settings.drilled)} active={mode === "settings" && !blocked} onModal={setModal} onTyping={setTyping} onRestart={restart} oneSession />
          </MouseContext.Provider>
          </ReloadContext.Provider>
        </Box>
        {infoOpen && <InfoDialog layout={dialogLayout} mode={mode} cwd={process.cwd()} oneSession rcViewer page={infoPage} editor={mode === "chat"} />}
        {quitAsked && (
          <ConfirmDialog
            layout={dialogLayout}
            confirmation={{ title: "Quit the Remote Control Viewer?", lines: ["The window closes; /cco:rc-viewer opens it again."], onConfirm: exit }}
            onClose={() => setQuitAsked(false)}
          />
        )}
        {restartAsked !== undefined && (
          <ConfirmDialog
            layout={dialogLayout}
            confirmation={{ title: "Restart the Remote Control Viewer?", lines: restartLines(packageRoot(), restartAsked), onConfirm: restartNow }}
            onClose={() => setRestartAsked(undefined)}
          />
        )}
        {devOpen && <DevSwitchDialog layout={dialogLayout} root={packageRoot()} onClose={() => setDevOpen(false)} />}
        {progress.dialog}
      </Box>
    </DevContext.Provider>
    </TabSetContext.Provider>
    </CopySelectionContext.Provider>
    </ScreenNoticeContext.Provider>
    </AccountAvatarContext.Provider>
    </AccountBadgeContext.Provider>
    </AccountContext.Provider>
    </ProgressHostProvider>
    </FocusContext.Provider>
  );
}
