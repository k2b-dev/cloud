import { expect, test } from "bun:test";
import { versionChanges } from "./version-changes";

const note = (parts: Record<string, string>, title = "Plan", start = "Start.") =>
  [`# ${title}`, start, ...Object.entries(parts).map(([name, text]) => `## ${name}\n\n${text}`)].join("\n\n");
const before = note({ Place: "Hall 2", Costs: "40 €", Food: "Soup" });

test.each([
  ["the text under a heading", note({ Place: "Hall 3", Costs: "40 €", Food: "Soup" }), { headings: ["Place"], total: 1 }],
  ["a new part", note({ Place: "Hall 2", Costs: "40 €", Food: "Soup", Music: "Duo" }), { headings: ["Music"], total: 1 }],
  ["a part that went", note({ Place: "Hall 2", Food: "Soup" }), { headings: ["Costs"], total: 1 }],
  ["the title", note({ Place: "Hall 2", Costs: "40 €", Food: "Soup" }, "Party"), { title: true, headings: [], total: 0 }],
  ["the beginning", note({ Place: "Hall 2", Costs: "40 €", Food: "Soup" }, "Plan", "New."), { start: true, headings: [], total: 0 }],
  ["a heading with a new name", note({ Venue: "Hall 2", Costs: "40 €", Food: "Soup" }), { headings: ["Venue"], total: 1 }],
])("a version names %s", (_what, after, expected) => {
  expect(versionChanges(before, after)).toEqual({ title: false, start: false, ...expected });
});

test("more than three headings are counted, and the same text has no change", () => {
  const all = (text: string) => note(Object.fromEntries(["A", "B", "C", "D", "E"].map((name) => [name, text])));
  expect(versionChanges(all("1"), all("2"))).toEqual({ title: false, start: false, headings: ["A", "B", "C"], total: 5 });
  expect(versionChanges(before, before)).toBeNull();
});
