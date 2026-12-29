import { expect, test } from "bun:test";
import { ok } from "@k2b/stdlib";
import { z } from "zod";
import { compileCapabilities } from "../../packages/cloud/src/_internal/capabilities";
import { capabilityActionReviewIssues } from "../../packages/cloud/src/_internal/capability-reviews";
import { type CapabilityActionPolicy, defineCapabilities } from "../../packages/cloud/src/contracts/capabilities";
import { cell, countTable, textTable } from "../capability-texts";
import {
  capabilityEntries,
  exceptionFindings,
  missingWidgetSettingLabels,
  textFindingMessage,
  textFindings,
} from "./capability-presentation";

const manifest = compileCapabilities(
  "fixture",
  defineCapabilities({
    protocolVersion: 2,
    queries: {
      overview: {
        title: "Overview",
        description: "Read an overview.",
        input: z
          .object({
            period: z.enum(["day", "week"]).optional().describe("Period."),
            active: z.boolean().optional().describe("Active only."),
          })
          .strict(),
        data: z.object({}).strict(),
        openWorld: false,
        widget: {
          sizes: ["small"],
          settings: { period: { label: "Period", options: { day: "Day", week: "Week" } }, active: { label: "Active" } },
        },
        run: async () => ({ ok: true, data: { data: {} } }),
      },
    },
  }),
).manifest;

test("built-in widget Queries require every setting and option label in each shipped locale", () => {
  expect(
    missingWidgetSettingLabels(manifest, { queries: { overview: { title: "Translated", description: "Translated description." } } }),
  ).toEqual([
    "queries.overview.widget.settings.period.label",
    "queries.overview.widget.settings.period.options.day",
    "queries.overview.widget.settings.period.options.week",
    "queries.overview.widget.settings.active.label",
  ]);
  expect(
    missingWidgetSettingLabels(manifest, {
      queries: { overview: { widget: { settings: { period: { label: "Translated period", options: { day: "Translated day" } } } } } },
    }),
  ).toEqual(["queries.overview.widget.settings.period.options.week", "queries.overview.widget.settings.active.label"]);
  expect(
    missingWidgetSettingLabels(manifest, {
      queries: {
        overview: {
          widget: {
            settings: {
              period: { label: "Translated period", options: { day: "Translated day", week: "Translated week" } },
              active: { label: "Translated active" },
            },
          },
        },
      },
    }),
  ).toEqual([]);
});

const operation = (title: string, description = "Changes one shelf.") => ({
  title,
  description,
  input: z.object({}).strict(),
  data: z.object({}).strict(),
  openWorld: false,
  run: async () => ok({ data: {} }),
});
const action = (title: string) => ({ ...operation(title), destructive: false, idempotency: "none" as const });
const oldReview = async () => ok({ message: "The shelf will be moved.", details: [{ label: "Shelf", value: "A 12" }] });
const newReview = async () =>
  ok({
    locale: "en",
    sentence: { action: "Move shelf", running: "Moving shelf", done: "Moved shelf", confirm: "Move", decline: "Cancel" },
    slots: {},
  });

type Fixture = Omit<Parameters<typeof defineCapabilities>[0], "protocolVersion">;
/** The entries of the made-up application `shelves`. */
const shelves = (fixture: Fixture) => {
  const definitions = { protocolVersion: 2 as const, ...fixture };
  return capabilityEntries({ appId: "shelves", definitions, compiled: compileCapabilities("shelves", definitions) });
};
const german = (de: NonNullable<Fixture["presentation"]>["translations"][string]): Fixture["presentation"] => ({
  baseLocale: "en",
  translations: { de },
});
const messages = (fixture: Fixture) => textFindings(shelves(fixture)).map(textFindingMessage);

