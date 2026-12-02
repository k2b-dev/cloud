import { describe, expect, test } from "bun:test";
import { bindView, blocksSummary, blocksText, validateBlocks } from "./index";

// The kinds the start page's widgets need, as shared blocks every host accepts: a day as a bar, rows of things, one
// figure, a history of slots, states and a line of places.
const ctx = { appId: "spaces", appPrefixes: ["/app/spaces", "/api/spaces"] };
const view = (blocks: unknown[]) => ({ version: 1, blocks });
const timeline = {
  kind: "Timeline",
  label: "Heute, 07 bis 20 Uhr: 2 Termine",
  from: 7,
  to: 20,
  now: 10.5,
  spans: [
    { start: 8.5, end: 9.5, label: "Teamrunde", color: "#2563eb" },
    { start: 14, end: 15.25, label: "Lieferung" },
  ],
};
const agenda = {
  kind: "List",
  items: { from: ["events"] },
  row: {
    id: ["id"],
    title: ["title"],
    subtitle: ["place"],
    time: ["start"],
    color: ["color"],
    state: ["state"],
    people: ["people"],
    href: ["href"],
  },
};
const events = [
  {
    id: "e1",
    title: "Teamrunde",
    place: "Raum 2",
    start: "08:30",
    color: "#2563eb",
    state: "past",
    people: ["Jonas Keller", "Mira Sander"],
    href: "/app/spaces/e1",
  },
  { id: "e2", title: "Lieferung", start: "14:00" },
];
const shifts = {
  kind: "List",
  items: [
    { id: "early", name: "Frühdienst", hours: "07–15", staff: { filled: 4, total: 4 } },
    { id: "late", name: "Spätdienst", hours: "15–23", staff: { filled: 3, total: 4 } },
  ],
  row: { id: ["id"], title: ["name"], meta: ["hours"], units: ["staff"] },
};
const requests = {
  kind: "List",
  items: [{ id: "r1", name: "Lena Brandt", what: "möchte ein Konto", review: "/app/spaces/requests/1" }],
  row: { id: ["id"], title: ["name"], meta: ["what"], person: ["name"], action: { label: "Prüfen", href: ["review"] } },
};
const figure = {
  kind: "Figure",
  value: "8,4°",
  icon: "ti ti-cloud",
  text: "bewölkt",
  range: { min: -5, max: 25, low: 2.9, high: 9.1, label: "heute 2,9° bis 9,1°", stops: [{ at: -5, color: "#0369a1" }] },
  foot: "Ulm",
};
const ticks = { kind: "Ticks", label: "letzte 3 Stunden: 2 in Ordnung, 1 langsam", slots: ["ok", "warn", "ok"], foot: "letzte 3 Stunden" };
const status = {
  kind: "Status",
  items: [
    { tone: "ok", text: "14 Dienste antworten" },
    { tone: "warning", text: "Mail langsam" },
  ],
};
const links = {
  kind: "Links",
  label: "Orte",
  items: [{ label: "Wochenplan", href: "/app/spaces/plan", icon: "ti ti-notebook", color: "#7c3aed" }],
};
const all = [timeline, agenda, shifts, requests, figure, ticks, status, links];

