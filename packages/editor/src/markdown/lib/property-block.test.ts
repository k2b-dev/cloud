import { describe, expect, test } from "bun:test";
import { extractDataBlocks, extractNamedBlocks, extractNamedDataProperties, isNamedBlockHandle } from "./named-blocks";
import {
  applyTextChanges,
  changeProperty,
  hideProperties,
  noteBody,
  PROPERTY_BLOCK_NAME,
  propertyBlockEnd,
  propertyStep,
  raiseProperties,
  readProperties,
  settleProperties,
  strayPropertiesEnd,
  writtenProperty,
  writtenValue,
} from "./property-block";

const BODY = "# Trip\n\nText\n";
const set = (text: string, key: string, value: string | number | boolean | null) =>
  applyTextChanges(text, changeProperty(text, key, writtenValue(value)));
const settle = (text: string, own: Record<string, string>) => applyTextChanges(text, settleProperties(text, new Map(Object.entries(own))));
const block = (...lines: string[]) => `@_properties\n:::data\n${lines.map((line) => `${line}\n`).join("")}:::\n`;

describe("the block of a note's properties", () => {
  test("comes with the first value, holds keys and values only, and goes with the last value", () => {
    const one = set(BODY, "status", "open");
    expect(one).toBe(`@_properties\n:::data\nstatus: open\n:::\n${BODY}`);
    const two = set(one, "due", "2027-01-15");
    expect(two).toBe(`${block("status: open", "due: 2027-01-15")}${BODY}`);
    expect(readProperties(two)).toEqual([
      { key: "status", value: "open" },
      { key: "due", value: "2027-01-15" },
    ]);
    expect(set(two, "status", "done")).toBe(`${block("status: done", "due: 2027-01-15")}${BODY}`);
    expect(set(set(two, "status", null), "due", null)).toBe(BODY);
    expect(changeProperty(BODY, "status", "")).toEqual([]);
    expect(changeProperty(two, "status", "open")).toEqual([]);
  });

  test("no data block of a person can have its name", () => {
    expect(isNamedBlockHandle(`@${PROPERTY_BLOCK_NAME}`)).toBeNull();
    const text = `${block("status: open")}# Trip\n\n@details\n:::data\nstatus: old\n:::\n\n:::data\na: 1\n:::\n`;
    expect(extractNamedBlocks(text).map(({ name }) => name)).toEqual(["details"]);
    expect(extractDataBlocks(text).map(({ name }) => name)).toEqual(["details", null]);
    expect(extractNamedDataProperties(text).properties).toEqual({ details: { status: "old" } });
  });

  test("only the top of the text is its place, and only a whole block is one", () => {
    for (const text of [
      `\n${block("status: open")}`,
      `# Trip\n${block("status: open")}`,
      "@_properties\n:::data\nstatus: open\n",
      "@_properties\nstatus: open\n:::\n",
      "@properties\n:::data\nstatus: open\n:::\n",
      "",
    ]) {
      expect(propertyBlockEnd(text)).toBe(0);
      expect(noteBody(text)).toBe(text);
      expect(hideProperties(text)).toBe(text);
    }
  });

  test("hides its text and keeps every line and offset", () => {
    const text = `${block("status: #open")}${BODY}`;
    const hidden = hideProperties(text);
    expect(hidden).toHaveLength(text.length);
    expect(hidden.split("\n").slice(0, 4).join("").trim()).toBe("");
    expect(hidden.indexOf("# Trip")).toBe(text.indexOf("# Trip"));
    expect(noteBody(text)).toBe(BODY);
  });

  test("keeps texts that look like something else", () => {
    for (const value of ["true", "12", "1.50", '"quoted"', "'single'", "[list]", "@home", "a: b", "- item", "{x}", "  padded "]) {
      const text = set(BODY, "status", value);
      expect(readProperties(text)).toEqual([{ key: "status", value: value.trim() }]);
      expect(noteBody(text)).toBe(BODY);
    }
    expect(readProperties(set(BODY, "status", ":::\nnext"))).toEqual([{ key: "status", value: "::: next" }]);
    for (const value of [12, -1.5, true, false]) expect(readProperties(set(BODY, "status", value))).toEqual([{ key: "status", value }]);
  });

  test("reads what a person wrote in Markdown", () => {
    const text = "@_properties \r\n:::data\r\nstatus : open\r\ntags:\r\n  - a\r\n  - b\r\nempty:\r\nbroken: [x\r\n:::\r\n# Trip";
    expect(readProperties(text)).toEqual([
      { key: "status", value: "open" },
      { key: "tags", value: "a, b" },
      { key: "broken", value: "[x" },
    ]);
    expect(noteBody(text)).toBe("# Trip");
    expect(readProperties(set(text, "tags", "c"))[1]).toEqual({ key: "tags", value: "c" });
  });
});

