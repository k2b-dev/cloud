import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// `Done` (approved 06.12.): nothing to do is a check in a green circle and no visible words. The server renders it
// whole, so the first paint already shows it; assistive technology hears "Nichts zu tun" in the language of the page,
// or the sentence the screen gives. The browser test measures its place (placeholders.browser.test.ts).

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-done-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Done } = await import("./index");
const { LocaleProvider } = await import("../intl/locale");

const markup = (locale: string, label?: string) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(Done, { label });
      },
    }),
  );

test("Done is a status with a hidden check and its words for assistive technology only", () => {
  const html = markup("de");
  expect(html).toContain('data-k2-part="Done"');
  expect(html).toContain('role="status"');
  expect(html).toMatch(/<svg[^>]*data-name="done"[^>]*aria-hidden="true"/);
  expect(html).toContain('<circle class="k2-ill-front"');
  expect(html).not.toContain("stroke-dasharray");
  expect(html).toMatch(/<span[^>]*class="k2-hidden-text"[^>]*>Nichts zu tun<\/span>/);
  // no visible words, no way out: the hidden words are the only text
  expect(html.replace(/<span[^>]*class="k2-hidden-text"[^>]*>[^<]*<\/span>/, "").replace(/<[^>]*>/g, "")).toBe("");
  expect(html).not.toMatch(/<(button|a)\b/);
});

test("Done says its words in the language of the page, or the sentence the screen gives", () => {
  expect(markup("en")).toContain(">Nothing to do</span>");
  expect(markup("de", "Jede Zahlung ist zugeordnet.")).toMatch(/class="k2-hidden-text"[^>]*>Jede Zahlung ist zugeordnet\.<\/span>/);
});
