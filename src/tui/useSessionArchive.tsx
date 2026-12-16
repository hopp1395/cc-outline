import { existsSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { useState } from "react";
import { archiveFolders, downloadsDir, EXPORT_NAME, exportSessions, freeName, importArchive, importSummary, newestExport, readExportOptions, saveExportOptions, type ExportProgress, type ExportResult, type ImportResult } from "../export/archive.js";
import { EXPORT_FORMATS, type ExportOptions } from "../export/session.js";
import { knownProjectFolders } from "../projects.js";
import type { SessionSummary } from "../transcript/sessions.js";
import { ChoiceDialog, type Choice } from "./ChoiceDialog.js";
import { ExportDialog } from "./ExportDialog.js";
import { ImportDialog } from "./ImportDialog.js";
import { truncate, type Layout } from "./layout.js";
import { useProgress, type Progress } from "./ProgressDialog.js";
import type { ChoiceOption } from "./resumeChoice.js";
import { plural, sessionTitle, tilde } from "./sessionHead.js";

/** How many project folders the import's choice offers: one digit each. */
const MAX_FOLDERS = 9;

const samePath = (a: string, b: string) => (process.platform === "win32" ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));

/**
 * The folders an import into a viewer without a project (the Remote Control Viewer) offers: those the archive's sessions ran in
 * first (gone ones can't be chosen), then the projects worked in last, at most `MAX_FOLDERS`.
 */
export function importFolderOptions(fromArchive: string[], known: string[], exists: (dir: string) => boolean = existsSync): ChoiceOption[] {
  const folders = [...fromArchive];
  for (const dir of known) if (!folders.some((f) => samePath(f, dir))) folders.push(dir);
  return folders.slice(0, MAX_FOLDERS).map((dir, i) => ({
    id: String(i),
    label: truncate(tilde(dir), 56),
    detail: fromArchive.some((f) => samePath(f, dir)) ? "where its sessions ran" : basename(dir),
    disabled: exists(dir) ? undefined : "this folder is not on this machine",
  }));
}

/** The export's progress dialog: the step of the session being exported; the archive, or why it failed. */
export function exportProgress(count: number, state: { progress?: ExportProgress; title?: string } | { result: ExportResult } | { error: Error }): Progress {
  const title = `Export ${plural(count, "session")}`;
  if ("result" in state)
    return { title, status: "done", text: `Exported ${plural(state.result.sessions, "session")}`, lines: [basename(state.result.file), `in ${tilde(dirname(state.result.file))}`] };
  if ("error" in state) return { title, status: "failed", text: "Nothing was written", lines: [state.error.message] };
  const { progress: p, title: session } = state;
  if (!p) return { title, status: "running", text: "Exporting" };
  const steps: string[] = ["reading", ...EXPORT_FORMATS];
  return {
    title,
    status: "running",
    text: "Exporting",
    step: { label: p.step, at: steps.indexOf(p.step) + 1, of: steps.length },
    detail: p.sessions > 1 ? `session ${p.session} of ${p.sessions}${session ? `: ${session}` : ""}` : session,
  };
}

interface Options {
  layout: Layout;
  /** The folder paths in an export are shown relative to (the viewer's project, or the session's own). */
  viewerCwd: string;
  /** The project folder imported sessions go to; undefined: the import asks (the Remote Control Viewer belongs to no project). */
  into?: string;
  notify: (message: string) => void;
  /** Sessions were imported into `cwd`: the first of them is selected, the list read again. */
  onImported?: (result: ImportResult, cwd: string) => void;
}

/**
 * Exporting sessions into a zip archive and importing the sessions of one, with their dialogs and their run in the app's progress
 * dialog: Sessions and the Remote Control Viewer share them.
 */
