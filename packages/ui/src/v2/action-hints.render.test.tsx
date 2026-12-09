import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: mkdtempSync(resolve(tmpdir(), "ui-action-hints-")) });
const { Button, Chip, menuKeys } = await import("./index");

test("chip titles already accompany the server's visible word", () => {
  expect(renderToString(() => createComponent(Chip, { status: "ok", title: "All checks complete", children: "Ready" }))).toContain(
    'title="All checks complete"',
  );
});

test("buttons opt into shared keycaps; ordinary and icon-only buttons keep their markup", () => {
  expect(renderToString(() => createComponent(Button, { children: "Save", keys: menuKeys("mod+s") }))).toContain('data-k2-part="Kbd"');
  expect(renderToString(() => createComponent(Button, { children: "Save" }))).not.toContain('data-k2-part="Kbd"');
  expect(renderToString(() => createComponent(Button, { label: "Save", icon: "device-floppy", keys: menuKeys("mod+s") }))).not.toContain(
    'data-k2-part="Kbd"',
  );
});
