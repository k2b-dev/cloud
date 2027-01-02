import { expect, test } from "bun:test";
import { fillPlaceholders } from "./fill-placeholders";
import { deriveNoteTitle } from "./note-title";
import {
  PLACEHOLDER_NAMES,
  type PlaceholderContext,
  placeholderData,
  placeholderSource,
  placeholdersIn,
  placeholderText,
} from "./placeholders";

/** Saturday, 26 December 2026, 10:05 in Berlin. */
const base: PlaceholderContext = { now: new Date("2026-12-26T09:05:00Z"), timeZone: "Europe/Berlin", locale: "en", author: "Ada Lovelace" };
const at = (now: string, more: Partial<PlaceholderContext> = {}): PlaceholderContext => ({ ...base, now: new Date(now), ...more });
const fill = (text: string, context = base) => fillPlaceholders(text, context);
const ALL = PLACEHOLDER_NAMES.map((name) => `{{${name}}}`).join(" · ");

test("every placeholder is filled in, in the person's language", () => {
  expect(fill(ALL)).toBe("Dec 26, 2026 · 10:05 · Week 52 · December · 2026 · Ada Lovelace");
  expect(fill(ALL, { ...base, locale: "de" })).toBe("26.\u00a0Dez. 2026 · 10:05 · KW 52 · Dezember · 2026 · Ada Lovelace");
  expect(fill("{{date+14}} {{date-7}} {{ date + 1 }} {{date+0}}")).toBe("Jan 9, 2027 Dec 19, 2026 Dec 27, 2026 Dec 26, 2026");
});

test("every placeholder is filled in at every place of a note", () => {
  const values = { date: "Dec 26, 2026", time: "10:05", week: "Week 52", month: "December", year: "2026", author: "Ada Lovelace" };
  for (const name of PLACEHOLDER_NAMES) {
    const value = values[name];
    for (const place of [
      "# Plan @",
      "## Part @",
      "Words @ words",
      "- Item @",
      "- [ ] Task @",
      "> Quote @",
      "**@**",
      "| A | @ |\n| --- | --- |\n| @ | b @ |",
      ":::info @\nText @\n:::",
    ])
      expect(fill(place.replaceAll("@", `{{${name}}}`))).toBe(place.replaceAll("@", value));
  }
});

test("a place that computers read gets the date as 2026-12-26", () => {
  expect(placeholderData({ name: "date", days: 14 }, base)).toBe("2027-01-09");
  expect(fill(":::data\ndue: {{date+14}}\nby: {{author}}\n:::\n\nOn {{date}}")).toBe(
    ":::data\ndue: 2027-01-09\nby: Ada Lovelace\n:::\n\nOn Dec 26, 2026",
  );
  expect(fill("[Day {{date}}](https://example.test/{{date}}?by={{author}})")).toBe(
    "[Day Dec 26, 2026](https://example.test/2026-12-26?by=Ada%20Lovelace)",
  );
});

test("the person's day decides, not the server's", () => {
  const now = "2026-12-31T23:30:00Z";
  const text = "{{date}} {{time}} {{week}} {{month}} {{year}}";
  expect(fill(text, at(now, { timeZone: "UTC" }))).toBe("Dec 31, 2026 23:30 Week 53 December 2026");
  expect(fill(text, at(now, { timeZone: "Pacific/Auckland" }))).toBe("Jan 1, 2027 12:30 Week 53 January 2027");
  expect(fill(text, at("2027-01-01T03:30:00Z", { timeZone: "America/Los_Angeles" }))).toBe("Dec 31, 2026 19:30 Week 53 December 2026");
});

test("weeks follow ISO 8601 around the change of year", () => {
  for (const [day, week] of [
    ["2026-12-27", 52],
    ["2026-12-28", 53],
    ["2027-01-03", 53],
    ["2027-01-04", 1],
    ["2024-12-30", 1],
    ["2025-12-28", 52],
    ["2025-12-29", 1],
    ["2021-01-01", 53],
    ["2023-01-01", 52],
  ] as const)
    expect([day, placeholderText({ name: "week", days: 0 }, at(`${day}T12:00:00Z`))]).toEqual([day, `Week ${week}`]);
});

test("days are counted on the calendar: over the end of a month, a leap day and a change to summer time", () => {
  const days = (now: string, count: number, timeZone = "Europe/Berlin") =>
    placeholderData({ name: "date", days: count }, at(now, { timeZone }));
  expect(days("2026-01-20T12:00:00Z", 14)).toBe("2026-02-03");
  expect(days("2028-02-20T12:00:00Z", 14)).toBe("2028-03-05");
  // Clocks go forward on 28 March 2027 and back on 25 October 2026.
  for (const time of ["00:30", "23:30"]) {
    expect(days(`2027-03-20T${time}:00+01:00`, 14)).toBe("2027-04-03");
    expect(days(`2026-10-20T${time}:00+02:00`, 14)).toBe("2026-11-03");
    expect(days(`2027-04-03T${time}:00+02:00`, -14)).toBe("2027-03-20");
  }
  expect(days("2026-12-26T12:00:00Z", 9999)).toBe("2054-05-12");
  expect(days("2026-12-26T12:00:00Z", -9999)).toBe("1999-08-11");
});

