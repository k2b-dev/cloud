import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// A button whose words change with a choice above it reserves the width of its other words (`reserve`).

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-button-reserve-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Button } = await import("./index");

test("the words in reserve take their room without being text or a name of the button", () => {
  const html = renderToString(() => createComponent(Button, { reserve: ["Send back", "Reject"], children: "Reject" }));
  const label = html.match(/<span class="k2-btn-label"[\s\S]*<\/button>/)?.[0] ?? "";
  expect(label).toContain('data-reserve="center"');
  expect([...label.matchAll(/<span[^>]*aria-hidden="true"[^>]*data-value="([^"]+)"[^>]*><\/span>/g)].map(([, words]) => words)).toEqual([
    "Send back",
    "Reject",
  ]);
  // only the words shown are text
  expect(label.replace(/<[^>]+>/g, "").trim()).toBe("Reject");
});

test("a button without words in reserve keeps its plain label", () => {
  const html = renderToString(() => createComponent(Button, { children: "Save" }));
  expect(html).not.toContain("data-reserve");
  expect(html).not.toContain("data-value");
});
