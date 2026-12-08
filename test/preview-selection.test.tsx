import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { renderInk } from "./helpers/ink.js";
import { AreaContext } from "../src/tui/layout.js";
import { MouseContext } from "../src/tui/mouse.js";
import { CopySelectionContext, Preview } from "../src/tui/Preview.js";
import { clipboard } from "../src/tui/useClipboard.js";
import { renderMarkdown } from "../src/render/markdown.js";

const copied: string[] = [];
const real = { ...clipboard };
beforeAll(() => {
  clipboard.copy = async (text: string) => {
    copied.push(text);
  };
});
afterAll(() => {
  Object.assign(clipboard, real);
});

const wait = () => new Promise((r) => setTimeout(r, 50));

beforeEach(() => {
  copied.length = 0;
});

/** A preview at column 20, row 2 of the terminal, as if a list were left of it, and a way to send it mouse reports. */
async function mount(header: string[], lines: string[]) {
  const app = renderInk(
    <MouseContext.Provider value={true}>
      <AreaContext.Provider value={{ x: 20, y: 2, width: 30, height: 6 }}>
        <Preview header={header} lines={lines} scroll={0} width={30} height={6} />
      </AreaContext.Provider>
    </MouseContext.Provider>,
    { columns: 60, rows: 10 },
  );
  await wait();
  const send = async (...inputs: string[]) => {
    for (const input of inputs) {
      await app.press(input);
      await wait();
    }
  };
  const out = {
    get frame() {
      return app.frame();
    },
    get raw() {
      return app.raw();
    },
  };
  return { out, send, app };
}

it("selects text in the preview with a drag, highlights it and copies it", async () => {
  const { out, send, app } = await mount(["Header", "──"], ["first line", "second line here", "", "fourth line"]);
  // SGR reports are one-based: press on "line" of the first line (row 4 = body row 0), drag to "fourth".
  await send("\u001b[<0;27;5M", "\u001b[<32;25;7M", "\u001b[<32;26;8M", "\u001b[<0;26;8m");
  expect(copied).toEqual(["line\nsecond line here\n\nfourth"]);
  expect(out.raw).toContain("\u001b[7mline\u001b[27m");
  expect(out.frame).toContain("copied 4 lines");
  // A click elsewhere drops the selection.
  await send("\u001b[<0;22;5M\u001b[<0;22;5m");
  expect(out.raw).not.toContain("\u001b[7m");
  // So does the right button, wherever it is pressed.
  await send("\u001b[<0;27;5M", "\u001b[<32;29;5M", "\u001b[<0;29;5m");
  expect(out.raw).toContain("\u001b[7mlin\u001b[27m");
  await send("\u001b[<2;5;1M");
  expect(out.raw).not.toContain("\u001b[7m");
  expect(copied).toEqual(["line\nsecond line here\n\nfourth", "lin"]);
  app.unmount();
});

it("selects the prompt in the header without its marker, indentation and rule", async () => {
  const { out, send, app } = await mount(["❯ fix the wrapped", "  prompt text", "─".repeat(30)], ["answer"]);
  // From "fix" (row 3, column 23) down past the rule into the body: the selection stays in the header.
  await send("\u001b[<0;23;3M", "\u001b[<32;25;4M", "\u001b[<32;40;7M", "\u001b[<0;40;7m");
  expect(copied).toEqual(["fix the wrapped\nprompt text"]);
  expect(out.raw).toContain("\u001b[7mfix the wrapped\u001b[27m");
  app.unmount();
});

