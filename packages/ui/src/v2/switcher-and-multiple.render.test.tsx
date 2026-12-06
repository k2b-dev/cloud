import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// Two looks the server draws as the browser draws them first: a menu that switches between peers ends in the up and
// down sign instead of the chevron, and a select with several values is one line of the chosen words in the order of
// its options, with one entry per value for a form.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-switcher-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Field, Menu, Select } = await import("./index");

test("a menu that switches ends in the up and down sign; a menu of deeds keeps its chevron", () => {
  const items = [{ label: "Werkstatt", onClick: () => undefined }];
  const switcher = renderToString(() => createComponent(Menu, { switches: true, items, children: "Werkstatt" }));
  const deeds = renderToString(() => createComponent(Menu, { items, children: "Neu" }));
  expect(switcher).toContain('data-name="selector"');
  expect(switcher).not.toContain('data-name="chevron-down"');
  expect(deeds).toContain('data-name="chevron-down"');
});

test("a select with several values shows their words in the options' order and sends one entry each", () => {
  const html = renderToString(() =>
    createComponent(Field, {
      name: "pflicht",
      label: "Pflicht",
      get children() {
        return createComponent(Select, {
          multiple: true,
          value: ["pdf", "ust"],
          onChange: () => undefined,
          options: [
            { value: "ust", label: "USt" },
            { value: "brutto", label: "Brutto" },
            { value: "pdf", label: "PDF" },
          ],
        });
      },
    }),
  );
  expect(html).toContain("USt, PDF");
  expect(html.match(/<input type="hidden" name="pflicht"/g)).toHaveLength(2);
  // the core form input carries no name, so the form gets the entries alone
  expect(html).not.toMatch(/data-slot="select-form-input"[^>]*name="pflicht"/);
});