describe("the shared block kinds for widgets", () => {
  test("bind and pass on every host that shows results and search previews", () => {
    const blocks = bindView(view(all), { events }).blocks;
    for (const host of ["result", "preview"] as const) expect(validateBlocks(blocks, host, ctx)).toEqual(blocks);
    // a Code page draws its own panels: none of these kinds stands on one
    for (const block of blocks) expect(() => validateBlocks([block], "page", { appId: "spaces", appPrefixes: [] })).toThrow("blocks_host");
    // an approval takes other blocks, in a section too
    for (const block of blocks) {
      expect(() => validateBlocks([block], "review", ctx)).toThrow("blocks_host");
      expect(() => validateBlocks([{ kind: "Section", title: "Details", children: [block] }], "review", ctx)).toThrow("blocks_host");
    }
    expect(blocks[1]).toMatchObject({ kind: "List", items: events });
  });

  test("a list row's mapped values have the shape the renderer draws", () => {
    const bad =
      (item: Record<string, unknown>, row: Record<string, unknown> = {}) =>
      () =>
        validateBlocks(
          [{ kind: "List", items: [{ id: "a", title: "A", ...item }], row: { id: ["id"], title: ["title"], ...row } }],
          "result",
          ctx,
        );
    expect(bad({ c: "red" }, { color: ["c"] })).toThrow("blocks_mapping");
    expect(bad({ s: "soon", t: "08:30" }, { state: ["s"], time: ["t"] })).toThrow("blocks_mapping");
    expect(bad({ p: Array.from({ length: 9 }, (_, i) => `P${i}`) }, { people: ["p"] })).toThrow("blocks_mapping");
    expect(bad({ u: { filled: 5, total: 4 } }, { units: ["u"] })).toThrow("blocks_mapping");
    expect(bad({ i: "<b>" }, { icon: ["i"] })).toThrow("blocks_mapping");
    expect(bad({ title: "" })).toThrow("blocks_mapping");
    // each line holds one row: a label at most 200 characters, a time at most 24
    const long = "x".repeat(201);
    expect(bad({ title: long })).toThrow("blocks_mapping");
    expect(bad({ s: long }, { subtitle: ["s"] })).toThrow("blocks_mapping");
    expect(bad({ m: long }, { meta: ["m"] })).toThrow("blocks_mapping");
    expect(bad({ p: long }, { person: ["p"] })).toThrow("blocks_mapping");
    expect(bad({ p: ["Ada", long] }, { people: ["p"] })).toThrow("blocks_mapping");
    expect(bad({ t: "x".repeat(25) }, { time: ["t"] })).toThrow("blocks_mapping");
    expect(bad({ s: "x".repeat(200), t: "x".repeat(24) }, { subtitle: ["s"], time: ["t"] })).not.toThrow();
    // links keep the host's rules: an app path or resource link in a result, never another app's path
    expect(bad({ h: "/app/mail/1" }, { href: ["h"] })).toThrow("blocks_foreign_path");
    expect(bad({ h: "javascript:alert(1)" }, { action: { label: "Prüfen", href: ["h"] } })).toThrow("blocks_foreign_path");
    expect(bad({ h: "/open/spaces.space/~s1" }, { href: ["h"] })).not.toThrow();
    // a row has no room to name the host of a link that leaves Cloud, so it never leaves Cloud
    expect(bad({ h: "https://pay.example.net/inv/17" }, { href: ["h"] })).toThrow("blocks_foreign_path");
    expect(bad({ h: "https://pay.example.net/inv/17" }, { action: { label: "Prüfen", href: ["h"] } })).toThrow("blocks_foreign_path");
  });

  test("a list takes only the fields its form draws", () => {
    const items = [
      {
        id: "a",
        t: "Frühdienst",
        s: "Werk 2",
        m: "07–15",
        at: "07:00",
        u: { filled: 1, total: 2 },
        p: "Ada Lenz",
        w: ["Ada Lenz"],
        i: "ti ti-users",
        c: "#2563eb",
        x: "past",
        h: "/app/spaces/a",
      },
    ];
    const all = {
      subtitle: ["s"],
      meta: ["m"],
      time: ["at"],
      icon: ["i"],
      color: ["c"],
      state: ["x"],
      person: ["p"],
      people: ["w"],
      units: ["u"],
      href: ["h"],
      action: { label: "Prüfen", href: ["h"] },
    };
    type Field = keyof typeof all;
    const takes = (lead: Field | undefined, field: Field) => {
      const row = { id: ["id"], title: ["t"], ...(lead ? { [lead]: all[lead] } : {}), [field]: all[field] };
      try {
        validateBlocks([{ kind: "List", items, row }], "result", ctx);
        return true;
      } catch {
        return false;
      }
    };
    const taken = (lead: Field | undefined, not: Field[]) =>
      (Object.keys(all) as Field[]).filter((field) => field !== lead && !not.includes(field) && takes(lead, field)).sort();
    expect(taken("units", [])).toEqual(["href", "meta"]);
    expect(taken("time", ["units"])).toEqual(["color", "href", "people", "state", "subtitle"]);
    expect(taken(undefined, ["units", "time"])).toEqual(["action", "color", "href", "icon", "meta", "people", "person", "subtitle"]);
    // units are drawn in every row or in none
    const units = { id: ["id"], title: ["t"], units: ["u"] };
    expect(() => validateBlocks([{ kind: "List", items: [...items, { id: "b", t: "Nacht" }], row: units }], "result", ctx)).toThrow(
      "blocks_mapping",
    );
  });

  test("a timeline's text names the spans its bar draws", () => {
    const outside = { ...timeline, spans: [...timeline.spans, { start: 21, end: 22, label: "Nach dem Tag" }] };
    expect(blocksText(validateBlocks([outside], "result", ctx))).not.toContain("Nach dem Tag");
  });

  test("the drawn values stay within their contract", () => {
    const fails = (block: unknown) => () => validateBlocks([block], "result", ctx);
    expect(fails({ ...timeline, from: 12, to: 8 })).toThrow();
    expect(fails({ ...timeline, spans: [{ start: 9, end: 9, label: "A" }] })).toThrow();
    expect(fails({ ...timeline, spans: [{ start: 10, end: 9, label: "A" }] })).toThrow();
    expect(fails({ ...timeline, spans: [{ start: 8, end: 9, label: "A", color: "red" }] })).toThrow();
    expect(fails({ ...figure, range: { ...figure.range, min: 5, max: 5 } })).toThrow();
    expect(fails({ ...figure, range: { ...figure.range, min: -1e308, max: 1e308 } })).toThrow();
    expect(fails({ ...figure, range: { ...figure.range, min: -1e307, max: 1e307 } })).not.toThrow();
    expect(fails({ ...ticks, slots: [] })).toThrow();
    expect(fails({ ...ticks, slots: Array.from({ length: 97 }, () => "ok") })).toThrow();
    expect(fails({ ...status, items: [{ tone: "red", text: "A" }] })).toThrow();
    expect(fails({ ...links, items: [{ label: "Mail", href: "/app/mail" }] })).toThrow("blocks_foreign_path");
    expect(fails({ ...links, items: [{ label: "Mail", href: "https://mail.example.net/" }] })).toThrow("blocks_foreign_path");
  });

  test("terminals, MCP and the model read the same things", () => {
    const blocks = bindView(view(all), { events }).blocks;
    expect(blocksText(blocks).split("\n\n")).toEqual([
      "Heute, 07 bis 20 Uhr: 2 Termine\n08:30–09:30 Teamrunde\n14:00–15:15 Lieferung",
      "08:30 Teamrunde · Raum 2 · Jonas Keller, Mira Sander · /app/spaces/e1\n14:00 Lieferung",
      "Frühdienst · 07–15 · 4/4\nSpätdienst · 15–23 · 3/4",
      "Lena Brandt · möchte ein Konto · Lena Brandt · Prüfen: /app/spaces/requests/1",
      "8,4°\nbewölkt\nheute 2,9° bis 9,1°\nUlm",
      "letzte 3 Stunden: 2 in Ordnung, 1 langsam\nletzte 3 Stunden",
      "14 Dienste antworten\nMail langsam",
      "Orte\nWochenplan: /app/spaces/plan",
    ]);
    expect(blocksSummary(blocks)).toBe(
      'Shown: timeline (2 spans), list (2), list (2), list (1), figure "8,4°", ticks "letzte 3 Stunden: 2 in Ordnung, 1 langsam", status (2), links (1)',
    );
  });
});
