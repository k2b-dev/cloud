import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import type { Block } from "./schema";

const root = mkdtempSync(resolve(tmpdir(), "k2b-cloud-external-link-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { BlockTree } = await import("./BlockTree");
const { descriptionTable } = await import("../descriptions/description-table");
const { LocaleProvider } = await import("@k2b/ui");

const drawn = (block: Block) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(BlockTree, { blocks: [block], host: "result", locale: "de", timeZone: "Europe/Berlin" });
      },
    }),
  );
const anchor = (html: string) => html.match(/<a\b[^>]*>[\s\S]*?<\/a>/)?.[0] ?? "";

// A view's words may come from a model or an app: a link that leaves Cloud names its host, on screen and to a
// screen reader, so "Rechnung öffnen" cannot pass as one of Cloud's own pages.
test("a Link block to an https: address shows its host and an arrow, and its accessible name carries the host", () => {
  const link = anchor(drawn({ kind: "Link", label: "Rechnung öffnen", href: "https://pay.example.net/inv/17" }));
  expect(link).toContain('aria-label="Rechnung öffnen (pay.example.net)"');
  expect(link).toContain('target="_blank"');
  expect(link).toContain("pay.example.net");
  expect(link).toContain("ti ti-arrow-up-right");
});

test("a Link block to a Cloud path stays a plain link in the same tab", () => {
  const link = anchor(drawn({ kind: "Link", label: "Rechnung", href: "/open/finance.invoice/~inv_17" }));
  expect(link).not.toContain("aria-label");
  expect(link).not.toContain("target=");
  expect(link).not.toContain("ti-arrow-up-right");
});

test("a table row that leads outside Cloud shows the host instead of a plain Open; a Cloud row keeps Open", () => {
  const table = descriptionTable(
    { columns: [{ id: "name", header: "Name" }], rows: [{ name: "Extern" }, { name: "Intern" }] },
    { hrefs: ["https://evil.example.com/login", "/grids/lager/r/1"], header: "Ziel", label: "Öffnen" },
  );
  const cell = (key: string) =>
    renderToString(
      () =>
        table.renderCell?.({
          row: { key, cells: {} },
          col: table.columns.at(-1)!,
          value: null,
          render: (value: unknown) => String(value),
        } as never) as JSX.Element,
    );
  const outside = anchor(cell("0"));
  expect(outside).toContain('aria-label="Öffnen (evil.example.com)"');
  expect(outside).toContain("evil.example.com");
  expect(outside).toContain("ti ti-arrow-up-right");
  expect(outside).toContain('target="_blank"');
  const inside = anchor(cell("1"));
  expect(inside).toContain("Öffnen");
  expect(inside).not.toContain("aria-label");
  expect(inside).not.toContain("ti-arrow-up-right");
});

test("a port other than the default stays in the host a link names", () => {
  const link = anchor(drawn({ kind: "Link", label: "Bericht", href: "https://reports.example.com:8443/q3" }));
  expect(link).toContain('aria-label="Bericht (reports.example.com:8443)"');
});

test("Markdown in a Text block links only to https: addresses and Cloud paths, as a Link block does", () => {
  const html = drawn({
    kind: "Text",
    format: "markdown",
    text: "[Rechnung öffnen](http://evil.example.com/login), [Bericht](https://reports.example.com/q3) und [Aufgabe](/open/spaces.task/~t1)",
  });
  expect(html).toContain("Rechnung öffnen");
  expect(html).not.toContain("http://evil.example.com");
  expect(html).toContain('href="https://reports.example.com/q3"');
  expect(html).toContain('href="/open/spaces.task/~t1"');
});
