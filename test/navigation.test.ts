import type { Key } from "ink";
import { describe, expect, it } from "vitest";
import { altKey, handleNavigation, isModifiedNav, isViewKey, markKeys, orderedNav, sidewaysKey } from "../src/tui/layout.js";

const key = (k: Partial<Key>): Key => k as Key;

function run(input: string, k: Partial<Key>, reversed = false) {
  const calls: string[] = [];
  const nav = {
    ...orderedNav(reversed, {
      select: (d: number) => calls.push(`select ${d}`),
      first: () => calls.push("first"),
      last: () => calls.push("last"),
    }),
    scroll: {
      scroll: 0,
      max: 100,
      by: (d: number) => calls.push(`scroll ${d}`),
      set: (n: number) => calls.push(`set ${n}`),
    },
    page: 10,
  };
  const handled = handleNavigation(input, key(k), nav as never);
  return { handled, calls };
}

describe("handleNavigation", () => {
  it("switches entries with ↑↓, also on screen in a reversed list", () => {
    expect(run("", { upArrow: true }).calls).toEqual(["select -1"]);
    expect(run("", { downArrow: true }).calls).toEqual(["select 1"]);
    expect(run("", { upArrow: true }, true).calls).toEqual(["select 1"]);
  });

  it("scrolls the preview by page with PgUp/PgDn and by line with Alt+↑↓; Ctrl+↑↓ switch entries like ↑↓", () => {
    expect(run("", { pageUp: true }).calls).toEqual(["scroll -10"]);
    expect(run("", { pageDown: true }).calls).toEqual(["scroll 10"]);
    expect(run("", { meta: true, upArrow: true }).calls).toEqual(["scroll -1"]);
    expect(run("", { meta: true, downArrow: true }).calls).toEqual(["scroll 1"]);
    expect(run("", { ctrl: true, upArrow: true }).calls).toEqual(["select -1"]);
    expect(run("", { ctrl: true, downArrow: true }, true).calls).toEqual(["select -1"]);
  });

  it("swallows Shift+↑↓, which only jumps between marks", () => {
    expect(run("", { shift: true, upArrow: true })).toEqual({ handled: true, calls: [] });
  });

  it("leaves ←→, b and Space alone", () => {
    for (const [input, k] of [["", { leftArrow: true }], ["", { rightArrow: true }], ["b", {}], [" ", {}]] as const) {
      expect(run(input, k)).toEqual({ handled: false, calls: [] });
    }
  });

  it("goes to the first / last entry with Home/End, also with Ctrl or Shift, and g/G, to the top / bottom of the preview with Alt", () => {
    expect(run("", { home: true }).calls).toEqual(["first"]);
    expect(run("G", {}).calls).toEqual(["last"]);
    expect(run("", { home: true }, true).calls).toEqual(["last"]);
    expect(run("", { ctrl: true, end: true }).calls).toEqual(["last"]);
    expect(run("", { shift: true, home: true }).calls).toEqual(["first"]);
    expect(run("", { meta: true, end: true }).calls).toEqual(["set 100"]);
    expect(run("", { meta: true, home: true }).calls).toEqual(["set 0"]);
  });
});

describe("the modifiers of the lists", () => {
  it("scroll sideways with Alt+←→ only", () => {
    expect(sidewaysKey(key({ meta: true, leftArrow: true }))).toBe(-1);
    expect(sidewaysKey(key({ meta: true, rightArrow: true }))).toBe(1);
    expect(sidewaysKey(key({ ctrl: true, rightArrow: true }))).toBeUndefined();
    expect(sidewaysKey(key({ rightArrow: true }))).toBeUndefined();
  });

  it("tell a prompt line which keys move through the sessions, turns and the answer", () => {
    for (const k of [{ shift: true, upArrow: true }, { ctrl: true, end: true }, { meta: true, downArrow: true }, { meta: true, leftArrow: true }, { shift: true, home: true }]) {
      expect(isModifiedNav(key(k))).toBe(true);
    }
    for (const k of [{ upArrow: true }, { home: true }, { ctrl: true, leftArrow: true }, { shift: true, rightArrow: true }]) {
      expect(isModifiedNav(key(k))).toBe(false);
    }
  });
});

describe("markKeys", () => {
  it("marks with Space and jumps between marks with Shift+↑↓", () => {
    expect(markKeys(" ", key({}))).toBe("toggle");
    expect(markKeys("", key({ shift: true, upArrow: true }))).toBe(-1);
    expect(markKeys("", key({ shift: true, downArrow: true }))).toBe(1);
    expect(markKeys("", key({ shift: true, leftArrow: true }))).toBeUndefined();
    expect(markKeys("", key({ upArrow: true }))).toBeUndefined();
  });
});

describe("Alt with a view's key", () => {
  it("is the letter or digit, for the view it belongs to", () => {
    expect(altKey("t", key({ meta: true }))).toBe("t");
    expect(altKey("A", key({ meta: true, shift: true }))).toBe("A");
    expect(altKey("1", key({ meta: true }))).toBe("1");
    expect(altKey("t", key({}))).toBeUndefined();
    expect(altKey("f", key({ meta: true, ctrl: true }))).toBeUndefined();
    expect(altKey("", key({ meta: true, escape: true }))).toBeUndefined();
  });

  it("is left to the views by a prompt line, with Ctrl+F", () => {
    expect(isViewKey("t", key({ meta: true }))).toBe(true);
    expect(isViewKey("f", key({ ctrl: true }))).toBe(true);
    expect(isViewKey("t", key({}))).toBe(false);
    expect(isViewKey("j", key({ ctrl: true }))).toBe(false);
  });
});
