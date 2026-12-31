import { expect, test } from "bun:test";
import { renderToString } from "solid-js/web";
import { createTableLayout, type LayoutColumn, readTableLayout } from "./table-layout";

const header = (data: unknown) => `other=private; k2_table_layouts=${encodeURIComponent(JSON.stringify(data))}; tail=unrelated`;
const cell = (row: string) => row;
const name = { id: "name", title: "Name", cell, width: { min: 120, default: 200 }, hideable: false, from: 800 };
const owner = { id: "owner", title: "Owner", cell, width: { min: 90, default: 120 }, from: 600 };
const state = { id: "state", title: "State", cell, width: { fixed: 90 }, drop: true };
const columns: LayoutColumn<string>[] = [name, owner, state];

test("the server passes one layout and applies only overrides for the current column declarations", () => {
  const orders = {
    widths: { removed: 333, state: 110, owner: 120, name: 90 },
    hidden: ["removed", "state", "name"],
    shown: ["owner"],
  };
  const cookie = header({ other: { hidden: ["other"] }, orders });
  const initial = readTableLayout(cookie, "orders");
  expect(initial).toEqual(orders);
  const html = renderToString(() => {
    const layout = createTableLayout({ columns, key: "orders", initial });
    expect(layout.columns()).toBe(columns);
    // "name" is clamped to its minimum. "owner" is a saved preference even at its declared width.
    expect(layout.value()).toEqual({ widths: { name: 120, owner: 120 }, hidden: ["state"], shown: ["owner"] });
    expect(layout.space()).toBeUndefined();
    expect(layout.visible(name, 1)).toBe(true);
    expect(layout.visible(owner, 1)).toBe(true);
    expect(layout.visible(state, 1000)).toBe(false);
    return layout
      .columns()
      .filter((column) => layout.visible(column))
      .map((column) => column.title)
      .join(", ");
  });
  expect(html).toBe("Name, Owner");
  expect(createTableLayout({ columns, key: "orders" }).value()).toEqual({});
});

test("bad entries cannot supply content to the island or invalidate a neighbouring table", () => {
  const valid = { widths: { owner: 201 } };
  for (const bad of [
    null,
    [],
    {},
    { hidden: [] },
    { hidden: [7] },
    { hidden: ["some text"] },
    { shown: [""] },
    { hidden: ["owner"], shown: ["owner"] },
    { hidden: ["owner"], search: "term" },
    { widths: [] },
    { widths: { "bad id": 99 } },
    { widths: { name: "300" } },
    { widths: { name: -1 } },
    { widths: { name: 123.5 } },
    { widths: { name: 2 ** 31 } },
    { hidden: Array.from({ length: 65 }, (_, i) => String(i)) },
  ]) {
    const cookie = header({ bad, valid });
    expect(readTableLayout(cookie, "bad")).toBeUndefined();
    expect(readTableLayout(cookie, "valid")).toEqual(valid);
  }
  expect(readTableLayout(header({ "bad key": valid }), "bad key")).toBeUndefined();
  expect(readTableLayout(header({ valid }), "constructor")).toBeUndefined();
});

test("absent, undecodable and over-budget cookies yield the default layout", () => {
  const cookie = header({ orders: { hidden: ["owner"] } });
  for (const broken of [
    undefined,
    null,
    "",
    "k2_table_layouts=%broken",
    "k2_table_layouts=%7B",
    header([]),
    cookie.replace("k2_table_layouts", "prefix_k2_table_layouts"),
    cookie.replace("; tail", `${"%20".repeat(683)}; tail`),
  ])
    expect(readTableLayout(broken, "orders")).toBeUndefined();
});

test("column IDs are unique and nonempty, and old preferences cannot leave a blank table", () => {
  expect(() => createTableLayout({ columns: [owner, owner] })).toThrow(/unique/);
  expect(() => createTableLayout({ columns: [{ ...owner, id: " " }] })).toThrow(/nonempty/);
  const layout = createTableLayout({ columns: [owner, state], initial: { hidden: ["owner", "state"] } });
  expect(layout.value()).toEqual({ hidden: ["state"] });
  expect(layout.visible(owner, 1)).toBe(true);
  expect(layout.visible(state, 1000)).toBe(false);
  expect(layout.visible(name)).toBe(false);
});

test("a column below a width gives way to the ones from it, and some column shows at every width", () => {
  const shownAt = (width: number, hidden: string[] = []) => {
    const layout = createTableLayout({
      columns: [
        { id: "name", title: "Name", cell, below: 900 },
        { id: "owner", title: "Owner", cell, from: 900 },
        { id: "state", title: "State", cell, from: 1200, below: 1100 },
      ],
      initial: { hidden },
    });
    return layout.columns().flatMap((column) => (layout.visible(column, width) ? [column.id] : []));
  };
  expect(shownAt(899.5)).toEqual(["name"]);
  expect(shownAt(900)).toEqual(["owner"]);
  expect(shownAt(1200)).toEqual(["owner"]);
  // without the one from 900 px, the column below it stays at every width
  expect(shownAt(1600, ["owner"])).toEqual(["name"]);
  // and without the one below it, the one from 900 px starts at the start
  expect(shownAt(500, ["name"])).toEqual(["owner"]);
});
