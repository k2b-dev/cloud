import { expect, test } from "bun:test";
import { cutCalendarSourcePage } from "./calendar-source-page";

test("an unordered single page cuts and resumes after B, keeping A and B", () => {
  const at = new Date("2026-03-02T09:00:00Z");
  const incoming = ["B", "C", "A"].map((id) => ({ id, at }));
  const page = cutCalendarSourcePage(incoming, 2);
  expect(page.rows.map((row) => row.id)).toEqual(["A", "B"]);
  expect(page.more).toBe(true);
  expect(page.rows.at(-1)).toEqual({ at, id: "B" });
  expect(incoming.map((row) => row.id)).toEqual(["B", "C", "A"]);
});
