import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// A Combobox renders on the server as it renders first in the browser: the field with its text, its role and its
// closed list, "Leeren" in its place (unseen while the field is empty), the text under its name for a form, and no
// list: the list exists only while it is open.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-combobox-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Combobox, Field } = await import("./index");
const load = async () => ({ items: [] });

test("the server renders the field with its text, closed, with Leeren in its place and the text for a form", () => {
  const html = renderToString(() =>
    createComponent(Field, {
      name: "maker",
      label: "Hersteller",
      get children() {
        return createComponent(Combobox, { value: "Holzwerk Brandt", onChange: () => undefined, load });
      },
    }),
  );
  expect(html).toContain('data-k2-part="Combobox"');
  expect(html).toMatch(/<input[^>]*role="combobox"/);
  expect(html).toMatch(/<input[^>]*value="Holzwerk Brandt"/);
  expect(html).not.toMatch(/role="combobox"[^>]*aria-expanded="true"/);
  // the server's locale is English without a provider: "Clear"
  expect(html).toContain('aria-label="Clear"');
  expect(html).toMatch(/<input[^>]*type="hidden"[^>]*name="maker"[^>]*value="Holzwerk Brandt"/);
  expect(html).not.toContain('role="listbox"');
  expect(html).not.toMatch(/class="k2-input-end"[^>]*data-empty/);
});

test("an empty field keeps Leeren in its place, unseen", () => {
  const html = renderToString(() => createComponent(Combobox, { value: "", onChange: () => undefined, load, label: "Marke" }));
  expect(html).toMatch(/class="k2-input-end"[^>]*data-empty=""/);
  expect(html).toContain('aria-label="Marke"');
});
