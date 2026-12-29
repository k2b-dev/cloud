import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import type { ResourceApiKey } from "./ResourceApiKeys";

registerSsrTestPlugin({ dev: true, rootDir: mkdtempSync(join(tmpdir(), "resource-api-keys-v2-")) });
const { ResourceApiKeys } = await import("./v2");
const { LocaleProvider } = await import("@k2b/ui");

const render = (id?: string, initialKeys: ResourceApiKey[] = []) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "en",
      get children() {
        return createComponent(ResourceApiKeys, {
          id,
          initialKeys,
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

test("a key says what stops it, and a key that works says nothing", () => {
  const key = (state: ResourceApiKey["state"]): ResourceApiKey => ({
    id: crypto.randomUUID(),
    serviceAccountId: crypto.randomUUID(),
    name: "Import",
    kind: "api_token",
    status: "active",
    state,
    tokenPrefix: "test",
    scopes: [],
    permission: "read",
    expiresAt: null,
    lastUsedAt: null,
    createdBy: null,
    createdAt: "2026-10-17T12:00:00.000Z",
    revokedAt: null,
    revokedBy: null,
  });
  const shown = render(undefined, [key("active"), key("account_disabled"), key("expired")]);
  expect(shown.split("Account disabled")).toHaveLength(2);
  expect(shown.split("Expired")).toHaveLength(2);
  expect(shown).not.toContain(">Active<");
});
