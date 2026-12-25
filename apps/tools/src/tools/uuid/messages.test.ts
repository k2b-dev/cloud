import { expect, test } from "bun:test";
import { uuidMessages } from "./messages";

test("the words are complete in German", () => {
  expect(uuidMessages.check()).toEqual([]);
  expect(uuidMessages.resolve(["en"]).t.copyAll).toBe("Copy all");
  const { locale, t } = uuidMessages.resolve(["de-CH"]);
  expect(locale).toBe("de");
  expect(t.count).toBe("Anzahl");
});
