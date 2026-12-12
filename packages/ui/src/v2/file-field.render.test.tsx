import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: mkdtempSync(resolve(tmpdir(), "ui-file-field-")) });
const { FileFieldFixture } = await import("../../test/v2-file-field.fixture");

test("server HTML connects file picker labels and feedback, including an inherited lock", () => {
  const html = renderToString(() => createComponent(FileFieldFixture, {}));
  expect(html).toContain("Attach the project brief.");
  expect(html).toContain("aria-labelledby=");
  expect(html).toContain("aria-describedby=");
  expect(html.match(/<button[^>]*disabled[^>]*>/g)).toHaveLength(1);
  expect(html.match(/<input[^>]*disabled[^>]*>/g)).toHaveLength(1);
});
