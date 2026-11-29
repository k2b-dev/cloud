import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import type { Block } from "./schema";

const root = mkdtempSync(resolve(tmpdir(), "k2b-cloud-gustav-kinds-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { BlockTree } = await import("./BlockTree");
const { LocaleProvider } = await import("@k2b/ui");
const { descriptionTable } = await import("../descriptions/description-table");

/** The server's first picture of a result in the conversation. */
const draw = (blocks: Block[]) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(BlockTree, { blocks, host: "result", locale: "de", timeZone: "Europe/Berlin" });
      },
    }),
  );

test("a table shows a titled reference as a link through Cloud, an untitled one as the neutral word, and its sum row", () => {
  const html = draw([
    {
      kind: "Table",
      title: "Rechnungen",
      columns: [
        { path: ["number"], label: "Nr." },
        { path: ["customer"], label: "Kunde", type: "ref" },
        { path: ["amount"], label: "Betrag (EUR)", type: "number" },
      ],
      rows: [
        { number: "R-1", customer: { type: "finance.customer", id: "c/1", title: "Bäckerei Roth" }, amount: 120 },
        { number: "R-2", customer: { type: "contacts.contact", id: "c2" }, amount: 80 },
      ],
      footer: { number: "Summe", amount: 200 },
    },
  ]);
  expect(html).toMatch(/<a class="k2b-reference" data-reference="page" href="\/open\/finance\.customer\/~c%2F1"[^>]*>.*Bäckerei Roth<\/a>/);
  expect(html).toContain("Nicht verfügbar");
  expect(html).not.toContain("/~c2");
  expect(html).toContain("k2b-data-table__footer-cell");
  expect(html).toContain("Summe");
});

test("an explorer stands in the result with its title and its charts' place from the first frame", () => {
  const html = draw([
    {
      kind: "Explorer",
      title: "Lager",
      columns: [
        { id: "product", type: "text" },
        { id: "stock", type: "number" },
      ],
      rows: [
        { product: "A", stock: 2 },
        { product: "B", stock: 3 },
      ],
      views: [{ id: "bar", label: "Bestand", kind: "bar", x: "product", y: "stock" }],
    },
  ]);
  expect(html).toContain("Lager");
  expect(html).toContain("Bestand");
  // drawn on the server, so the first frame is the final one
  expect(html).toContain('class="k2b-chart-explorer');
  expect(html).toContain("data-cloud-chart-server");
  expect(html).toContain('data-chart-kind="bar"');
});

test("a description's reference becomes an open link only with a well-formed type, so no path can leave /open", () => {
  const spec = {
    block: "table",
    columns: [{ id: "c0", label: "Kunde" }],
    rows: [{ c0: "Roth" }, { c0: "Trick" }],
    refs: { "0": { c0: { type: "finance.customer", id: "k1" } }, "1": { c0: { type: "a/../../api/x", id: "y" } } },
  };
  const table = descriptionTable(spec);
  const cell = (index: number) =>
    renderToString(() =>
      table.renderCell!({ row: table.rows[index]!, col: table.columns[0]!, value: table.rows[index]!.cells.c0, render: String }),
    );
  expect(cell(0)).toContain('href="/open/finance.customer/~k1"');
  expect(cell(1)).toBe("Trick");
});
