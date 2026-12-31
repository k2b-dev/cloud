import { describe, expect, test } from "bun:test";
import { serializeCapabilityProviderResult } from "../_internal/capabilities";
import { capabilityViewLevel, pageViewLevel } from "../contracts/capability-view-level";
import { bindView, validateBlocks } from "./index";
import type { BlockView, ViewFormField } from "./schema";
import { resultForViewLevel, retainedResultForViewLevel } from "./view-level";

const ctx = { appId: "spaces", appPrefixes: ["/app/spaces"] };
const list = { kind: "List", items: { from: ["events"] }, row: { id: ["id"], title: ["title"], time: ["at"] } };
const view = {
  version: 1,
  blocks: [
    { kind: "Heading", text: "Heute" },
    {
      kind: "Section",
      title: "Termine",
      children: [list, { kind: "Table", title: "Alle", rows: { from: ["events"] }, columns: [{ path: ["title"], label: "Titel" }] }],
    },
    { kind: "Status", items: [{ tone: "ok", text: "14 Dienste antworten" }] },
  ],
} as BlockView;
const data = { events: [{ id: "e1", title: "Teamrunde", at: "08:30" }] };
const LEVEL_2 = /"kind":"(?:Timeline|List|Figure|Ticks|Status|Links)"/;

test("a caller of level 1 gets a newer block as its words, in its place, and every older block as it was", () => {
  const fitted = resultForViewLevel({ data, view }, 1, "de");
  expect(fitted.data).toBe(data);
  expect(JSON.stringify(fitted.view)).not.toMatch(LEVEL_2);
  expect(fitted.view).toEqual({
    version: 1,
    blocks: [
      view.blocks[0],
      { ...view.blocks[1], children: [{ kind: "Text", text: "08:30 Teamrunde" }, (view.blocks[1] as { children: unknown[] }).children[1]] },
      { kind: "Text", text: "14 Dienste antworten" },
    ],
  } as unknown as BlockView);
  expect(() => validateBlocks(bindView(fitted.view, data).blocks, "result", ctx)).not.toThrow();
});

test("a caller of level 2, and a view without newer blocks, keep the result as it is", () => {
  const result = { data, view };
  expect(resultForViewLevel(result, 2)).toBe(result);
  const older = { data, view: { version: 1, blocks: [{ kind: "Heading", text: "Heute" }] } as BlockView };
  expect(resultForViewLevel(older, 1)).toBe(older);
});

test("when the words do not fit the result budget, the view goes and the data remains", () => {
  const events = Array.from({ length: 180 }, (_, index) => ({ id: String(index), title: "x".repeat(200), note: "y".repeat(800) }));
  const large = {
    data: { events },
    view: { version: 1, blocks: [{ kind: "List", items: { from: ["events"] }, row: { id: ["id"], title: ["title"] } }] } as BlockView,
  };
  // the words repeat the rows' titles, about 36 KB on top of about 190 KB; one more field tips it over
  const padded = { ...large, data: { events, pad: "z".repeat(50_000) } };
  expect(resultForViewLevel(large, 1).view).toBeDefined();
  const fitted = resultForViewLevel(padded, 1);
  expect(fitted.view).toBeUndefined();
  expect(fitted.data).toBe(padded.data);
});

test("an app answers for level 1 unless its caller names more", () => {
  const body = (viewLevel?: number) => serializeCapabilityProviderResult({ ok: true, data: { data, view } }, { viewLevel }).body;
  expect(body()).not.toMatch(LEVEL_2);
  expect(body(1)).not.toMatch(LEVEL_2);
  expect(body(2)).toMatch(LEVEL_2);
  expect(capabilityViewLevel(new Headers())).toBe(1);
  expect(capabilityViewLevel(new Headers({ "x-cloud-view-level": "1.5" }))).toBe(1);
  expect(capabilityViewLevel(new Headers({ "x-cloud-view-level": "7" }))).toBe(3);
});

