import { expect, test } from "bun:test";
import { qrMessages } from "./messages";

test("the German catalog is complete, de-CH reads it, and another language reads English", () => {
  expect(qrMessages.locales).toContain("de");
  expect(qrMessages.check()).toEqual([]);
  expect(qrMessages.resolve(["de"]).t.previewEmpty).toBe("Gib einen Inhalt ein, um einen QR-Code zu erstellen.");
  expect(qrMessages.resolve(["de-CH"]).t.previewHeading).toBe("Vorschau");
  expect(qrMessages.resolve(["fr"]).locale).toBe("en");
});
