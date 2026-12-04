import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";

registerSsrTestPlugin({ dev: true, rootDir: mkdtempSync(join(tmpdir(), "resource-api-keys-v2-")) });
const { ResourceApiKeys } = await import("./v2");
const { LocaleProvider } = await import("@k2b/ui");

const render = (id?: string) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "en",
      get children() {
        return createComponent(ResourceApiKeys, {
          id,
          initialKeys: [],
          createKey: () => Promise.reject(new Error("unused")),
          revokeKey: () => Promise.resolve(),
        });
      },
    }),
  );

/** The opening tag of the component's outer section. */
const outer = (html: string) => /<section[^>]*data-k2-part="Section"[^>]*>/.exec(html)?.[0] ?? "";

test("an id lands on the outer section, so an old address can jump to the API keys", () => {
  expect(outer(render("api-keys"))).toContain('id="api-keys"');
});

test("without an id the outer section carries none", () => {
  const tag = outer(render());
  expect(tag).not.toBe("");
  expect(tag).not.toMatch(/\sid=/);
});
