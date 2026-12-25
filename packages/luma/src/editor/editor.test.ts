import { expect, test } from "bun:test";
import { type FailureCode, openingText, savingText } from "./errors";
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
    "unknown",
  ];
  const texts = ["en", "de"].flatMap((locale) => codes.map((code) => openingText(messagesFor(locale), code)));
  expect(new Set(texts).size).toBe(16);
  for (const text of texts) {
    expect(text).toMatch(/^\p{Lu}.* .*\.$/u);
    for (const code of codes) if (code.includes("-")) expect(text).not.toContain(code);
  }
  const { saveTooLarge } = messagesFor("en");
  expect(savingText(messagesFor("en"), "too-large")).toBe(saveTooLarge);
});