test("what is no placeholder stays as typed", () => {
  for (const text of [
    "{{title}}",
    "{{Date}}",
    "{{dates}}",
    "{{date",
    "date}}",
    "{date}",
    "{{date+}}",
    "{{date+12345}}",
    "{{date*2}}",
    "{{time+3}}",
    "{{\ndate}}",
    "{{}}",
    "{{#each items}}",
  ])
    expect(fill(text)).toBe(text);
  // Around a whole one, the signs of a half one stay.
  expect(fill("{{{{year}}}}")).toBe("{{2026}}");
  expect(fill("{{da{{year}}te}}")).toBe("{{da2026te}}");
});

test("code keeps its text", () => {
  for (const code of [
    "`{{date}}`",
    "``a ` {{date}}``",
    "```\n{{date}}\n```",
    "~~~md\n{{author}}\n~~~",
    "```\n{{date}}",
    "Words\n\n    {{date}}",
    "- a\n\n  ```\n  {{date}}\n  ```",
    "> ```\n> {{date}}\n> ```",
  ])
    expect(fill(code)).toBe(code);
  expect(fill("{{year}} `{{year}}` {{year}}")).toBe("2026 `{{year}}` 2026");
  expect(fill("| `{{year}}` | {{year}} |\n| --- | --- |")).toBe("| `{{year}}` | 2026 |\n| --- | --- |");
});

test("a name is only words, whatever it holds", () => {
  const by = (author: string, text = "By {{author}}.") => fill(text, { ...base, author });
  expect(by("{{date}}")).toBe("By {{date}}.");
  expect(by("$& $1 $$")).not.toContain("{{author}}");
  expect(by("**A** _b_ [x](y) `c`")).toBe("By \\*\\*A\\*\\* \\_b\\_ \\[x\\](y) \\`c\\`.");
  expect(by("<b>A</b>")).toBe("By &lt;b>A&lt;/b>.");
  expect(by("A | B", "| {{author}} |\n| --- |")).toBe("| A \\| B |\n| --- |");
  expect(by("=1+1", "| x |\n| --- |\n| {{author}} |")).toBe("| x |\n| --- |\n| &#61;1+1 |");
  expect(by("- A", "{{author}}")).toBe("\\- A");
  expect(by("# A", "{{author}}")).toBe("\\# A");
  expect(by("  A\n\n# B  ")).toBe("By A \\# B.");
  expect(by("")).toBe("By .");
  // The title of the note reads the name as it is.
  for (const name of ["O_Neil_", "*A*", "A [b]", "M & S", "#1", "1. A", "A `b`"])
    expect(deriveNoteTitle(by(name, "# By {{author}}")!)).toBe(`By ${name}`);
});

test("a German date at the start of a line begins no list", () => {
  const de = { ...base, locale: "de" };
  for (const start of ["", "- ", "> ", "# ", "- [ ] "]) expect(fill(`${start}{{date}} x`, de)).toBe(`${start}26.\u00a0Dez. 2026 x`);
  expect(deriveNoteTitle(fill("# {{date}}", de)!)).toBe("26. Dez. 2026");
  expect(fill("Am {{date}}", de)).toBe("Am 26. Dez. 2026");
});

test("a text that would grow over the limit is refused", () => {
  expect(fillPlaceholders("{{year}}", base, 4)).toBe("2026");
  expect(fillPlaceholders("{{date}}", base, 11)).toBeNull();
  expect(fillPlaceholders("words", base, 4)).toBeNull();
});

test("a placeholder is found with its place and written back the same way", () => {
  expect(placeholdersIn("a {{date-7}} {{ author }}")).toEqual([
    { from: 2, to: 12, placeholder: { name: "date", days: -7 } },
    { from: 13, to: 25, placeholder: { name: "author", days: 0 } },
  ]);
  for (const source of ["{{date}}", "{{date+14}}", "{{date-7}}", "{{week}}"])
    expect(placeholderSource(placeholdersIn(source)[0]!.placeholder)).toBe(source);
});

test("a long template with many placeholders is filled in quickly", () => {
  const text = "Words {{date+3}} and `{{date}}` by {{author}}.\n\n".repeat(4_000);
  const start = performance.now();
  expect(fill(text)).not.toContain("{{author}}");
  // Far below what a person waits for; a text read again for each placeholder would take minutes.
  expect(performance.now() - start).toBeLessThan(5_000);
});