it("hands its selection to Ctrl+C while it has one", async () => {
  const key: { current?: () => boolean } = {};
  const app = renderInk(
    <CopySelectionContext.Provider value={key}>
      <MouseContext.Provider value={true}>
        <AreaContext.Provider value={{ x: 20, y: 2, width: 30, height: 6 }}>
          <Preview header={[]} lines={["first line"]} scroll={0} width={30} height={6} />
        </AreaContext.Provider>
      </MouseContext.Provider>
    </CopySelectionContext.Provider>,
    { columns: 60, rows: 10 },
  );
  await wait();
  expect(key.current).toBeUndefined();
  for (const input of ["\u001b[<0;21;3M", "\u001b[<32;25;3M", "\u001b[<0;25;3m"]) await app.press(input);
  await wait();
  expect(copied).toEqual(["first"]);
  expect(key.current?.()).toBe(true);
  await wait();
  expect(copied).toEqual(["first", "first"]);
  // The right button drops the selection, and with it the copy.
  await app.press("\u001b[<2;5;1M");
  await wait();
  expect(key.current).toBeUndefined();
  app.unmount();
});

it("hands a click on a mark (header or body) to onMark and one on a plain body line to onLineClick", async () => {
  const marks: unknown[] = [];
  const clicked: number[] = [];
  const app = renderInk(
    <MouseContext.Provider value={true}>
      <AreaContext.Provider value={{ x: 20, y: 2, width: 30, height: 6 }}>
        <Preview
          header={["❯ see [Image #2]", "──"]}
          lines={["plain line", "shot [▣ 3] here"]}
          scroll={0}
          width={30}
          height={6}
          onMark={(m) => marks.push(m)}
          onLineClick={(i) => clicked.push(i)}
        />
      </AreaContext.Provider>
    </MouseContext.Provider>,
    { columns: 60, rows: 10 },
  );
  await wait();
  const click = async (col: number, row: number) => {
    await app.press(`\u001b[<0;${col};${row}M`);
    await wait();
    await app.press(`\u001b[<0;${col};${row}m`);
    await wait();
  };
  // Row 3 is the header's first line ("[Image #2]" from column 7 of the preview, 28 on the terminal).
  await click(29, 3);
  // Row 5 is "plain line", row 6 "shot [▣ 3] here" with the mark from column 6.
  await click(23, 5);
  await click(28, 6);
  expect(marks).toEqual([
    { kind: "pasted", n: 2 },
    { kind: "image", n: 3 },
  ]);
  expect(clicked).toEqual([0]);
  app.unmount();
});

it("copies table cells instead of the table's lines", async () => {
  const lines = renderMarkdown("| k | v |\n|---|---|\n| one | two |", 28);
  const { out, send, app } = await mount([], lines);
  // From "k" (body row 1, column 2) to "two" (body row 3, column 9): both rows, both columns.
  await send("\u001b[<0;23;4M", "\u001b[<32;30;6M", "\u001b[<0;30;6m");
  expect(copied).toEqual(["k\tv\none\ttwo"]);
  expect(out.frame).toContain("copied 2×2 cells");
  expect(out.raw).toContain("\u001b[7m k   \u001b[27m");
  // Within one cell, only its text.
  await send("\u001b[<0;23;6M", "\u001b[<32;25;6M", "\u001b[<0;25;6m");
  expect(copied.at(-1)).toBe("one");
  expect(out.frame).toContain("copied 1 cell");
  app.unmount();
});

it("copies an unwrapped line past the right edge to its end when the drag reaches the edge", async () => {
  const long = "a line without wrap that runs on past the right edge of the preview";
  const { send, app } = await mount([], [long, "next"]);
  // From the line's start (row 3, column 21) to the preview's last column (50), and past it.
  await send("\u001b[<0;21;3M", "\u001b[<32;50;3M", "\u001b[<0;50;3m");
  expect(copied).toEqual([long]);
  await send("\u001b[<0;21;3M", "\u001b[<32;58;3M", "\u001b[<0;58;3m");
  expect(copied.at(-1)).toBe(long);
  // Short of the edge, only what the drag covers.
  await send("\u001b[<0;21;3M", "\u001b[<32;26;3M", "\u001b[<0;26;3m");
  expect(copied.at(-1)).toBe("a line");
  app.unmount();
});