test("a title has at most 40 characters and a description at most 160, in both languages", () => {
  const texts = (extra: number) => ({
    queries: { "shelf.read": operation("T".repeat(40 + extra), "D".repeat(160 + extra)) },
    presentation: german({ queries: { "shelf.read": { title: "Ü".repeat(40 + extra), description: "Ä".repeat(160 + extra) } } }),
  });
  expect(messages(texts(0))).toEqual([]);
  const found = messages(texts(1));
  expect(found).toHaveLength(4);
  expect(found[0]).toStartWith(
    `shelves.shelf.read: the English title has 41 characters, the limit is 40. Shorten "${"T".repeat(41)}" (docs: /en/docs/`,
  );
  expect(found[1]).toStartWith("shelves.shelf.read: the English description has 161 characters, the limit is 160.");
  expect(found[2]).toStartWith("shelves.shelf.read: the German title has 41 characters, the limit is 40.");
  expect(found[3]).toStartWith("shelves.shelf.read: the German description has 161 characters, the limit is 160.");
});

test.each([
  ["a composed umlaut", "\u00fc"],
  ["an umlaut from two code points", "u\u0308"],
  ["an emoji from two UTF-16 units", "\u{1f4e6}"],
  ["an emoji from several code points", "\u{1f469}\u200d\u{1f527}"],
])("%s counts as one character", (_name, character) => {
  const title = (length: number) => ({ queries: { "shelf.read": operation(character + "T".repeat(length - 1)) } });
  expect(messages(title(40))).toEqual([]);
  expect(messages(title(41))[0]).toContain("has 41 characters");
});

test("a title occurs once per language across Queries and Actions, without regard to case and outer spaces", () => {
  const fixture = {
    queries: { "shelf.read": operation("Read shelf") },
    actions: { "shelf.move": action("Move shelf"), "shelf.sort": action("Sort shelf") },
  };
  const translated = (query: string, move: string) =>
    german({
      queries: { "shelf.read": { title: query } },
      actions: { "shelf.move": { title: move }, "shelf.sort": { title: "Sortieren" } },
    });
  expect(messages({ ...fixture, presentation: translated("Regal lesen", "Regal bewegen") })).toEqual([]);
  // The same word in two languages is no repetition.
  expect(messages({ ...fixture, presentation: translated("Move shelf", "Regal bewegen") })).toEqual([]);
  const found = messages({ ...fixture, presentation: translated("Regal \u00d6ffnen", " regal \u00f6ffnen ") });
  expect(found).toHaveLength(1);
  expect(found[0]).toStartWith(
    'shelves.shelf.read and shelves.shelf.move have the same German title "Regal \u00d6ffnen". Give each its own (docs: ',
  );
});

test("Types, Commands and search tags are not part of the text findings", () => {
  const long = { title: "T".repeat(41), description: "D".repeat(161) };
  expect(
    messages({
      types: { shelf: long },
      commands: { "shelf.new": { ...long, input: z.object({}).strict(), path: "/app/shelves/new" } },
      queries: {
        "shelf.search": {
          ...operation("Search shelves"),
          input: z.object({ query: z.string().describe("Words.") }).strict(),
          data: z.object({ items: z.array(z.unknown()) }).strict(),
        },
      },
    }),
  ).toEqual([]);
});

test("each deprecated field is found in the declaration", () => {
  const actions = {
    "a.none": action("No field"),
    "b.approval": { ...action("Approval"), approval: "none" as const },
    "c.review": { ...action("Review"), review: oldReview },
    "d.sentences": action("Base sentences"),
    "e.translated": action("Translated sentences"),
    "f.all": { ...action("All"), approval: "rememberable" as const, review: oldReview },
    // The manifest derives approval from this policy, but the declaration is the new form.
    "g.policy": { ...action("Policy"), policy: { silent: "you" as const }, review: newReview },
  };
  const presentation = {
    baseLocale: "en",
    sentences: { "d.sentences": { approval: "Move shelf" }, "f.all": { approval: "Move shelf" } },
    translations: { de: { actions: { "e.translated": { sentences: { approval: "Regal bewegen" } } } } },
  };
  const entries = shelves({ actions, presentation });
  expect(entries.map(({ id, deprecated }) => [id, deprecated])).toEqual([
    ["shelves.a.none", []],
    ["shelves.b.approval", ["approval"]],
    ["shelves.c.review", ["review"]],
    ["shelves.d.sentences", ["sentences"]],
    ["shelves.e.translated", ["sentences"]],
    ["shelves.f.all", ["approval", "review", "sentences"]],
    ["shelves.g.policy", []],
  ]);
  const found = textFindings(entries).map(textFindingMessage);
  expect(found[0]).toStartWith("shelves.b.approval still declares approval. Declare policy instead;");
  expect(found[1]).toStartWith("shelves.c.review has no policy, so its review still answers with message and details.");
  expect(found[2]).toStartWith("shelves.d.sentences still declares presentation sentences.");
});

