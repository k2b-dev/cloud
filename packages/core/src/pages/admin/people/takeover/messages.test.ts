import { expect, test } from "bun:test";
import { takeoverMessages } from "./messages";

test("the takeover page has complete English and German messages", () => {
  expect(takeoverMessages.check()).toEqual([]);
  expect(takeoverMessages.resolve(["de-CH"]).t.move({ source: "FreeIPA" })).toBe("Zu FreeIPA verschieben");
});