export function useSessionArchive({ layout, viewerCwd, into, notify, onImported }: Options) {
  // Export: the sessions to export, while the form is open; import: its dialog, then where to (without `into`); then the run of either.
  const [exporting, setExporting] = useState<{ sessions: SessionSummary[]; opts: ExportOptions; lines: string[]; warning?: string }>();
  const [importFrom, setImportFrom] = useState<string>();
  const [target, setTarget] = useState<Choice>();
  const [run, setRun] = useState<Progress>();
  useProgress(
    run && {
      ...run,
      onClose: () => {
        setRun(undefined);
        run.onClose?.();
      },
    },
  );

  /** The lines of the export's form: `head` (the session, or how many), and the archive it writes. */
  const exportLines = (head: string[]) => {
    const file = freeName(downloadsDir(), EXPORT_NAME);
    const dir = tilde(dirname(file));
    return [
      ...head,
      "",
      `to ${basename(file)}`,
      // The end of the folder's path names it best.
      dir.length > 53 ? `in …${dir.slice(-52)}` : `in ${dir}`,
    ];
  };
  const runExport = (targets: SessionSummary[], opts: ExportOptions) => {
    saveExportOptions(opts);
    setExporting(undefined);
    const count = targets.length;
    setRun(exportProgress(count, {}));
    exportSessions(targets, opts, {
      viewerCwd,
      onProgress: (p) => setRun(exportProgress(count, { progress: p, title: truncate(sessionTitle(targets[p.session - 1]!), 40) })),
    }).then(
      (result) => setRun(exportProgress(count, { result })),
      (error: Error) => setRun(exportProgress(count, { error })),
    );
  };
  const runImport = (file: string, cwd: string) => {
    setRun({ title: "Import", status: "running", text: "Importing", detail: tilde(file) });
    // A moment for the dialog to show; the import itself runs at once.
    setTimeout(() => {
      try {
        const result = importArchive(file, cwd);
        const lines = [
          ...result.imported.map((s) => `  ✓ ${s.title}${s.from ? ` (new id ${s.id.slice(0, 8)})` : ""}`),
          ...result.skipped.map((s) => `  – ${s.title}: ${s.reason}`),
        ].slice(0, 8);
        const summary = importSummary(result);
        setRun({ title: "Import", status: "done", text: summary[0]!.toUpperCase() + summary.slice(1), lines: [`into ${tilde(cwd)}`, ...lines] });
        onImported?.(result, cwd);
      } catch (err) {
        setRun({ title: "Import", status: "failed", text: "Nothing was imported", lines: [(err as Error).message] });
      }
    }, 50);
  };
  /** The archive chosen: into the viewer's project, or into the folder chosen from those the archive and the projects offer. */
  const chooseTarget = (file: string) => {
    setImportFrom(undefined);
    if (into !== undefined) return runImport(file, into);
    const fromArchive = archiveFolders(file);
    const folders = [...fromArchive];
    for (const dir of knownProjectFolders()) if (!folders.some((f) => samePath(f, dir))) folders.push(dir);
    const options = importFolderOptions(fromArchive, folders.slice(fromArchive.length));
    if (options.length === 0) return notify("no project folder to import into: start Claude Code in one first");
    setTarget({
      title: "Import into which project?",
      lines: [truncate(basename(file), 56), "Its paths are rewritten for the folder chosen."],
      options,
      initial: Math.max(0, options.findIndex((o) => !o.disabled)),
      onChoose: (id) => {
        setTarget(undefined);
        runImport(file, folders[Number(id)]!);
      },
    });
  };

  return {
    /** A dialog of the export or the import is open: the view leaves the keys to it. */
    open: exporting !== undefined || importFrom !== undefined || target !== undefined || run !== undefined,
    /** The form for exporting `sessions`, headed by `head`; `warning` above its options. */
    askExport: (sessions: SessionSummary[], head: string[], warning?: string) => setExporting({ sessions, opts: readExportOptions(), lines: exportLines(head), warning }),
    /** The import dialog, with the newest export in the downloads folder proposed. */
    askImport: () => setImportFrom(newestExport() ?? ""),
    element: (
      <>
        {exporting && (
          <ExportDialog
            layout={layout}
            lines={exporting.lines}
            warning={exporting.warning}
            initial={exporting.opts}
            onExport={(opts) => runExport(exporting.sessions, opts)}
            onClose={() => setExporting(undefined)}
          />
        )}
        {importFrom !== undefined && (
          <ImportDialog layout={layout} initial={importFrom} into={into !== undefined ? tilde(into) : "a project you choose next"} onImport={chooseTarget} onClose={() => setImportFrom(undefined)} />
        )}
        {target && <ChoiceDialog key={target.title} layout={layout} choice={target} onClose={() => setTarget(undefined)} />}
      </>
    ),
  };
}
