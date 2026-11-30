import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// `FilterBar end`: what stands at the end of the filters' line on a wide screen (a table view's count, order and kind),
// in the line's own end place, so one line holds filters and tools without a second bar and its second hairline.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-filter-bar-end-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { FilterBar } = await import("./index");
const { defineListQuery, field } = await import("./list-query");

const query = defineListQuery({
  key: "test.end",
  fields: { status: field.choice({ label: "Status", options: [{ value: "open", label: "Offen" }] }) },
  sort: { options: { due: { label: "Fällig" } }, default: { field: "due", direction: "asc" } },
});
const state = query.parse("").state;
const markup = (end?: string) =>
  renderToString(() => createComponent(FilterBar, { query, state, onChange: () => {}, ...(end ? { end } : {}) }));

test("the end stands in the line's end place, after the statements", () => {
  const html = markup("214 Rechnungen");
  const end = html.indexOf('class="k2-fbar-end"');
  expect(end).toBeGreaterThan(html.indexOf("k2-fbar-flow"));
  expect(html.slice(end)).toContain("214 Rechnungen");
});

test("without an end the line has no end place", () => {
  expect(markup()).not.toContain("k2-fbar-end");
});
