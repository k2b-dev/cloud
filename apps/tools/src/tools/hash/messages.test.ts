import { expect, test } from "bun:test";
import { hashMessages } from "./messages";

test("the words are complete in German", () => {
  expect(hashMessages.check()).toEqual([]);
  expect(hashMessages.resolve(["de"]).t.inputPlaceholder).toBe("Text zum Hashen...");
});

test("the hint under the field is a sentence about the checksums", () => {
  for (const [locale, word] of [
    ["en", "checksums"],
    ["de", "Prüfsummen"],
  ] as const) {
    const { inputDescription } = hashMessages.resolve([locale]).t;
    expect(inputDescription).toContain(word);
    expect(inputDescription).toEndWith(".");
  }
});
