import { Box, Text, useInput } from "ink";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { RcViewerSelect } from "../rcViewer/registry.js";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import stringWidth from "string-width";
import { barColorOfAccount, type Account } from "../account.js";
import { otherAccounts } from "../accountContinue.js";
import { formatAge, pendingText, RC_VIEWER_GROUPS, rcViewerEntries, nextWaiting, resting, runningStandIn, updateFresh, type FreshIdle, type RcViewerEntry, type RcViewerState, type SeenStates } from "../rcViewer/state.js";
import { rcViewerOptions, type RcViewerAction } from "../rcViewer/actions.js";
import { accountOfSession, shownAccount, usageBadge } from "../rcViewer/usageAccount.js";
import { attachCommand, detectTerminal, focusSessionViewer, openInDefaultApp, openSessionViewer, resumeInNewWindow, viewerCommand, type ViewerTarget } from "../open.js";
import { sendInterrupt, sendPrompt, sendResponse, uploadFiles } from "../remote/api.js";
import { describeRemoteError, remotePath, remoteUrl } from "../remote/index.js";
import { clearDraft, referenced, type PromptDraft } from "../promptDraft.js";
import { renameAnywhere, renamePlan, type RenameSituation } from "../sessionRename.js";
import { viewersOf, viewerWindow } from "../sessionViewers.js";
import { switchToSession } from "../switchSession.js";
import { RC_VIEWER_RANGE_NAMES, rcViewerCutoff, rcViewerReadSince, readSettings, updateSettings, type ColumnWidth, type ListWidth } from "../settings.js";
import { TIMING } from "../timing.js";
import { claudeDir, inClaudeDir, projectDir } from "../transcript/locate.js";
import type { SessionSummary } from "../transcript/sessions.js";
import { isListFold } from "../settings.js";
import { ChatView } from "./ChatView.js";
import { ChoiceDialog, type Choice } from "./ChoiceDialog.js";
import { dayOf } from "./days.js";
import { FocusContext, useFocused } from "./focus.js";
import { altKey, EntryText, isModifiedNav, List, ScreenAsideContext, shorter, truncate, type FooterItem, type Layout } from "./layout.js";
import { stepFold, toggleFold, UNFOLDED, type FoldState } from "./listFold.js";
import { MouseContext, MouseFilterContext, useMouse, type MouseEvent } from "./mouse.js";
import { doubleClicks } from "./openKey.js";
import { PromptEditor } from "./PromptEditor.js";
import { PEER_PROMPT_NOTE, promptHistory, RC_VIEWER_NAV_KEYS, SessionComposer, usageSpan, type HandedPrompt, type PromptChannel, type UnsentDrafts } from "./SessionComposer.js";
import { UsageAccountMenu } from "./UsageAccountMenu.js";
import { RenameDialog } from "./RenameDialog.js";
import { projectName, resumeCommand, SessionMarker } from "./SessionsView.js";
import { sessionHead, sessionTitle, tilde } from "./sessionHead.js";
import { useAccountFlow } from "./useAccountFlow.js";
import type { NewSessionFrom } from "./useNewSession.js";
import { useSessionArchive } from "./useSessionArchive.js";
import type { RunningSession } from "../transcript/trash.js";
import { useTerminalTitle } from "./title.js";
import { useAccountState } from "./useAccount.js";
import { useClipboard } from "./useClipboard.js";
import { terminalOf, useLocalPrompt, WAITS_IN_TERMINAL } from "./useLocalPrompt.js";
import { useLocalRequest } from "./useLocalRequest.js";
import { questionsOf } from "./QuestionDialog.js";
import { localRequestSummary } from "../localRequest.js";
import { useRemoteTranscript } from "./useRemoteTranscript.js";
import { mergeRemote, sessionKey, useRemoteSessions, useRunning, useSessions, useSessionViewers, withNames } from "./useSessionData.js";
import { useSetting } from "./useSetting.js";
import { useQuota } from "./useQuota.js";
import { useTranscript } from "./useTranscript.js";

/** The Remote Control Viewer's columns, left to right: `←` and `→` move the keys between them. */
export type RcViewerColumn = "sessions" | "turns" | "chat";
const COLUMNS: RcViewerColumn[] = ["sessions", "turns", "chat"];
/** The prompt editor's least width, where the sessions and the turns leave the chat more. */
const EDITOR_MIN = 50;

interface Props {
  /** The layout of the turns and the chat, beside the sessions column (`rcViewerLayout`). */
  layout: Layout;
  /** The sessions column's width (`rcViewerLayout`'s `aside`). */
  aside: number;
  /** The Remote Control Viewer is shown (its data is read only then). */
  visible: boolean;
  /** The view takes keys. */
  active: boolean;
  onTyping?: (typing: boolean) => void;
  /** Whether the prompt line has the keys: it takes them all, only the top bar's clicks still count. */
  onComposing?: (composing: boolean) => void;
  onModal?: (open: boolean) => void;
  /** A short message in the bottom row (the width after `<` or `>`). */
  notify: (text: string) => void;
  /** A session to select, once per `at`: as soon as the list has it. */
  request?: RcViewerSelect & { at: number };
  /**
   * Whether the view takes Tab and i itself (the chat column, where they give the prompt line the keys): the Remote Control Viewer's
   * app then leaves them alone.
   */
  onClaimKeys?: (claims: boolean) => void;
  /** Filled with how many sessions have a prompt written but not sent, which a restart would lose. */
  unsent?: UnsentDrafts;
  /** "Show it in Sessions": selects the session in the Remote Control Viewer's Sessions view (2). */
  onShowInSessions?: (s: SessionSummary) => void;
  /** Why that Sessions view does not list `s` (its filter or range), for that option; undefined when it does. */
  sessionsHides?: (s: SessionSummary, running: RunningSession | undefined) => string | undefined;
  /** The keys (`sessionKey`) of the sessions listed here, each time they change: Sessions' "Show it in Remote Control" asks them. */
  onListed?: (keys: ReadonlySet<string>) => void;
  /** The folder and config folder of the session selected, each time it changes: where 9 and Ctrl+N propose a new session. */
  onSelected?: (from: NewSessionFrom) => void;
  /** The Enter dialog's "Start a new session in this folder": at once in that folder and account. */
  onNewSession?: (from: NewSessionFrom & { dir: string }) => void;
}

