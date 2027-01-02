import { expect, test } from "bun:test";
import { isIconName } from "@k2b/ui/icon-names";
import { coverOf, isNoteCover, isSingleEmoji, noteEmoji, noteSignClass, parseNoteIcon } from "./note-appearance";

test("a symbol is one emoji or a shipped Tabler sign", () => {
  expect(parseNoteIcon("emoji:📦")).toEqual({ kind: "emoji", emoji: "📦" });
  expect(parseNoteIcon("ti:truck-loading")).toEqual({ kind: "sign", name: "truck-loading" });
  expect(parseNoteIcon("ti:Truck")).toBeNull();
  expect(parseNoteIcon("📦")).toBeNull();
  expect(isIconName("truck-loading")).toBe(true);
  expect(isIconName("no-such-sign-at-all")).toBe(false);
  for (const emoji of ["📦", "🏷️", "👩🏽‍💻", "🇩🇪", "1️⃣", "❤️"]) expect(isSingleEmoji(emoji)).toBe(true);
  for (const text of ["", "a", "📦📦", "ab📦", "ti:box", "★"]) expect(isSingleEmoji(text)).toBe(false);
});

test("a row shows its note's sign as a class, an emoji as text, and the default otherwise", () => {
  expect(noteSignClass("ti:truck", "ti ti-file-text")).toBe("ti ti-truck");
  expect(noteSignClass("emoji:📦", "ti ti-file-text")).toBe("ti ti-file-text");
  expect(noteSignClass(null, "ti ti-file-text")).toBe("ti ti-file-text");
  expect(noteEmoji("emoji:📦")).toBe("📦");
  expect(noteEmoji("ti:truck")).toBeNull();
});

test("a cover names a palette key or an attachment ID, and needs both columns", () => {
  expect(isNoteCover({ kind: "gradient", value: "app" })).toBe(true);
  expect(isNoteCover({ kind: "color", value: "gray" })).toBe(true);
  expect(isNoteCover({ kind: "color", value: "app" })).toBe(false);
  expect(isNoteCover({ kind: "image", value: "Att001" })).toBe(true);
  expect(isNoteCover({ kind: "image", value: "../x" })).toBe(false);
  expect(coverOf("image", "Att001")).toEqual({ kind: "image", value: "Att001" });
  expect(coverOf("image", null)).toBeNull();
  expect(coverOf(null, "gray")).toBeNull();
});
