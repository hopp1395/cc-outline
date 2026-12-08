import { describe, expect, it } from "vitest";
import { parseDiff } from "../src/git/diff.js";
import { renderDiff } from "../src/render/diff.js";
import { renderMarkdown } from "../src/render/markdown.js";
import { wrapRows } from "../src/render/wrapMap.js";
import { resolveSelection, type Selection } from "../src/tui/selection.js";
import { wrapLines } from "../src/tui/layout.js";

const strip = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, "");
const sel = (anchor: [number, number], focus: [number, number], from = 0): Selection => ({
  anchor: { line: anchor[0], col: anchor[1] },
  focus: { line: focus[0], col: focus[1] },
  from,
});
/** Everything from the first line's start to the last line's end. */
const all = (lines: string[], from = 0) => resolveSelection(lines, sel([0, 0], [lines.length - 1, Infinity], from));

describe("copying wrapped lines", () => {
  it("copies a paragraph as the line it was, not as its rows", () => {
    const text = "Der Viewer kopiert den Text so, wie er im Transkript steht, ohne die Umbrüche der Anzeige.";
    const lines = renderMarkdown(text, 30);
    expect(lines.length).toBeGreaterThan(2);
    const r = all(lines);
    expect(r.text).toBe(text);
    expect(r.what).toBe("1 line");
  });

  it("keeps the lines the text had and joins only the rows", () => {
    const md = "Erste Zeile, die so lang ist, dass sie umbricht.\n\nZweite Zeile, ebenfalls lang genug zum Umbrechen.";
    expect(all(renderMarkdown(md, 25)).text).toBe("Erste Zeile, die so lang ist, dass sie umbricht.\n\nZweite Zeile, ebenfalls lang genug zum Umbrechen.");
  });

  it("leaves out the indentation of a list item's rows and the prefix the view puts before them", () => {
    const md = "- ein Listenpunkt mit genug Text für mehrere Zeilen\n- kurz";
    const lines = renderMarkdown(md, 24).map((l) => `▌ ${l}`);
    expect(strip(lines[1])).toMatch(/^▌ {3,}\S/);
    const items = all(lines).text.split("\n");
    expect(items).toHaveLength(2);
    expect(items[0]).toMatch(/ein Listenpunkt mit genug Text für mehrere Zeilen$/);
  });

  it("joins a word broken inside without a space", () => {
    const word = "https://example.com/" + "a".repeat(40);
    expect(all(wrapRows(word, 20, { hard: true })).text).toBe(word);
  });

  it("starts and ends where the drag does", () => {
    const lines = wrapRows("alpha beta gamma delta epsilon", 12, { hard: true });
    expect(lines.map(strip)).toEqual(["alpha beta", "gamma delta", "epsilon"]);
    expect(resolveSelection(lines, sel([0, 6], [2, 2])).text).toBe("beta gamma delta eps");
  });

  it("does not join lines that only follow each other", () => {
    expect(all(["one two", "three four"]).text).toBe("one two\nthree four");
  });

  it("joins the rows of wrapLines behind their indentation", () => {
    const lines = wrapLines("eins zwei drei vier fünf sechs", 12, "    ");
    expect(lines.length).toBeGreaterThan(1);
    expect(all(lines).text).toBe("eins zwei drei vier fünf sechs");
  });

  it("copies a wrapped code line of a diff whole, spaces and all, without the gutter", () => {
    const code = "const message = format(value,     other) + suffix + another_long_identifier;";
    const diff = renderDiff(parseDiff(`@@ -0,0 +1 @@\n+${code}\n`), "a.ts", 40);
    const rows = diff.lines.slice(1);
    expect(rows.length).toBeGreaterThan(1);
    expect(all(rows, diff.gutterWidth).text).toBe(code);
  });
});
