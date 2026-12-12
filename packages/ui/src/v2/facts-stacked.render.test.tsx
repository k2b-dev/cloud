import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: mkdtempSync(resolve(tmpdir(), "facts-stacked-")) });
const { Facts } = await import("./index");
test("stacked facts keep semantic pairs; inline and totals keep their own layout", () => {
  const items = [{ label: "Delivery contact", value: "Mira Chen" }];
  const render = (props: Parameters<typeof Facts>[0]) => renderToString(() => createComponent(Facts, props));
  const html = render({ items, stacked: true, fixedLabels: true });
  expect(html).toContain("data-stacked");
  expect(html).not.toContain("data-fixed");
  expect(html).toMatch(/<dl.*<dt[^>]*>Delivery contact<\/dt><dd/);
  expect(render({ items, stacked: true, inline: true })).not.toContain("data-stacked");
  expect(render({ items, stacked: true, total: { label: "Total", value: "1" } })).not.toContain("data-stacked");
  expect(render({ items })).not.toContain("data-stacked");
});
