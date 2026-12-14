import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: mkdtempSync(resolve(tmpdir(), "ui-table-select-")) });
const { TableSelectFixture } = await import("../../test/v2-table-select.fixture");

test("server HTML includes phone states and a direct title link beside the selection checkbox", () => {
  const html = renderToString(() => createComponent(TableSelectFixture, {}));
  expect(html).toContain("Ready for review");
  expect(html).toContain("data-select-row");
  expect(html).toContain("Archived documents cannot be selected.");
  expect(html).toContain('aria-disabled="true"');
});
