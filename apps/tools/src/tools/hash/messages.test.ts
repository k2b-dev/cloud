import { expect, test } from "bun:test";
import { hashMessages } from "./messages";

test("the words are complete in German", () => {
  expect(hashMessages.check()).toEqual([]);
  expect(hashMessages.resolve(["de"]).t.inputPlaceholder).toBe("Text für die Prüfsumme...");
});

test("the hint and the placeholder of the field speak of the checksum", () => {
  for (const [locale, word] of [
    ["en", "checksum"],
    ["de", "Prüfsumme"],
  ] as const) {
    const { inputDescription, inputPlaceholder } = hashMessages.resolve([locale]).t;
    expect(inputDescription).toContain(word);
    expect(inputDescription).toEndWith(".");
    expect(inputPlaceholder).toContain(word);
  }
});
