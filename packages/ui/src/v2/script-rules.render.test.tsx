import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import postcss from "postcss";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { listedClasses } from "../../test/listed-classes";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// A table and a split write rules of their own into the page, because their widths are their own. The browser tries
// these on every element too, so they keep to the same guard as v2.css (v2-css.test.ts, #6986).

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-script-rules-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Button, createTableLayout, Pane, Table } = await import("./index");

test("the rules that a table and a split write name each class of their last part in a selector of its own", () => {
  const table = renderToString(() =>
    createComponent(Table<{ id: string; name: string }>, {
      label: "Orders",
      rows: [{ id: "o1", name: "Spring catalogue" }],
      rowKey: (row) => row.id,
      columns: createTableLayout<{ id: string; name: string }>({
        key: "orders",
        columns: [
          { id: "name", title: "Name", cell: (row) => ({ lines: [row.name, row.id] }), rest: true, width: { min: 180, default: 400 } },
          { id: "state", title: "State", cell: () => "Open", width: { fixed: 120 }, from: 700 },
        ],
      }),
      phone: (row) => ({ lines: [row.name, row.id] }),
    }),
  );
  const split = renderToString(() =>
    createComponent(Pane.Split, {
      get children() {
        return [
          createComponent(Pane, {
            label: "Order",
            get children() {
              return createComponent(Button, { opensSide: true, children: "Details" });
            },
          }),
          createComponent(Pane, { label: "Details", side: true, children: "Northwind Traders" }),
        ];
      },
    }),
  );
  const css = [...`${table}${split}`.matchAll(/<style[^>]*>([^]*?)<\/style>/g)].map((style) => style[1]).join("\n");
  // every kind of rule is there: the phone form, two texts of a cell, columns that leave, a split that stacks
  for (const own of ["> .k2-fbar:last-child", "--k2-pair-on", "[data-steps=", "> .k2-row:last-child"]) expect(css).toContain(own);
  expect(listedClasses(postcss.parse(css))).toEqual([]);
});
