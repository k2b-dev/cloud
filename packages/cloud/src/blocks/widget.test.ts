import { describe, expect, test } from "bun:test";
import { validateBlocks, WIDGET_BLOCK_LIMITS } from "./validate";

const context = { appId: "catalog", appPrefixes: ["/app/catalog"] };
const table = (rows: number, columns = 1) => ({
  kind: "Table",
  title: "Items",
  rows: Array.from({ length: rows }, () => ({ name: "Vase" })),
  columns: Array.from({ length: columns }, (_, index) => ({ path: ["name"], label: `Name ${index}` })),
});
const cards = (count: number) => ({
  kind: "Cards",
  title: "Items",
  items: Array.from({ length: count }, (_, index) => ({ id: String(index), name: "Vase" })),
  card: { id: ["id"], title: ["name"] },
});
const list = (count: number) => ({
  kind: "List",
  items: Array.from({ length: count }, (_, index) => ({ id: String(index), name: "Vase" })),
  row: { id: ["id"], title: ["name"] },
});
const form = (count: number) => ({
  kind: "Form",
  id: "search",
  title: "Search",
  submit: "Find",
  then: { query: "catalog.query.find" },
  fields: Array.from({ length: count }, (_, index) => ({ name: `field${index}`, label: "Name", kind: "text" })),
});

for (const size of ["small", "medium", "large"] as const)
  describe(`widget blocks: ${size}`, () => {
    const ctx = { ...context, widgetSize: size };
    const limits = WIDGET_BLOCK_LIMITS[size];
    const check = (blocks: unknown[]) => validateBlocks(blocks, "widget", ctx);
    test("accepts the exact row, column, node and form budgets without shortening", () => {
      expect(check([table(limits.rows, limits.columns)])[0]).toMatchObject({ rows: table(limits.rows).rows });
      expect(check([cards(limits.rows)])[0]).toMatchObject({ items: cards(limits.rows).items });
      expect(check([list(limits.rows)])[0]).toMatchObject({ items: list(limits.rows).items });
      expect(check([form(limits.formFields)])[0]).toMatchObject({ fields: form(limits.formFields).fields });
      expect(check(Array.from({ length: limits.nodes }, () => ({ kind: "Text", text: "Hello" })))).toHaveLength(limits.nodes);
    });
    test("rejects excess budgets, including rows and nodes across sections", () => {
      for (const blocks of [
        [table(limits.rows + 1)],
        [table(1, limits.columns + 1)],
        [cards(limits.rows + 1)],
        [list(limits.rows + 1)],
        [list(limits.rows), cards(1)],
        [table(201, 21)],
        [cards(201)],
        [form(limits.formFields + 1)],
        [table(limits.rows), { kind: "Section", title: "More", children: [cards(1)] }],
        [{ kind: "Section", title: "More", children: Array.from({ length: limits.nodes }, () => ({ kind: "Text", text: "Hello" })) }],
      ])
        expect(() => check(blocks)).toThrow("blocks_limit");
    });
    test("forbids interactive choices, drafts, buttons, page forms and card choices", () => {
      for (const block of [
        {
          kind: "Choice",
          id: "pick",
          title: "Pick",
          mode: "one",
          options: [{ id: "a", title: "A" }],
          option: { id: ["id"], title: ["title"] },
          submit: "Pick",
        },
        { kind: "Draft", fields: [{ name: "name", label: "Name", type: "text", value: "Hello" }] },
        { kind: "Button", label: "Go", action: "/go" },
        { kind: "Form", title: "Edit", action: "/go", fields: [{ name: "name", label: "Name", type: "text" }], submit: "Go" },
        { ...cards(1), choose: "pick" },
      ])
        expect(() => check([block])).toThrow("blocks_host");
    });
    test("uses the result host's link rules", () => {
      for (const href of ["https://example.test/items", "/app/catalog/items", "/open/catalog.item/~one"])
        expect(check([{ kind: "Link", label: "Open", href }])).toHaveLength(1);
      for (const href of ["http://example.test", "/app/other", "https://example.test/a/../secret"])
        expect(() => check([{ kind: "Link", label: "Open", href }])).toThrow("blocks_foreign_path");
    });
  });

test("widget validation requires the tile size", () => {
  expect(() => validateBlocks([], "widget", context)).toThrow("blocks_host");
});
