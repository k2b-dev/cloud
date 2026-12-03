import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// `Pane print` makes the column the page's print region on the server too; without it no pane is one. The marks on
// the way up to the page come in the browser (pane-print.browser.test.ts).

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-pane-print-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Pane } = await import("./index");
const markup = (print?: boolean) =>
  renderToString(() => createComponent(Pane, { label: "Unterhaltung", ...(print === undefined ? {} : { print }) }));

test("a pane set to print is the print region, and only then", () => {
  expect(markup(true)).toMatch(/^<section[^>]*\sdata-print-region=""/);
  expect(markup(false)).not.toContain("data-print-region");
  expect(markup()).not.toContain("data-print-region");
  // nothing on the way is marked on the server: the page is the browser's
  expect(markup(true)).not.toContain("data-k2-print-path");
});
