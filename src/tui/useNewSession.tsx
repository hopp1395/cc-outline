import { existsSync, mkdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { useEffect, useState, type ReactNode } from "react";
import type { Account } from "../account.js";
import { pluginSteps } from "../accountSetup.js";
import { recentProjectFolders } from "../projects.js";
import { newSessionFolderOptions, newSessionFolders, OTHER_FOLDER, resolveFolder } from "../rcViewer/newSession.js";
import { claudeDir } from "../transcript/locate.js";
import { ChoiceDialog, type Choice } from "./ChoiceDialog.js";
import { ConfirmDialog, type Confirmation } from "./ConfirmDialog.js";
import { FolderDialog } from "./FolderDialog.js";
import { truncate, type Layout } from "./layout.js";
import { tilde } from "./sessionHead.js";
import { useAccountFlow } from "./useAccountFlow.js";
import { useAccountState } from "./useAccount.js";
import { useSetting } from "./useSetting.js";

const samePath = (a: string, b: string) => (process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));

/** Where a new session starts by default: the selected session's folder and config folder (undefined: the viewer's own). */
export interface NewSessionFrom {
  dir?: string;
  account?: string;
}

interface Options {
  layout: Layout;
  notify: (message: string) => void;
  /** A new session was started under `id` in the config folder `configDir`: the Remote Control Viewer selects it once it shows. */
  onStarted: (id: string, configDir: string) => void;
}

/**
 * Starting a new session from the Remote Control Viewer (9, Ctrl+N, and the Enter dialog's "Start a new session in this folder"):
 * which folder (the selected session's first, the projects worked in last, or one typed, created if missing), then which account (the
 * selected session's first; asked only where there are several), then a new Claude Code window, `--remote-control` with the setting
 * remoteControl on. `element` renders the dialogs; `open` is true while one of them or the start's progress is up.
 */
export function useNewSession({ layout, notify, onStarted }: Options) {
  const accountState = useAccountState();
  const [remoteControl] = useSetting("remoteControl");
  const flow = useAccountFlow({ layout, notify });
  const [choice, setChoice] = useState<Choice>();
  const [typing, setTyping] = useState<{ initial: string; account?: string }>();
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const how = `Claude Code starts in a new window${remoteControl ? ", connected to claude.ai" : ""}.`;

  /** The account of the config folder `dir` (the viewer's own without one), as found, else one made up from the folder. */
  const accountOf = (dir = claudeDir()): Account =>
    accountState.accounts.find((a) => samePath(a.dir, dir)) ?? { dir, file: join(dir, ".claude.json"), email: basename(dir) };

  const begin = (dir: string, account: Account) =>
    void flow.startNew(account, dir, { remoteControl, name: basename(dir) || dir, onStarted: (id) => onStarted(id, account.dir) });

  /** Which account, where there are several: `preferred`'s first (the selected session's), else the viewer's own. */
  const askAccount = (dir: string, preferred?: string) => {
    const accounts = accountState.accounts;
    if (accounts.length <= 1) return begin(dir, accountOf(accounts[0]?.dir));
    const initial = Math.max(0, accounts.findIndex((a) => samePath(a.dir, preferred ?? claudeDir())));
    setChoice({
      title: "Start it in which account?",
      lines: [truncate(`in ${tilde(dir)}`, 56), how],
      options: accounts.map((a) => ({
        id: a.dir,
        label: truncate(a.email, 56),
        detail: truncate(`${tilde(a.dir)}${samePath(a.dir, claudeDir()) ? " · this viewer's" : ""}${pluginSteps(a.dir).length ? " · gets the cco plugin" : ""}`, 56),
      })),
      initial,
      onChoose: (id) => {
        setChoice(undefined);
        begin(dir, accountOf(id));
      },
    });
  };

  /** A typed path: taken if it is a folder, created after asking if it does not exist; else why not. */
  const takeTyped = (text: string, account?: string): string | undefined => {
    const typed = resolveFolder(text);
    if ("error" in typed) return typed.error;
    setTyping(undefined);
    if (typed.exists) {
      askAccount(typed.dir, account);
      return undefined;
    }
    setConfirmation({
      title: "Create this folder?",
      lines: [truncate(tilde(typed.dir), 56), "It does not exist yet; the new session starts in it."],
      onConfirm: () => {
        try {
          mkdirSync(typed.dir, { recursive: true });
        } catch (err) {
          return notify(`not created: ${(err as Error).message}`);
        }
        askAccount(typed.dir, account);
      },
    });
    return undefined;
  };

  /** 9 or Ctrl+N: which folder, the one of `from` (the selected session) first. */
  const ask = (from: NewSessionFrom = {}) => {
    const folders = newSessionFolders(from.dir, recentProjectFolders(accountState.accounts.length ? accountState.accounts.map((a) => a.dir) : [claudeDir()]), existsSync);
    const typeOne = () => setTyping({ initial: from.dir ?? "", account: from.account });
    if (folders.length === 0) return typeOne();
    setChoice({
      title: "Start a new session where?",
      lines: [how],
      options: newSessionFolderOptions(folders, from.dir, (dir) => truncate(tilde(dir), 56)),
      initial: 0,
      onChoose: (id) => {
        setChoice(undefined);
        if (id === OTHER_FOLDER) return typeOne();
        askAccount(folders[Number(id)]!, from.account);
      },
    });
  };

  /** The Enter dialog's option: at once in the selected session's folder and account. */
  const startIn = (from: Required<Pick<NewSessionFrom, "dir">> & NewSessionFrom) => begin(from.dir, accountOf(from.account));

  const open = choice !== undefined || typing !== undefined || confirmation !== undefined || flow.open;
  const element: ReactNode = (
    <>
      {typing && (
        <FolderDialog
          layout={layout}
          title="Start a new session in which folder?"
          lines={["~ is the home folder; one that does not exist is created.", how]}
          initial={typing.initial}
          onSubmit={(text) => takeTyped(text, typing.account)}
          onCancel={() => setTyping(undefined)}
        />
      )}
      {choice && <ChoiceDialog key={choice.title} layout={layout} choice={choice} onClose={() => setChoice(undefined)} />}
      {confirmation && <ConfirmDialog layout={layout} confirmation={confirmation} onClose={() => setConfirmation(undefined)} />}
      {flow.element}
    </>
  );
  return { ask, startIn, open, element };
}

/** Renders the new session's dialogs inside the app's providers (the progress host) and reports whether one is open. */
export function NewSessionHost({
  layout,
  notify,
  onStarted,
  request,
  onOpen,
}: Options & {
  /** Asked for, once per `at`: the folder choice (`ask`), or at once in its folder (`direct`). */
  request?: NewSessionFrom & { at: number; direct?: boolean };
  onOpen: (open: boolean) => void;
}) {
  const newSession = useNewSession({ layout, notify, onStarted });
  useEffect(() => {
    if (!request) return;
    if (request.direct && request.dir) newSession.startIn({ ...request, dir: request.dir });
    else newSession.ask(request);
  }, [request?.at]);
  useEffect(() => {
    onOpen(newSession.open);
  }, [newSession.open]);
  return <>{newSession.element}</>;
}
