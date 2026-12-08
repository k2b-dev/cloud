import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// A row's end (Fact end) opens a third column on the server already: every row of that list has an end cell beside its
// value's cell (`k2-fact-main`), empty where a row has none. A list without ends, an inline line and a calculation get
// no end cells and no third column.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-facts-ends-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Facts } = await import("./index");
const markup = (props: Parameters<typeof Facts>[0]) => renderToString(() => createComponent(Facts, props));
// the markup without the hydration keys, which count every component
const shape = (html: string) => html.replace(/ data-hk="[^"]*"/g, "");

test("a list with an end gives every row a value cell and an end cell", () => {
  const html = markup({
    fixedLabels: true,
    items: [
      { label: "Rechnungsbetrag", value: "", end: "1.240,00 €" },
      { label: "Kunde", value: "Campus-Café Nord", copy: "K-1042" },
    ],
  });
  expect(html).toMatch(/<dl[^>]*\sdata-ends=""/);
  expect(html.match(/class="k2-fact-main"/g)?.length).toBe(2);
  expect(html.match(/class="k2-fact-end"/g)?.length).toBe(2);
  expect(html).toMatch(/class="k2-fact-end"[^>]*>(<!--[^>]*-->)*1\.240,00 €/);
  // the copy button stays in the value's cell
  expect(html).toMatch(/class="k2-fact-main".*?Campus-Café Nord.*?<button.*?class="k2-fact-end"/);
});

test("a list without ends, an inline line and a calculation get no end cells", () => {
  const items = [
    { label: "Belegdatum", value: "Mo., 1. Dez." },
    { label: "Erfasst von", value: "Mara Lindqvist", copy: "Mara Lindqvist" },
  ];
  const plain = shape(markup({ fixedLabels: true, items }));
  expect(plain).not.toContain("data-ends");
  expect(plain).not.toContain("k2-fact-end");
  // an end has no place in an inline line or a calculation
  expect(shape(markup({ inline: true, items: items.map((item) => ({ ...item, end: "x" })) }))).not.toContain("k2-fact-end");
  expect(
    shape(markup({ items: [{ label: "Netto", value: "100,00 €", end: "x" }], total: { label: "Brutto", value: "119,00 €" } })),
  ).not.toContain("k2-fact-end");
});