test("a retained result keeps its data, whatever became of its view", () => {
  const body = { data, view, summary: "Done" };
  expect(retainedResultForViewLevel(body, 2)).toBe(body);
  expect(JSON.stringify(retainedResultForViewLevel(body, 1))).not.toMatch(LEVEL_2);
  expect(retainedResultForViewLevel(body, 1)).toMatchObject({ data, summary: "Done" });
  for (const unreadable of [{ version: 1, blocks: [{ kind: "Later" }] }, null])
    for (const level of [1, 2]) expect(retainedResultForViewLevel({ data, view: unreadable }, level)).toEqual({ data });
  // bindings that no longer find their data
  expect(retainedResultForViewLevel({ data: {}, view }, 1)).toEqual({ data: {} });
  for (const plain of [null, "text", 7, [view], { data }]) expect(retainedResultForViewLevel(plain, 1)).toBe(plain);
});

describe("a form with a date field", () => {
  const field = { kind: "text", name: "name", label: "Name", required: true } as const;
  const form = (...fields: ViewFormField[]): BlockView => ({
    version: 1,
    blocks: [
      { kind: "Heading", text: "Bikes" },
      {
        kind: "Section",
        title: "Rent",
        children: [
          {
            kind: "Form",
            id: "rent",
            title: "Rent a bike",
            fields: [field, ...fields],
            submit: "Rent",
            then: { action: "bikes.action.rent" },
          },
        ],
      },
    ],
  });
  const dated = {
    data: { bike: "b1" },
    view: form(
      { kind: "date", name: "day", label: "Day", value: "2027-05-01" },
      { kind: "datetime", name: "pickup", label: "Pick-up", value: "2027-05-01T08:00:00Z" },
    ),
  };

  test("is its words as a whole below level 3, in its place, and the data stays", () => {
    for (const level of [1, 2])
      for (const kind of [resultForViewLevel, retainedResultForViewLevel]) {
        const fitted = kind(dated, level) as typeof dated;
        expect(fitted.data).toBe(dated.data);
        expect(fitted.view.blocks[0]).toEqual({ kind: "Heading", text: "Bikes" });
        const [text] = (fitted.view.blocks[1] as { children: { kind: string; text: string }[] }).children;
        expect(text?.kind).toBe("Text");
        expect(text?.text.replaceAll("\u202f", " ")).toBe(
          ["Rent a bike", "Name (text): —", "Day (date): May 1, 2027", "Pick-up (datetime): May 1, 2027, 8:00 AM (UTC)", "Rent"].join("\n"),
        );
        expect(() => validateBlocks(bindView(fitted.view, {}).blocks, "result", { appId: "bikes", appPrefixes: [] })).not.toThrow();
      }
    expect(resultForViewLevel(dated, 3)).toBe(dated);
    expect(retainedResultForViewLevel(dated, 3)).toBe(dated);
  });

  test("one such field is enough, and a form without one stays a form for every level", () => {
    for (const kind of ["date", "datetime"] as const) {
      const one = { data: {}, view: form({ kind, name: "at", label: "At" }) };
      expect(JSON.stringify(resultForViewLevel(one, 2).view)).not.toContain('"Form"');
      expect(resultForViewLevel(one, 3)).toBe(one);
    }
    const plain = { data: {}, view: form() };
    for (const level of [1, 2, 3]) expect(resultForViewLevel(plain, level)).toBe(plain);
  });

  test("a page names its level; one that does not is of a release that drew level 2", () => {
    expect(pageViewLevel(new Headers())).toBe(2);
    expect(pageViewLevel(new Headers({ "x-cloud-view-level": "1" }))).toBe(1);
    expect(pageViewLevel(new Headers({ "x-cloud-view-level": "3" }))).toBe(3);
    expect(pageViewLevel(new Headers({ "x-cloud-view-level": "9" }))).toBe(3);
  });
});
