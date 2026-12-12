import { afterAll, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

setSystemTime(new Date("2026-12-10T12:00:00Z"));
afterAll(() => setSystemTime());
registerSsrTestPlugin({ dev: true, rootDir: mkdtempSync(resolve(tmpdir(), "ui-select-details-")) });
const { SelectDetailsFixture } = await import("../../test/v2-select-details.fixture");

test("server HTML puts authored ids on the visible controls and keeps the selected label concise", () => {
  const html = renderToString(() => createComponent(SelectDetailsFixture, {}));
  expect(html).toMatch(/<button[^>]*id="delivery-service"/);
  expect(html).toMatch(/<input[^>]*id="delivery-day"[^>]*type="text"/);
  expect(html).toMatch(/<div[^>]*id="delivery-handover"[^>]*role="radiogroup"/);
  expect(html).toMatch(/<div[^>]*id="delivery-notices"[^>]*role="group"/);
  expect(html.match(/id="delivery-service"/g)).toHaveLength(1);
  expect(html).not.toContain("A scheduled delivery");
  expect(html).not.toContain("3–5 days");
});