describe("undo of a value", () => {
  const LISTED = `@_properties\n:::data\nstatus: open\ntags:\n  - a\n  - b\n\ndue:  2027-01-15\ndone: true\n:::\n${BODY}`;
  const step = (text: string, key: string, written: string) => {
    const changes = changeProperty(text, key, written);
    return { text: applyTextChanges(text, changes), ...propertyStep(text, key, changes) };
  };
  const turn = (text: string, back: (now: string) => readonly { from: number; to: number; insert: string }[] | null) => {
    const changes = back(text);
    return changes && applyTextChanges(text, changes);
  };

  test("leads back to the same text, letter for letter, and redo forward again", () => {
    for (const key of ["status", "tags", "due", "done"])
      for (const written of ["", "x"]) {
        const done = step(LISTED, key, written);
        expect(done.text).not.toBe(LISTED);
        expect(turn(done.text, done.undo)).toBe(LISTED);
        expect(turn(LISTED, done.redo)).toBe(done.text);
      }
    const only = `${block("status: open")}${BODY}`;
    const emptied = step(only, "status", "");
    expect(emptied.text).toBe(BODY);
    expect(turn(BODY, emptied.undo)).toBe(only);
    const first = step(BODY, "status", "open");
    expect(turn(first.text, first.undo)).toBe(BODY);
  });

  test("keeps the place and the lines of a value after somebody else has changed another one", () => {
    const removed = step(LISTED, "tags", "");
    const now = set(removed.text, "status", "closed");
    expect(turn(now, removed.undo)).toBe(LISTED.replace("open", "closed"));
    // Without the line above, it goes before the one below; without any, it gets the block again.
    const first = step(LISTED, "status", "");
    expect(turn(set(first.text, "done", false), first.undo)).toBe(LISTED.replace("done: true", "done: false"));
    expect(turn(BODY, removed.undo)).toBe(`@_properties\n:::data\ntags:\n  - a\n  - b\n:::\n${BODY}`);
  });

  test("leaves what somebody else has written in the same property", () => {
    const changed = step(LISTED, "status", "mine");
    expect(changed.undo(set(changed.text, "status", "theirs"))).toBeNull();
    expect(changed.redo(set(LISTED, "status", "theirs"))).toBeNull();
  });
});

describe("letters that came before the block", () => {
  test("stay as they are, and the block goes back to the top", () => {
    const raise = (text: string) => applyTextChanges(text, raiseProperties(text, text.indexOf("@_")));
    expect(raise(`ab${block("status: open")}${BODY}`)).toBe(`${block("status: open")}ab${BODY}`);
    expect(raise(`# New\n\nText\n${block("a: 1")}${block("b: 2")}`)).toBe(`${block("a: 1")}${block("b: 2")}# New\n\nText\n`);
    expect(raise(`ab@_properties\n:::data\na: 1\n`)).toBe("ab@_properties\n:::data\na: 1\n");
    expect(raise(`${block("status: open")}${BODY}`)).toBe(`${block("status: open")}${BODY}`);
  });

  test("the block joins the one at the top, whose values count", () => {
    const text = `${block("status: open")}ab${block("status: done", "tags:", "  - a")}${BODY}`;
    const at = text.lastIndexOf("@_");
    expect(strayPropertiesEnd(text, at)).toBe(text.indexOf(BODY));
    expect(applyTextChanges(text, raiseProperties(text, at))).toBe(`${block("status: open", "tags:", "  - a")}ab${BODY}`);
  });
});

describe("two people at the same moment", () => {
  test("two blocks read as one, and the first line of a property counts", () => {
    const text = `${block("status: open")}${block("status: done", "due: 2027-01-15")}${BODY}`;
    expect(readProperties(text)).toEqual([
      { key: "status", value: "open" },
      { key: "due", value: "2027-01-15" },
    ]);
    expect(writtenProperty(text, "status")).toBe("open");
    expect(noteBody(text)).toBe(BODY);
    expect(set(text, "status", "later")).toBe(`${block("status: later")}${block("due: 2027-01-15")}${BODY}`);
    expect(readProperties(set(text, "status", null))).toEqual([{ key: "due", value: "2027-01-15" }]);
  });

  test("whoever wrote the second block moves its lines into the first", () => {
    const text = `${block("status: open")}${block("due: 2027-01-15")}${BODY}`;
    expect(settle(text, { due: "2027-01-15" })).toBe(`${block("status: open", "due: 2027-01-15")}${BODY}`);
    expect(settle(text, { status: "open" })).toBe(text);
  });

  test("whoever lost the same property takes their own line away", () => {
    const text = `${block("status: open", "status: done")}${BODY}`;
    expect(settle(text, { status: "done" })).toBe(`${block("status: open")}${BODY}`);
    expect(settle(text, { status: "open" })).toBe(text);
    const apart = `${block("status: open")}${block("status: done")}${BODY}`;
    expect(settle(apart, { status: "done" })).toBe(`${block("status: open")}${BODY}`);
  });

  test("a line whose block somebody took away gets a block again", () => {
    expect(settle(`due: 2027-01-15\n${BODY}`, { due: "2027-01-15" })).toBe(`${block("due: 2027-01-15")}${BODY}`);
    expect(settle(`due: 2027-01-15\n${BODY}`, { status: "open" })).toBe(`due: 2027-01-15\n${BODY}`);
    expect(settle(`${block("status: open")}due: 2027-01-15\n${BODY}`, { due: "2027-01-15" })).toBe(
      `${block("status: open", "due: 2027-01-15")}${BODY}`,
    );
    expect(settle(BODY, { due: "2027-01-15" })).toBe(BODY);
    // A list stays a list.
    expect(settle(`tags:\n  - a\n  - b\n${BODY}`, { tags: "a, b" })).toBe(`${block("tags:", "  - a", "  - b")}${BODY}`);
  });
});