/** The sessions of the accounts other than this one, among those found. */
const foreignDirs = (accounts: Account[]) => otherAccounts(accounts).map((a) => a.dir);

/** The id in a `sessionKey` (another account's carries its folder before a `|`). */
const idOfKey = (key: string) => key.slice(key.lastIndexOf("|") + 1);
const accountOfKey = (key: string) => (key.includes("|") ? key.slice(0, key.lastIndexOf("|")) : undefined);

const samePath = (a: string, b: string) => (process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));

/** Whether `s` is the session `request` asks for: a remote one by its id, one of this machine by an id of its chain in its config folder. */
export function matchesRequest(s: SessionSummary, request: RcViewerSelect): boolean {
  if (request.remote || s.remote) return Boolean(request.remote && s.remote && s.id === request.id);
  if (s.id !== request.id && !(s.continues ?? []).includes(request.id)) return false;
  return !request.configDir || samePath(s.account ?? claudeDir(), request.configDir);
}

/**
 * The marker of a session in the Remote Control Viewer's list: ⚠ waits (blinking on and off), ● works (blinking bright and dim) or is
 * idle, ◔ pending (both blinking on and off while it just finished, `fresh`), ∅ ended; ◈ for a remote one.
 */
function RcViewerMarker({ entry, fresh }: { entry: RcViewerEntry; fresh: boolean }) {
  const { state, session } = entry;
  if (state === "waiting") return <SessionMarker symbol="⚠" activity="waiting" />;
  if (state === "ended") return <Text dimColor>∅</Text>;
  const symbol = state === "pending" ? "◔" : session.remote ? "◈" : "●";
  return <SessionMarker symbol={symbol} activity={state === "busy" ? "busy" : "idle"} color={session.remote ? "cyan" : "green"} flash={resting(state) && fresh} />;
}

/**
 * The Remote Control Viewer (`cco rc-viewer`): the sessions that run or ran today (setting rcViewerRange), of every project and account and claude.ai
 * (setting remote API), grouped by what they need (waiting, working, pending, idle, ended); beside them the selected session's
 * turns and the chat of the selected turn, live. `←` and `→` move the keys between the three columns.
 */
