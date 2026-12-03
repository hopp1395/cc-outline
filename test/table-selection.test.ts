import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../src/render/markdown.js";
import { resolveSelection, type Selection } from "../src/tui/selection.js";

const strip = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, "");
const sel = (anchor: [number, number], focus: [number, number]): Selection => ({
  anchor: { line: anchor[0], col: anchor[1] },
  focus: { line: focus[0], col: focus[1] },
  from: 0,
});

// ┌──────────────┬─────────────┐
// │ Datei        │ Art         │
// ├──────────────┼─────────────┤
// │ src/render/  │ Tabellen-   │
// │ markdown.ts  │ Renderer    │
// ├──────────────┼─────────────┤
// │ a | b        │ zwei Wörter │
// └──────────────┴─────────────┘
const md = "| Datei | Art |\n|---|---|\n| `src/render/markdown.ts` | Tabellen-Renderer |\n| a \\| b | zwei Wörter |";
const table = renderMarkdown(md, 30);

describe("a drag that starts in a table cell", () => {
  it("draws the table assumed below", () => {
    expect(table.map(strip).slice(1, 7)).toEqual([
      "│ Datei        │ Art         │",
      "├──────────────┼─────────────┤",
      "│ src/render/  │ Tabellen-   │",
      "│ markdown.ts  │ Renderer    │",
      "├──────────────┼─────────────┤",
      "│ a | b        │ zwei Wörter │",
    ]);
  });

  it("copies the whole wrapped value, joined again, and highlights only the cell", () => {
    const r = resolveSelection(table, sel([3, 2], [4, 12]));
    expect(r.text).toBe("src/render/markdown.ts");
    expect(r.what).toBe("1 cell");
    expect([...r.cols.entries()]).toEqual([
      [3, [[2, 14]]],
      [4, [[2, 13]]],
    ]);
  });

  it("copies a part of a value like text, in either direction", () => {
    expect(resolveSelection(table, sel([3, 6], [4, 9])).text).toBe("render/markdown");
    expect(resolveSelection(table, sel([4, 9], [3, 6])).text).toBe("render/markdown");
    expect(resolveSelection(table, sel([3, 17], [4, 30])).text).toBe("Tabellen-Renderer");
  });

  it("joins lines broken at a space with one", () => {
    const words = "eins zwei drei vier fünf sechs";
    const lines = renderMarkdown(`| k | v |\n|---|---|\n| x | ${words} |`, 24);
    expect(lines.length).toBe(6);
    // From the value's first line to the last line of its row.
    expect(resolveSelection(lines, sel([3, 6], [lines.length - 2, 30])).text).toBe(words);
  });

  it("keeps a drag past the cell's right end and past the table in the cell", () => {
    // The focus on the cell's padding or the border on its right stays in the cell.
    expect(resolveSelection(table, sel([3, 1], [4, 14])).text).toBe("src/render/markdown.ts");
    // Below the table: up to the end of the cell in the last row the drag can reach.
    expect(resolveSelection([...table, "", "after"], sel([6, 2], [9, 2])).text).toBe("a | b");
  });

  it("takes whole cells once it reaches another one, as tab separated lines", () => {
    const r = resolveSelection(table, sel([1, 3], [4, 20]));
    expect(r.text).toBe("Datei\tArt\nsrc/render/markdown.ts\tTabellen-Renderer");
    expect(r.what).toBe("2×2 cells");
    // Every line of the rows, without the borders between the cells or the rows.
    const both = [
      [1, 15],
      [16, 29],
    ];
    expect(r.cols.get(1)).toEqual(both);
    expect(r.cols.get(4)).toEqual(both);
    expect(r.cols.has(2)).toBe(false);
  });

  it("goes up to the header when the drag leaves the table at the top", () => {
    const lines = ["before", "", ...table];
    const r = resolveSelection(lines, sel([8, 19], [0, 19]));
    expect(r.text).toBe("Art\nTabellen-Renderer\nzwei Wörter");
    expect(r.what).toBe("3×1 cells");
  });
});

describe("a drag that starts outside a table", () => {
  const lines = ["intro", ...table.map((l) => `│ ${l}`), "outro"];

  it("copies the rows it touches as a Markdown table with the header", () => {
    const r = resolveSelection(lines, sel([0, 0], [5, 4]));
    expect(r.text).toBe("intro\n| Datei | Art |\n| --- | --- |\n| src/render/markdown.ts | Tabellen-Renderer |");
    // The header and the row are shown as copied, the border below the header too, the top border not.
    const whole = [[2, 32]];
    for (const line of [2, 3, 4, 5]) expect(r.cols.get(line)).toEqual(whole);
    expect(r.cols.has(1)).toBe(false);
    expect(r.cols.has(6)).toBe(false);
  });

  it("puts the header above the rows it touches even if the drag starts below it", () => {
    const r = resolveSelection(lines, sel([7, 0], [9, 3]));
    expect(r.text).toBe("| Datei | Art |\n| --- | --- |\n| a \\| b | zwei Wörter |\noutr");
    expect(r.cols.get(2)).toEqual([[2, 32]]);
    // Rows that are not copied are not shown as such either.
    expect(r.cols.has(4)).toBe(false);
    expect(r.cols.has(6)).toBe(false);
  });

  it("treats a drag that starts on a border as one over lines", () => {
    const r = resolveSelection(lines, sel([4, 17], [9, 3]));
    expect(r.text).toContain("| Datei | Art |");
    expect(r.what).toBe("5 lines");
  });

  it("joins the wrapped lines of a header: value field", () => {
    const wide = "| ID | Status | Befund |\n|---|---|---|\n| AC-1 | PASSED | Abbruch während eines laufenden Werkzeugaufrufs hält die Antwort sofort an |";
    const records = renderMarkdown(wide, 30).map((l) => `> ${l}`);
    expect(records.map(strip).slice(0, 3)).toEqual(["> ID: AC-1", "> Status: PASSED", "> Befund: Abbruch während eines"]);
    const r = resolveSelection(records, sel([2, 10], [records.length - 1, 40]));
    expect(r.text).toBe("Abbruch während eines laufenden Werkzeugaufrufs hält die Antwort sofort an");
  });

  it("copies a drawing that only looks like a table as it is", () => {
    const drawn = ["┌───┐", "│ x │", "└───┘"];
    expect(resolveSelection(drawn, sel([1, 2], [2, 4])).text).toBe("x │\n└───┘");
  });
});
