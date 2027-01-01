import { expect, test } from "bun:test";
import { shippedTablerNames, tablerNamesSource } from "../../scripts/tabler-names";
import { coverOf, isNoteCover, isSingleEmoji, noteEmoji, noteSignClass, parseNoteIcon } from "./note-appearance";
import { isTablerName, searchTablerNames } from "./tabler-signs";

test("the sign list is the one of the Tabler font Cloud ships (run the script with --write after a font update)", async () => {
  const shipped = await shippedTablerNames();
  expect(await Bun.file(new URL("./tabler-names.ts", import.meta.url)).text()).toBe(tablerNamesSource(shipped));
});

test("a sign that a browser draws beside its box is not offered, but a note keeps one it may already have", () => {
  for (const name of ["file-text-plus", "photo-flame"]) expect(isTablerName(name), name).toBe(false);
  for (const name of ["quotes", "stroke-dynamic"]) expect(isTablerName(name), name).toBe(true);
});

test("a symbol is one emoji or a shipped Tabler sign", () => {
  expect(parseNoteIcon("emoji:📦")).toEqual({ kind: "emoji", emoji: "📦" });
  expect(parseNoteIcon("ti:truck-loading")).toEqual({ kind: "sign", name: "truck-loading" });
  expect(parseNoteIcon("ti:Truck")).toBeNull();
  expect(parseNoteIcon("📦")).toBeNull();
  expect(isTablerName("truck-loading")).toBe(true);
  expect(isTablerName("no-such-sign-at-all")).toBe(false);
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

test("sign search finds every word of the query in the name, name starts first", () => {
  const found = searchTablerNames("truck load");
  expect(found).toContain("truck-loading");
  expect(found.every((name) => name.includes("truck") && name.includes("load"))).toBe(true);
  expect(searchTablerNames("box")[0]?.startsWith("box")).toBe(true);
  expect(searchTablerNames("").length).toBeGreaterThan(5000);
});
