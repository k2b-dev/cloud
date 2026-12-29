import { expect, test } from "bun:test";
import { type FailureCode, openingText, savingText } from "./errors";
import { withColor } from "./marks";
import { checkMessages, messagesFor } from "./messages";

test("every text exists in both languages", () => {
  expect(checkMessages()).toEqual([]);
});

test("each failure has a sentence of its own, in both languages", () => {
  const codes: FailureCode[] = [
    "not-a-picture",
    "unsupported",
    "damaged",
    "unreadable",
    "too-large",
    "cannot-encode",
    "invalid-state",
    "font-missing",
    "not-loaded",
    "unknown",
  ];
  const texts = ["en", "de"].flatMap((locale) => codes.map((code) => openingText(messagesFor(locale), code)));
  expect(new Set(texts).size).toBe(20);
  for (const text of texts) {
    expect(text).toMatch(/^\p{Lu}.* .*\.$/u);
    for (const code of codes) if (code.includes("-")) expect(text).not.toContain(code);
  }
  const t = messagesFor("en");
  expect(savingText(t, "too-large", true)).toBe(t.saveTooLarge);
  expect([true, false].map((isSave) => savingText(t, "cannot-encode", isSave))).toEqual([t.cannotEncode, t.cannotExport]);
});

test("a shape always keeps a color: when a person takes away the last one, it goes over to the other part", () => {
  const line = { color: "red", fill: null };
  expect(withColor(line, "fill", "blue")).toEqual({ color: "red", fill: "blue" });
  expect(withColor({ color: "red", fill: "blue" }, "color", null)).toEqual({ color: null, fill: "blue" });
  expect(withColor(line, "color", null)).toEqual({ color: null, fill: "red" });
  expect(withColor({ color: null, fill: "blue" }, "fill", null)).toEqual({ color: "blue", fill: null });
  // What is not there already stays away.
  expect(withColor(line, "fill", null)).toEqual(line);
});
