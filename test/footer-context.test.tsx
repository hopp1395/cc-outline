import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Box } from "ink";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderInk } from "./helpers/ink.js";
import { newList, updateTodos } from "../src/todos.js";
import type { Turn } from "../src/transcript/parse.js";
import { ChatView } from "../src/tui/ChatView.js";
import { ChoiceDialog } from "../src/tui/ChoiceDialog.js";
import { fitFooter, markFooter, type Layout } from "../src/tui/layout.js";
import { TodoView } from "../src/tui/TodoView.js";
import type { Transcript } from "../src/tui/useTranscript.js";

// Wide, so the help line drops nothing for want of room: what is missing is missing on purpose.
const layout: Layout = { columns: 220, rows: 24, listWidth: 40, previewWidth: 177, bodyHeight: 20 };
const cwd = join(tmpdir(), "cco-footer-context-project");
const dirs: string[] = [];

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.CLAUDE_CONFIG_DIR;
  const dir = mkdtempSync(join(tmpdir(), "cco-footer-context-"));
  dirs.push(dir);
  process.env.CLAUDE_CONFIG_DIR = dir;
});
afterEach(() => {
  process.env.CLAUDE_CONFIG_DIR = saved;
});
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** The help line: the frame's last row with text. */
const helpLine = (frame: string) => frame.split("\n").filter((l) => l.trim()).at(-1) ?? "";

const turn = (id: string, prompt: string): Turn => ({ id, prompt, blocks: [{ kind: "text", text: `Answer ${id}` }], done: true, timestamp: new Date().toISOString() });
const transcript = (turns: Turn[]): Transcript => ({ turns, plans: [], agents: [], version: 1 });

describe("the help line names only what works where the keys are", () => {
  it("leaves i and q out while the keys are in a prompt line, and drops what does not fit as before", () => {
    const items = [{ text: "PgUp/Dn scroll" }, { text: "^F filter", priority: 2 }];
    expect(fitFooter(items, 80, false).map((i) => i.text)).toEqual(["PgUp/Dn scroll", "^F filter"]);
    expect(fitFooter(items, 80).map((i) => i.text)).toEqual(["PgUp/Dn scroll", "^F filter", "i info", "q quit"]);
    expect(fitFooter(items, 16, false).map((i) => i.text)).toEqual(["PgUp/Dn scroll"]);
  });

  it("offers ␣ mark only where the entry can be marked, unless it is marked", () => {
    expect(markFooter(false, 0, false)).toEqual([]);
    expect(markFooter(true, 1, false).map((i) => i.text)).toEqual(["␣ mark", "⇧↑↓ marked"]);
    expect(markFooter(false, 0).map((i) => i.text)).toEqual(["␣ mark"]);
  });

  it("names no turn keys in a chat without turns", async () => {
    const view = renderInk(<ChatView cwd={cwd} path="s.jsonl" transcript={transcript([])} layout={layout} active liveSession />, layout);
    await expect.poll(() => helpLine(view.frame())).toContain("f follow");
    const line = helpLine(view.frame());
    for (const gone of ["↑↓ turn", "↵ prompt", "c copy", "␣ mark", "view"]) expect(line).not.toContain(gone);
    view.unmount();
  });

  it("names the turn keys once there is a turn, and only what reaches the chat while the prompt line has the keys", async () => {
    const turns = [turn("a", "fix the parser")];
    const chat = (scrollOnly: boolean) => <ChatView cwd={cwd} path="s.jsonl" transcript={transcript(turns)} layout={layout} active liveSession scrollOnly={scrollOnly} />;
    const view = renderInk(chat(false), layout);
    await expect.poll(() => helpLine(view.frame())).toContain("↵ prompt");
    expect(helpLine(view.frame())).toContain("c copy");
    expect(helpLine(view.frame())).toContain("q quit");
    view.rerender(chat(true));
    await expect.poll(() => helpLine(view.frame())).not.toContain("↵ prompt");
    const line = helpLine(view.frame());
    expect(line).toContain("PgUp/Dn scroll");
    expect(line).toContain("^F filter");
    for (const gone of ["f follow", "t tools", "c copy", "i info", "q quit"]) expect(line).not.toContain(gone);
    view.unmount();
  });

  it("names no list keys in Todo without lists, and only a in an empty list", async () => {
    const empty = renderInk(<TodoView cwd={cwd} layout={layout} active busy={false} send={async () => "sent"} />, layout);
    await expect.poll(empty.frame).toContain("No to-do lists yet");
    for (const gone of ["↑↓ list", "↵ items", "m rename", "d delete", "␣ mark", "view"]) expect(helpLine(empty.frame())).not.toContain(gone);
    empty.unmount();

    updateTodos(cwd, () => [newList("Leer", [])]);
    const view = renderInk(<TodoView cwd={cwd} layout={layout} active busy={false} send={async () => "sent"} />, layout);
    await expect.poll(() => helpLine(view.frame())).toContain("m rename");
    await view.press("\r");
    await expect.poll(() => helpLine(view.frame())).toContain("a add");
    const line = helpLine(view.frame());
    for (const gone of ["↵ send", "␣ done", "m edit", "d delete", "J/K"]) expect(line).not.toContain(gone);
    view.unmount();
  });

  it("names in a choice only the keys that take something", async () => {
    const small: Layout = { columns: 80, rows: 20, listWidth: 30, previewWidth: 47, bodyHeight: 16 };
    const options = [
      { id: "a", label: "Option a", detail: "detail a" },
      { id: "b", label: "Option b", detail: "detail b", disabled: "not here" },
    ];
    const view = renderInk(
      <Box width={80} height={20}>
        <ChoiceDialog layout={small} choice={{ title: "Pick", lines: ["one"], options, initial: 0, onChoose: () => {} }} onClose={() => {}} />
      </Box>,
      small,
    );
    await expect.poll(view.frame).toContain("Esc cancel");
    expect(view.frame()).toContain("Enter ok");
    expect(view.frame()).toContain("1 take");
    expect(view.frame()).not.toContain("↑↓ choose");
    expect(view.frame()).not.toContain("1 2 take");
    view.unmount();
  });
});
