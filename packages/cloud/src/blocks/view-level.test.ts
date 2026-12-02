import { expect, test } from "bun:test";
import { serializeCapabilityProviderResult } from "../_internal/capabilities";
import { capabilityViewLevel } from "../contracts/capability-view-level";
import { bindView, validateBlocks } from "./index";
import type { BlockView } from "./schema";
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
  expect(capabilityViewLevel(new Headers({ "x-cloud-view-level": "7" }))).toBe(2);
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
