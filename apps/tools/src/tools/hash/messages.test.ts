import { expect, test } from "bun:test";
import { hashMessages } from "./messages";

test("the words are complete in German", () => {
  expect(hashMessages.check()).toEqual([]);
  expect(hashMessages.resolve(["de"]).t.inputPlaceholder).toBe("Text zum Hashen...");
});