test("policy decides which review Cloud accepts, so a missing policy proves the old one", async () => {
  const accepts = async (review: typeof oldReview | typeof newReview, policy?: CapabilityActionPolicy) =>
    capabilityActionReviewIssues((await review()).data, { policy, queries: [], validateQueryInput: () => true }).length === 0;
  expect(await accepts(oldReview)).toBe(true);
  expect(await accepts(newReview)).toBe(false);
  expect(await accepts(oldReview, { ask: "app_asks" })).toBe(false);
  expect(await accepts(newReview, { ask: "app_asks" })).toBe(true);
});

test("an exception may have findings, any other application may not, and an exception that nothing needs must go", () => {
  const app = (appId: string, title: string) => ({
    appId,
    file: `${appId}.ts`,
    findings: textFindings(shelves({ queries: { "shelf.read": operation(title) } })),
  });
  const apps = [app("clean", "Read shelf"), app("long", "T".repeat(41))];
  expect(exceptionFindings(apps, ["long"], "list")).toEqual([]);
  expect(exceptionFindings(apps, [], "list")).toEqual([{ file: "long.ts", message: textFindingMessage(apps[1]!.findings[0]!) }]);
  expect(exceptionFindings(apps, ["long", "clean"], "list")).toEqual([
    { file: "list", message: "clean has no findings left. Remove its entry, so that the check protects its texts." },
  ]);
  expect(exceptionFindings(apps, ["long", "shelvs"], "list")).toEqual([
    { file: "list", message: '"shelvs" is no application with capabilities. Correct or remove this entry.' },
  ]);
});

test("the table lists Queries, then Actions, by ID, with every finding", () => {
  const entries = shelves({
    queries: { "shelf.read": operation("Read shelf"), "box.read": operation("Read box") },
    actions: { "shelf.move": { ...action("Read shelf"), approval: "none" }, "box.move": action("T".repeat(41)) },
    presentation: german({ queries: { "box.read": { title: "Kiste lesen", description: "Liest eine Kiste." } } }),
  });
  expect(textTable([entries]).split("\n")).toEqual([
    "| Capability | Kind | English title | English description | German title | German description | Deprecated fields | Too long or repeated |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    "| `shelves.box.read` | query | Read box | Changes one shelf. | Kiste lesen | Liest eine Kiste. |  |  |",
    "| `shelves.shelf.read` | query | Read shelf | Changes one shelf. | (missing) | (missing) |  | English title also at `shelves.shelf.move` |",
    `| \`shelves.box.move\` | action | ${"T".repeat(41)} | Changes one shelf. | (missing) | (missing) |  | English title: 41 of 40 characters |`,
    "| `shelves.shelf.move` | action | Read shelf | Changes one shelf. | (missing) | (missing) | `approval` | English title also at `shelves.shelf.read` |",
  ]);
  expect(countTable([{ appId: "shelves", entries }]).split("\n")[2]).toBe("| shelves | 2 | 2 | 1 | 0 | 1 | 1 | 3 |");
});

test("a text cannot break its table cell", () => {
  expect(cell(" a | b\r\nc\n\nd\u2028e `f` \\| <g> *h* ")).toBe("a \\| b c d e \\`f\\` \\\\\\| \\<g\\> \\*h\\*");
});