export function RcViewerView({ layout: full, aside, visible, active, onTyping, onComposing, onModal, notify, request, onClaimKeys, unsent, onShowInSessions, sessionsHides, onListed, onSelected, onNewSession }: Props) {
  const focused = useFocused();
  const [column, setColumn] = useState<RcViewerColumn>("sessions");
  const accountState = useAccountState();
  const [accountColor] = useSetting("accountColor");
  const [remoteApi] = useSetting("remoteApi");
  const [remoteControl] = useSetting("remoteControl");
  const [accountAvatar] = useSetting("accountAvatar");
  const [mouse] = useSetting("mouse");
  // The prompt line keeps the keys (Alt+L, l outside the line): clicks and keys still work the lists and the chat.
  const [promptLock, setPromptLock] = useSetting("promptLock");
  // Whether the app gives this view the mouse; while the prompt editor is open it does not, and the chat beside it takes the wheel all the same.
  const inheritedMouse = useContext(MouseContext);
  const copy = useClipboard();
  const foreignKey = foreignDirs(accountState.accounts).join("\n");
  const foreign = useMemo(() => (foreignKey ? foreignKey.split("\n") : []), [foreignKey]);
  // The sessions of the range (today by default): a new day moves the read's start, at midnight; the rolling 24 hours read
  // since yesterday's midnight and `cutoff` drops the older ones on every tick.
  const [range] = useSetting("rcViewerRange");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TIMING.activityPoll);
    return () => clearInterval(timer);
  }, []);
  const day = dayOf(now);
  const readSince = useMemo(() => rcViewerReadSince(range, now), [day, range]);
  const cutoff = rcViewerCutoff(range, now);
  const inRange = range === "today" ? "today" : `in ${RC_VIEWER_RANGE_NAMES[range]}`;
  const { sessions: read, refresh } = useSessions(process.cwd(), visible, true, readSince, foreign);
  const running = useRunning(visible, foreign);
  const remote = useRemoteSessions(visible, remoteApi);
  // Sessions that run but were not read (no prompt yet, nothing written in the range) stand in with what their Claude Code tells.
  const seen = useRef<SeenStates>(new Map());
  const { entries, twins } = useMemo(() => {
    const named = withNames(read ?? [], running);
    const known = new Set(named.map(sessionKey));
    const standIns: SessionSummary[] = [];
    for (const [key, run] of running) {
      if (known.has(key) || !run.cwd) continue;
      const account = accountOfKey(key);
      const id = idOfKey(key);
      const dir = account ? inClaudeDir(account, () => projectDir(run.cwd!)) : projectDir(run.cwd);
      standIns.push(runningStandIn(id, run, join(dir, `${id}.jsonl`), account));
    }
    // Stand-ins too: one connected to claude.ai is its twin there, its prompts typed into its terminal.
    const { merged, twins } = mergeRemote([...named, ...standIns], remote.sessions, running);
    return { entries: rcViewerEntries(merged, running, sessionKey, seen.current, now, cutoff), twins };
  }, [read, remote.sessions, running, now, cutoff]);
  // Sessions' "Show it in Remote Control" can be chosen for the sessions listed here.
  const listedKeys = entries.map((e) => e.key).join("\n");
  useEffect(() => onListed?.(new Set(entries.map((e) => e.key))), [listedKeys]);
  // The entries whose folder is gone: their folder shows struck through, as in Sessions.
  const goneFolders = useMemo(() => new Set(entries.filter((e) => !e.session.remote && e.session.cwd && !existsSync(e.session.cwd)).map((e) => e.key)), [entries]);

  // Kept by key: the entries move between the groups as their sessions change.
  const [selectedKey, setSelectedKey] = useState<string>();
  const lastIndex = useRef(0);
  const found = selectedKey === undefined ? -1 : entries.findIndex((e) => e.key === selectedKey);
  const index = found >= 0 ? found : Math.min(lastIndex.current, Math.max(0, entries.length - 1));
  lastIndex.current = index;
  const entry = entries[index];
  // Locked while a session is selected; with none listed there is no prompt line, and the lock rests.
  const locked = promptLock && entry !== undefined;
  /** The keys to column `c`, unless the prompt line is locked: they stay there. */
  const toColumn = (c: RcViewerColumn) => {
    if (!locked) setColumn(c);
  };
  // A session asked for (Sessions, /cco:rc-viewer) is selected once the list has it, the keys in the sessions column.
  const answered = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!request || answered.current === request.at) return;
    const asked = entries.find((e) => matchesRequest(e.session, request));
    if (!asked) return;
    answered.current = request.at;
    setSelectedKey(asked.key);
    toColumn("sessions");
  }, [request, entries]);
  const select = (i: number) => {
    const next = entries[Math.max(0, Math.min(entries.length - 1, i))];
    if (next) setSelectedKey(next.key);
  };

  // Sessions that just finished blink until seen: selected while the Remote Control Viewer has the focus, or after a while.
  const [fresh, setFresh] = useState<FreshIdle>(new Map());
  const states = useRef<Map<string, RcViewerState>>(new Map());
  useEffect(() => {
    // Taken now: React runs the updater later, when states.current is already the new one.
    const before = states.current;
    const selected = entry?.key;
    const at = Date.now();
    setFresh((f) => updateFresh(f, before, entries, at, selected, focused, { long: TIMING.freshIdle, short: TIMING.freshSelected }));
    states.current = new Map(entries.map((e) => [e.key, e.state]));
  }, [entries]);
  useEffect(() => {
    const seen = entry && fresh.get(entry.key);
    if (!focused || !seen || seen.short) return;
    setFresh((f) => {
      const next = new Map(f);
      next.delete(entry.key);
      return next;
    });
  }, [entry?.key, focused, fresh]);
  const isFresh = (e: RcViewerEntry) => (fresh.get(e.key)?.until ?? 0) > now;

  // The selected session's turns: a local one from its transcript, a remote one from claude.ai.
  const session = entry?.session;
  // Where a new session starts by default (9, Ctrl+N): the selected one's folder and account; a remote one has none here.
  const selectedDir = session && !session.remote ? session.cwd : undefined;
  useEffect(() => {
    onSelected?.({ dir: selectedDir, account: session?.remote ? undefined : session?.account });
  }, [selectedDir, session?.account, session?.remote === undefined]);
  const local = useTranscript(session && !session.remote ? session.path : undefined);
  // A session of this machine connected to claude.ai (⇄): what it waits for is read there, and with steer remote on,
  // the prompt line sends there.
  const bridge = session && !session.remote && !session.account ? twins.get(session.id) : undefined;
  const remoteRead = useRemoteTranscript(session?.remote ? session.id : bridge?.id);
  // The 5-hour and 7-day windows at the right of the prompt line's bottom border (with the remote API setting): those of
  // the selected session's account, or of the one chosen in the list its badge opens (u), until Automatic is chosen again.
  const [pinned, setPinned] = useState<string>();
  const [usageMenu, setUsageMenu] = useState(false);
  const autoAccount = accountOfSession(session, accountState.accounts, accountState.current);
  const usageAccount = shownAccount(pinned, autoAccount, accountState.accounts);
  const quota = useQuota(usageAccount.account);
  const looks = { info: accountState, color: accountColor, avatar: accountAvatar };
  const badge = usageAccount.account && quota.reason !== "off" && quota.reason !== "none" ? usageBadge(usageAccount.account, looks, quota, usageAccount.pinned) : undefined;
  const usage = session ? { context: session.remote || bridge ? remoteRead.usage.context : undefined, limits: quota.limits, stale: quota.stale, ...(badge && { badge }) } : undefined;
  const transcript = session?.remote ? remoteRead : local;
  // What ↑ brings back at the prompt line: the session's prompts.
  const history = useMemo(() => promptHistory(transcript.turns), [transcript.turns]);
  const path = !session ? undefined : session.remote ? remotePath(session.id) : (local.file ?? session.path);
  const live = entry !== undefined && (entry.state === "busy" || entry.state === "waiting");
  // Claude works: as the session's state says, or, as in a viewer of one session, while its last turn is open (just
  // sent, before the state follows), so Esc in the prompt line stops it at once.
  const lastTurn = transcript.turns.at(-1);
  const claudeWorks = entry?.state === "busy" || (entry !== undefined && entry.state !== "ended" && lastTurn !== undefined && !lastTurn.done && !lastTurn.interrupted);

  // The prompt line below the chat writes to the selected session: typed into the Claude Code that runs one of this
  // machine, sent through claude.ai for a remote one. The chat column's Tab or i give it the keys, Tab (or Esc on an empty line) takes them back.
  const [composing, setComposing] = useState(false);
  const [composerRows, setComposerRows] = useState(3);
  const typingInComposer = composing && visible && column === "chat" && session !== undefined;
  // Each prompt sent from the line: the chat follows the newest turn again.
  const [sentPrompts, setSentPrompts] = useState(0);
  const localChannel = useLocalPrompt(session && !session.remote ? entry?.running : undefined, typingInComposer);
  const remoteId = session?.remote ? session.id : bridge && remoteControl ? bridge.id : undefined;
  const remoteChannel = useMemo((): PromptChannel | undefined => {
    if (!remoteId) return undefined;
    const readable = (p: Promise<void>) => p.catch((err) => Promise.reject(new Error(describeRemoteError(err))));
    return {
      blocked: remoteControl ? undefined : "steer remote is off (Settings of a viewer)",
      note: PEER_PROMPT_NOTE,
      // The prompt editor's images go along uploaded, as the app sends what is attached.
      send: (text, images) => readable((images?.length ? uploadFiles(images.map((i) => i.path)) : Promise.resolve([])).then((files) => sendPrompt(remoteId, text, undefined, files))),
      interrupt: () => readable(sendInterrupt(remoteId)),
      respond: (requestId, response) => readable(sendResponse(remoteId, requestId, response)),
    };
  }, [remoteId, remoteControl]);
  const pending = session?.remote ? (remoteRead.pending[0] ?? session.remote.pending) : bridge ? (remoteRead.pending[0] ?? bridge.remote?.pending) : undefined;
  // A session of this machine connected to claude.ai always gets its prompts typed in, never through claude.ai: Claude
  // Code takes a prompt sent through its API as another Claude session's message ("from unknown"), which Claude treats
  // with caution. Where keys do not reach it, the line says why. Stopping it and answering what it waits for still go
  // through claude.ai, so neither waiting nor a request blocks the line (a request takes the line's place).
  const notRunning = "not running: Enter continues it in a new window";
  const typedBlocked = pending ? undefined : !entry?.running ? notRunning : localChannel.blocked === WAITS_IN_TERMINAL ? undefined : localChannel.blocked;
  // An ended session of this machine continues from the Enter dialog.
  const channel: PromptChannel = remoteChannel && bridge
    ? { ...remoteChannel, send: localChannel.send, note: undefined, blocked: remoteChannel.blocked ?? typedBlocked }
    : (remoteChannel ?? (entry?.running ? localChannel : { ...localChannel, blocked: notRunning }));
  // What a waiting session of this machine asks, as its hooks recorded it: shown, answered in its terminal; a question
  // also in the line below the chat, its answer typed into its Claude Code.
  const asked = useLocalRequest(session && !session.remote ? session.id : undefined, path, entry?.state === "waiting" && !pending, session?.account, entry?.running?.since);
  const localQuestion = asked?.kind === "question" && channel.answerQuestion !== undefined && questionsOf(asked.input).length > 0 ? asked : undefined;
  // The terminal its Claude Code runs in: while Claude waits there (not through claude.ai), Enter in the prompt line
  // brings it to the front.
  const terminal = session && !session.remote && entry?.running ? terminalOf(entry.running, () => act("switch", entry), bridge !== undefined) : undefined;
  const canCompose = session !== undefined && (!channel.blocked || pending !== undefined || localQuestion !== undefined || (terminal?.waits === true && terminal.front !== undefined));
  // The chat and the lists leave the prompt line its rows.
  const layout = session ? shorter(full, composerRows) : full;

  // What the chat reports (its filter, its attachments) and the Remote Control Viewer's own dialog keep the app's keys off.
  const [chatTyping, setChatTyping] = useState(false);
  const [chatModal, setChatModal] = useState(false);
  const [choice, setChoice] = useState<Choice>();
  const [renaming, setRenaming] = useState<RcViewerEntry>();
  // e: the prompt editor for the selected session, over the whole window; what it hands over goes into the prompt line.
  const [editor, setEditor] = useState<{ entry: RcViewerEntry; at: number }>();
  const [handed, setHanded] = useState<HandedPrompt>();
  // Continuing a session in another account, and export and import, with their dialogs, as in Sessions; the import asks for the project.
  const flow = useAccountFlow({ layout: full, notify, onCopied: () => refresh() });
  const archive = useSessionArchive({ layout: full, viewerCwd: process.cwd(), notify, onImported: () => refresh() });
  const dialog = choice !== undefined || renaming !== undefined || usageMenu || editor !== undefined || flow.open || archive.open;
  useEffect(() => onTyping?.(chatTyping), [chatTyping]);
  useEffect(() => onComposing?.(typingInComposer), [typingInComposer]);
  useEffect(() => onModal?.(chatModal || dialog), [chatModal, dialog]);
  useEffect(() => onClaimKeys?.(column === "chat" && canCompose), [column, canCompose]);
  const compose = () => {
    setColumn("chat");
    setComposing(true);
  };
  // Locked (also at the start, or once a session is listed): the keys go to the prompt line at once.
  useEffect(() => {
    if (locked) compose();
  }, [locked]);
  const togglePromptLock = () => {
    setPromptLock(!promptLock);
    notify(promptLock ? "prompt line unlocked" : "prompt line locked: the keys stay in it");
  };
  // A double click on a session opens what Enter offers for it, also while the prompt line keeps the keys.
  const [isDoubleClick] = useState(() => doubleClicks());
  // Where the selected session's `/` commands come from, for the prompt line's and the editor's list.
  // A session of this machine connected to claude.ai (⇄) gets its prompts typed into its terminal, so its own list
  // counts there: claude.ai's leaves out what the app allows in a terminal only (`/exit`, `terminal_slash_commands`).
  const commandSource = !session ? undefined : session.remote ? { remoteId: session.id } : { transcript: path, cwd: session.cwd ?? process.cwd(), configDir: session.account ?? claudeDir() };
  const openEditor = () => {
    if (!entry) return notify("no session selected");
    if (channel.blocked) return notify(`e: ${channel.blocked}`);
    setEditor({ entry, at: Date.now() });
  };
  /**
   * The editor's prompt into the prompt line of its session: for one of this machine with the images' paths in the
   * text, for a remote one (another machine) with its placeholders, the images uploaded along when it is sent.
   */
  const handOver = (text: string, draft: PromptDraft) => {
    const target = editor?.entry;
    setEditor(undefined);
    if (!target) return;
    const remoteTarget = target.session.remote !== undefined;
    const inText = referenced(draft.text);
    setHanded({
      key: target.key,
      text: remoteTarget ? draft.text.trim() : text,
      images: remoteTarget ? draft.images.filter((i) => inText.has(i.n)) : [],
      at: Date.now(),
    });
    clearDraft(target.session.id);
    if (target.key !== entry?.key) return notify(`in the prompt line of ${truncate(sessionTitle(target.session), 30)}`);
    compose();
  };

  // Session viewers of the sessions listed, for the Enter dialog.
  const viewers = useSessionViewers(visible);
  const viewersFor = (s: SessionSummary) => viewersOf(viewers, s.remote ? { remoteId: s.id } : { ids: [s.id, ...(s.continues ?? [])], configDir: s.account ?? claudeDir() });
  const report = (done: string) => (p: Promise<void>) => p.then(() => notify(done), (err: Error) => notify(`not sent: ${err.message}`));
  /** The command that continues `e`'s session (a daemon's is attached to), or a remote one's address. */
  const commandOf = (e: RcViewerEntry) => {
    const s = e.session;
    if (s.remote) return remoteUrl(s.id);
    return attachCommand(e.running) ?? resumeCommand(s);
  };

  /** Where `e`'s session stands for renaming it: its transcript, the Claude Code it runs in, its session on claude.ai. */
  const renameSituationOf = (e: RcViewerEntry): RenameSituation => {
    const s = e.session;
    const twin = s.remote ? s : !s.account ? twins.get(s.id) : undefined;
    return {
      local: s.remote ? undefined : { path: e === entry ? (local.file ?? s.path) : s.path, id: s.id },
      running: e.running,
      remote: twin && { id: twin.id, connected: twin.remote?.connectionStatus === "connected" },
      control: remoteControl,
      dir: s.account,
    };
  };
  const rename = (e: RcViewerEntry, title: string) => {
    setRenaming(undefined);
    notify(`renaming: ${title}…`);
    void renameAnywhere(renameSituationOf(e), title).then(notify, (err: Error) => notify(`rename failed: ${err.message}`));
  };

  /** Enter on a session: what to do with it (`rcViewerOptions`), the usual choice for its state selected. */
  const start = (e: RcViewerEntry) => {
    const s = e.session;
    const dir = s.cwd ?? process.cwd();
    const { options, initial } = rcViewerOptions({
      state: e.state,
      remote: s.remote && { control: remoteControl, pending: s.remote.pending ?? (s.id === remoteId ? remoteRead.pending[0] : undefined) },
      running: e.running,
      bridge: e === entry && bridge ? { control: remoteControl, pending } : undefined,
      asked: e === entry && asked ? localRequestSummary(asked, 52) : undefined,
      localQuestion: e === entry && localQuestion ? (questionsOf(localQuestion.input)[0]?.question ?? "") : undefined,
      canSteer: !s.remote && !s.account && !(e === entry && bridge) && remoteApi && remoteControl,
      promptBlocked: s.remote ? undefined : channel.blocked,
      folderMissing: !s.remote && !existsSync(dir),
      terminal: detectTerminal() !== undefined,
      viewers: viewersFor(s).length,
      command: commandOf(e),
      rename: renamePlan(renameSituationOf(e)),
      accounts: otherAccounts(accountState.accounts).map((a) => a.email),
      foreign: s.account !== undefined,
      folder: tilde(dir),
      sessionsHidden: sessionsHides?.(s, e.running),
      newSession: { remoteControl },
    });
    const lines = s.remote
      ? [truncate(sessionTitle(s), 56), "remote: it runs on another machine, read from claude.ai"]
      : sessionHead(s, { accounts: accountState, accountColor }, { dir, gone: !existsSync(dir), state: e.running ? "active" : "inactive" });
    setChoice({
      title: "What to do with this session?",
      lines,
      options,
      initial,
      onChoose: (id: string) => {
        setChoice(undefined);
        act(id as RcViewerAction, e);
      },
    });
  };

  const act = (id: RcViewerAction, e: RcViewerEntry) => {
    const s = e.session;
    switch (id) {
      case "switch":
        if (!e.running) return;
        notify("looking for its tab…");
        return void switchToSession(e.running, s.title ? [s.title] : []).then(notify);
      case "answer":
      case "prompt":
        return compose();
      case "interrupt":
        return void report("interrupt sent")(channel.interrupt());
      case "steer":
        // A slash command for Claude Code, typed in like a prompt; once connected, claude.ai lists it and ⇄ shows.
        return void localChannel.send("/remote-control").then(
          () => notify("typed /remote-control: ⇄ shows once it is connected"),
          (err: Error) => notify(`not typed: ${err.message}`),
        );
      case "new":
        if (!s.remote && s.cwd) onNewSession?.({ dir: s.cwd, account: s.account });
        return;
      case "window":
        return notify(resumeInNewWindow(s.id, s.cwd ?? process.cwd(), truncate(sessionTitle(s), 30), "new", s.account));
      case "viewer": {
        const target: ViewerTarget = s.remote ? { remoteId: s.id } : { sessionId: s.id, cwd: s.cwd ?? process.cwd(), configDir: s.account };
        const opened = openSessionViewer(target, truncate(`${s.remote ? "◈ " : ""}${sessionTitle(s)}`, 30), viewerWindow());
        if (opened) return notify(opened);
        const command = viewerCommand(target);
        return void copy(command).then(() => notify(`no Windows Terminal, WezTerm or tmux: copied ${command}`), (err: Error) => notify(`copy failed: ${err.message}`));
      }
      case "viewer-front": {
        const last = viewersFor(s).filter((v) => v.window).at(-1);
        if (!last?.window) return notify("its viewers were not opened by cco: their window is unknown");
        return notify(focusSessionViewer(last.window) ? "its viewer is in front" : "no Windows Terminal, WezTerm or tmux");
      }
      case "rename":
        return setRenaming(e);
      case "account":
        return flow.askAccount(s, e.running, s.cwd ?? process.cwd());
      case "folder":
        return openInDefaultApp(s.cwd ?? process.cwd());
      case "export": {
        const dir = s.cwd ?? process.cwd();
        const head = sessionHead(s, { accounts: accountState, accountColor }, { dir, gone: !existsSync(dir), state: e.running ? "active" : "inactive" });
        return archive.askExport([s], head, e.running ? "A running session is exported as it stands now." : undefined);
      }
      case "import":
        return archive.askImport();
      case "sessions":
        return onShowInSessions?.(s);
      case "copy": {
        const command = commandOf(e);
        return void copy(command).then(() => notify(`copied: ${command}`), (err: Error) => notify(`copy failed: ${err.message}`));
      }
    }
  };

  // The window's title counts the sessions waiting for the user.
  const waiting = entries.filter((e) => e.state === "waiting").length;
  const working = entries.filter((e) => e.state === "busy").length;
  useTerminalTitle(waiting > 0 ? `⚠${waiting} cco rc-viewer` : "cco rc-viewer", working > 0 ? "working" : "idle");

  // < > and | change the width of the list of the column that has the keys: the sessions', or the turns'.
  const folds = useRef<Record<"sessions" | "turns", FoldState>>({ sessions: UNFOLDED, turns: UNFOLDED });
  const before = useRef<Partial<Record<"sessions" | "turns", ColumnWidth>>>({});
  const widthKey = (c: RcViewerColumn) => (c === "sessions" ? "rcViewerSessionsWidth" : "rcViewerTurnsWidth");
  for (const c of ["sessions", "turns"] as const) {
    const width = readSettings()[widthKey(c)];
    if (!isListFold(width)) before.current[c] = width;
  }
  const changeWidth = (how: (width: ListWidth, state: FoldState) => { width: ListWidth; state: FoldState }) => {
    const which = column === "sessions" ? "sessions" : "turns";
    const key = widthKey(which);
    const width = readSettings()[key];
    const next = how(width, folds.current[which]);
    folds.current = { ...folds.current, [which]: next.state };
    if (next.width !== width) updateSettings({ [key]: next.width });
    notify(`${which} width: ${next.width}`);
  };

  // u or a click on the usage: the list of the accounts whose windows it can show.
  const span = usageSpan(usage, full.columns);
  const openUsageMenu = () => {
    if (!remoteApi) return notify("the usage windows need the remote API setting");
    if (session) setUsageMenu(true);
  };
  // Where the chat starts: the sessions column, its border and the turns' list before it.
  const chatLeft = aside + (aside > 0 ? 2 : 0) + (layout.fold === "hidden" ? 0 : layout.listWidth);
  // The prompt editor lies over the sessions and the turns, below the top bar and above the prompt line, framed, its right
  // edge beside the border to the chat, which stays: the chat stays in sight (and its wheel scrolls it). In a narrow
  // window it takes at least `EDITOR_MIN` columns, over that border too.
  const editorColumns = Math.min(full.columns, Math.max(EDITOR_MIN, chatLeft));
  const chatMouse = useMemo(() => (editor ? (e: MouseEvent) => e.kind === "wheel" && e.x >= editorColumns : undefined), [editor !== undefined, editorColumns]);
  // A click puts the keys in the column under it, or in the prompt line at the bottom.
  useMouse((e) => {
    if (e.kind !== "click" || e.y < 1) return;
    // The usage at the right of the prompt line's bottom border: whose windows they are.
    if (span && badge && e.y === full.rows - 1 && e.x >= span.start && e.x < span.end) return openUsageMenu();
    if (session && e.y >= full.rows - composerRows) {
      if (canCompose) compose();
      return;
    }
    // Locked, the lists and the chat act on the click (select, scroll, copy) and the keys stay in the prompt line.
    if (locked) return;
    setComposing(false);
    setColumn(e.x < aside ? "sessions" : e.x < chatLeft ? "turns" : "chat");
  }, active && !dialog);

  useInput(
    (typed, key) => {
      // Alt with a letter does what the letter does, from every column and the prompt line, the keys staying where they
      // are: Alt+n, Alt+u, Alt+e here (the chat takes its own, Alt+t …). Others are left alone (the line types nothing).
      const alt = altKey(typed, key);
      if (typingInComposer && alt === undefined) return;
      const input = alt ?? typed;
      // Alt+L (l outside the prompt line): lock the prompt line, or unlock it.
      if (input === "l" && !key.ctrl) return togglePromptLock();
      if (alt === undefined) {
        // Space gives the prompt line the keys from every column; in the chat column Tab and i do too, as in a session viewer.
        if (input === " " && !key.ctrl && !key.meta) return void (canCompose && compose());
        if (column === "chat" && canCompose && (key.tab || input === "i")) return setComposing(true);
        // ← and → move between the columns; the sessions column folded away is skipped.
        if ((key.leftArrow || key.rightArrow) && !key.ctrl && !key.meta && !key.shift) {
          const shown = COLUMNS.filter((c) => (c !== "sessions" || aside > 0) && (c !== "turns" || layout.fold !== "hidden") && (c === "sessions" || aside < layout.columns));
          const at = Math.max(0, shown.indexOf(column));
          return setColumn(shown[Math.max(0, Math.min(shown.length - 1, at + (key.leftArrow ? -1 : 1)))]!);
        }
      }
      // u: whose usage windows the prompt line's border shows.
      if (input === "u" && !key.ctrl) return openUsageMenu();
      if (input === "e" && !key.ctrl) return openEditor();
      if (input === "<" || input === ">") return changeWidth((w, s) => stepFold(w, s, input === "<" ? -1 : 1));
      if (input === "|") return changeWidth((w, s) => toggleFold(w, s, before.current[column === "sessions" ? "sessions" : "turns"]));
      // n: the next session that waits for the user, the one waiting longest first (Ctrl+N, a new session, is the app's).
      if (input === "n" && !key.ctrl) {
        const next = nextWaiting(entries, index, isFresh);
        if (next === undefined) return notify("no session waits for you");
        select(next);
        // From the prompt line the keys stay there, which shows that session's draft.
        return typingInComposer ? undefined : setColumn("sessions");
      }
      if (column !== "sessions" || alt !== undefined) return;
      // Ctrl and Alt with ↑↓ Home End are the turns' and the answer's (the chat takes them from here too), Shift the
      // sessions' (below, from every column).
      if (isModifiedNav(key)) return;
      if (key.upArrow) return select(index - 1);
      if (key.downArrow) return select(index + 1);
      if (key.home || input === "g") return select(0);
      if (key.end || input === "G") return select(entries.length - 1);
      if (key.pageUp) return select(index - (layout.bodyHeight - 2));
      if (key.pageDown) return select(index + (layout.bodyHeight - 2));
      if (key.return && entry) return start(entry);
    },
    // Not while the chat's filter or a dialog of it (also one opened from here, Alt+o) takes the keys.
    { isActive: active && !dialog && !chatTyping && !chatModal },
  );
  // Shift with ↑↓ Home End selects the sessions from every column and the prompt line, as ↑↓ Home End in the list do;
  // the keys stay where they are (in the line, which shows that session's draft). Ctrl (the turns) and Alt (the answer)
  // are the chat's. Not while the chat's filter or a dialog of it takes the keys.
  useInput(
    (_input, key) => {
      if (!key.shift || key.ctrl || key.meta) return;
      if (key.upArrow || key.downArrow) select(index + (key.upArrow ? -1 : 1));
      else if (key.home) select(0);
      else if (key.end) select(entries.length - 1);
    },
    { isActive: active && !dialog && !chatTyping && !chatModal },
  );

  const withAccounts = foreign.length > 0;
  const barOf = (s: SessionSummary) => {
    const account = s.account ? accountState.accounts.find((a) => a.dir === s.account) : accountState.accounts.find((a) => a.dir === claudeDir());
    return account ? barColorOfAccount(account, accountState, accountColor) : "gray";
  };
  const sessionsFocused = focused && column === "sessions";
  const list = (
    <FocusContext.Provider value={sessionsFocused}>
      <List
        items={entries}
        selected={index}
        height={layout.bodyHeight}
        empty={`No session ${inRange}`}
        itemKey={(e) => e.key}
        group={(e) => (e.state === "ended" && range !== "today" ? `${RC_VIEWER_GROUPS.ended} · ${RC_VIEWER_RANGE_NAMES[range]}` : RC_VIEWER_GROUPS[e.state])}
        onPick={(i) => {
          select(i);
          toColumn("sessions");
        }}
        onClick={(i) => {
          const picked = entries[i];
          if (picked && isDoubleClick(i)) start(picked);
        }}
        lead={withAccounts ? (e) => <Text color={barOf(e.session)}>▌</Text> : undefined}
        render={(e, isSelected) => {
          // The age right-aligned in three columns at the row's end, so the ages stand one below the other; a pending
          // session shows there what it waits for: its wakeup's time, or "sh" for a background shell.
          const age = (e.state === "pending" ? pendingText(e, now) : formatAge(now - e.since)).padStart(3);
          // The folder first, cyan as in Sessions (struck through once it is gone), cut to 12 columns.
          const project = truncate(e.session.remote ? "claude.ai" : projectName(e.session), 12);
          const gone = goneFolders.has(e.key);
          // ⇄: answered here, through claude.ai (a remote session, or one of this machine connected there); dim while steer remote is off.
          const steerable = e.state !== "ended" && (e.session.remote !== undefined || (!e.session.account && twins.has(e.session.id)));
          const width = Math.max(4, aside - (withAccounts ? 1 : 0) - 2 - (steerable ? 2 : 0) - stringWidth(project) - 1 - 1 - age.length);
          const title = sessionTitle(e.session);
          // Only the title scrolls (marquee); the spaces after it put the age at the row's end.
          const fill = " ".repeat(Math.max(0, width - stringWidth(truncate(title, width))));
          return (
            <>
              <RcViewerMarker entry={e} fresh={isFresh(e)} />
              <Text> </Text>
              {steerable && (
                <Text color="cyan" dimColor={!remoteControl}>
                  {"⇄ "}
                </Text>
              )}
              {gone ? (
                <Text dimColor strikethrough>
                  {project}
                </Text>
              ) : (
                <Text color="cyan">{project}</Text>
              )}
              <Text> </Text>
              <EntryText text={title} width={width} selected={isSelected} active={sessionsFocused} />
              <Text>{fill}</Text>
              <Text dimColor={!isSelected}>{` ${age}`}</Text>
            </>
          );
        }}
      />
    </FocusContext.Provider>
  );
  const status = (
    <Text dimColor={!focused}>
      {waiting > 0 && <Text color="yellow">{`⚠ ${waiting} waiting · `}</Text>}
      {`${working} working · ${entries.length} ${inRange}`}
      {remote.error && <Text color="red">{` · claude.ai: ${remote.error}`}</Text>}
      {" · "}
    </Text>
  );
  const columnItem: FooterItem = { text: `←→ ${column}`, on: true, priority: 4 };
  // u (or a click on the usage) chooses whose windows show; the help line says so while one is chosen by hand.
  const usageItem: FooterItem = { text: "u usage", on: usageAccount.pinned, priority: 1 };
  // Alt+L (l outside the line) locks the prompt line; the help line says so while it is locked.
  const lockItem: FooterItem = { text: "Alt+l lock", on: promptLock, priority: 2 };
  // n has somewhere to go: a session waits, or one just finished.
  const attention = waiting > 0 || entries.some((e) => resting(e.state) && isFresh(e));
  // u opens the menu only with the remote API on and a session selected.
  const usageItems = badge && remoteApi && session ? [usageItem] : [];
  const sessionsFooter: FooterItem[] = [
    columnItem,
    ...(entries.length > 0 ? [{ text: "↑↓ session", priority: 4 }] : []),
    ...(entry ? [{ text: "↵ act on it", priority: 3 }] : []),
    ...(attention ? [{ text: "n next", priority: 4 }] : []),
    { text: "< > | width", priority: 1 },
    ...usageItems,
    lockItem,
    { text: "^N new session", priority: 2 },
    // The chat of the selected session, from here.
    ...(session
      ? [
          { text: "^↑↓ turn", priority: 1 },
          { text: "Alt↑↓ scroll", priority: 1 },
        ]
      : []),
  ];
  // The turns and the chat: the other lists' keys, last, so a narrow help line drops them first.
  const navItems: FooterItem[] = [
    ...(entries.length > 1 ? [{ text: "⇧↑↓ session", priority: 1 }] : []),
    { text: column === "chat" ? "^↑↓ turn" : "Alt↑↓ scroll", priority: 1 },
  ];
  // Typing in the prompt line, ← → n u type there: what still works from it (the line's own key line names Ctrl+↑↓ and the Alt letters).
  const lead: FooterItem[] = typingInComposer
    ? [lockItem, ...(entries.length > 1 ? [{ text: "⇧↑↓ session", priority: 1 }] : [])]
    : [columnItem, ...(attention ? [{ text: "n next", priority: 4 }] : []), ...usageItems, lockItem, ...navItems];

  return (
    <ScreenAsideContext.Provider
      value={{ node: list, width: aside, status, focused, footer: column === "sessions" ? sessionsFooter : undefined, lead }}
    >
      <Box flexDirection="column">
        <FocusContext.Provider value={focused && column !== "sessions" && !typingInComposer}>
          <MouseContext.Provider value={editor ? mouse && active : inheritedMouse}>
          <MouseFilterContext.Provider value={chatMouse}>
          <ChatView
            cwd={session?.cwd ?? process.cwd()}
            path={path}
            transcript={transcript}
            layout={layout}
            // A dialog of the chat opened from the sessions column (Alt+o) takes the keys there.
            active={active && !dialog && (column !== "sessions" || chatModal)}
            liveSession={live}
            onTyping={setChatTyping}
            onModal={setChatModal}
            previewKeys={column === "chat"}
            scrollOnly={typingInComposer}
            marks={false}
            modifierKeys={active && !dialog && column === "sessions"}
            followNow={sentPrompts}
          />
          </MouseFilterContext.Provider>
          </MouseContext.Provider>
        </FocusContext.Provider>
        {session && (
          <SessionComposer
            layout={full}
            channel={channel}
            title={`${session.remote ? "◈ " : ""}${sessionTitle(session)}`}
            working={claudeWorks}
            pending={pending}
            // A dialog opened from the line (Alt+o, Ctrl+F, Alt+e, Alt+u) takes the keys while open; then they are the line's again.
            focused={typingInComposer && active && !dialog && !chatTyping && !chatModal}
            onFocus={setComposing}
            notify={notify}
            onHeight={setComposerRows}
            draftKey={entry?.key}
            hint={["Space", "or a click:"]}
            asked={asked}
            terminal={terminal}
            commands={commandSource}
            usage={usage}
            history={history}
            unsent={unsent}
            handed={handed}
            navKeys={RC_VIEWER_NAV_KEYS}
            onSent={() => setSentPrompts((n) => n + 1)}
            locked={locked}
          />
        )}
      </Box>
      {usageMenu && (
        // The app takes the mouse from the view while a dialog is open; the list is chosen from with it all the same.
        <MouseContext.Provider value={mouse && active}>
        <UsageAccountMenu
          layout={full}
          bottom={full.rows - 1}
          right={span?.end ?? full.columns - 3}
          accounts={accountState.accounts}
          looks={looks}
          auto={autoAccount}
          pinned={usageAccount.pinned ? usageAccount.account?.dir : undefined}
          onChoose={(dir) => {
            setPinned(dir);
            setUsageMenu(false);
          }}
          onClose={() => setUsageMenu(false)}
        />
        </MouseContext.Provider>
      )}
      {choice && <ChoiceDialog key={choice.title} layout={full} choice={choice} onClose={() => setChoice(undefined)} />}
      {flow.element}
      {archive.element}
      {editor && (
        <Box position="absolute" top={1} left={0}>
          <PromptEditor
            key={editor.at}
            layout={{ ...layout, columns: editorColumns, rows: layout.rows - 1 }}
            screenTop={1}
            title={`Prompt for Claude Code · ${editor.entry.session.remote ? "◈ " : ""}${sessionTitle(editor.entry.session)}`}
            detail={
              editor.entry.session.remote
                ? "Into the prompt line (Enter sends); images uploaded."
                : "Into the prompt line (Enter sends); images as paths."
            }
            draftKey={editor.entry.session.id}
            commands={editor.entry === entry ? commandSource : undefined}
            active={active}
            onSubmit={handOver}
            onCancel={() => setEditor(undefined)}
          />
        </Box>
      )}
      {renaming && (
        <RenameDialog
          layout={full}
          lines={[truncate(`${renaming.session.remote ? "◈ " : ""}${sessionTitle(renaming.session)}`, 56)]}
          title={sessionTitle(renaming.session)}
          how={renamePlan(renameSituationOf(renaming)).detail}
          onSave={(title) => rename(renaming, title)}
          onCancel={() => setRenaming(undefined)}
        />
      )}
    </ScreenAsideContext.Provider>
  );
}
