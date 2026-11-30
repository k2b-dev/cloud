import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { MinimalLayoutProps } from "@k2b/cloud/ssr";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";

const root = mkdtempSync(resolve(tmpdir(), "mail-public-attachment-page-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { default: PublicAttachmentUnlockPage } = await import("./PublicAttachmentUnlockPage");

const page: { theme?: "light" | "dark" } = {};
const c = {
  get: (key: string) => (key === "page" ? page : {}),
  req: { raw: { headers: new Headers({ Cookie: "theme=dark", "Accept-Language": "de-CH" }), url: "https://cloud.test/share/mail" } },
} as unknown as MinimalLayoutProps["c"];

describe("public attachment unlock page", () => {
  test("uses semantic shared UI and the minimal preference root without leaking a hidden filename", () => {
    const html = renderToString(() =>
      createComponent(PublicAttachmentUnlockPage, {
        byteLength: 2048,
        c,
        error: "Das Passwort ist falsch.",
        filename: null,
        locale: "de-CH",
      }),
    );

    // The page follows the saved preference through the document template, never a fixed theme.
    expect(page.theme).toBeUndefined();
    expect(html).toContain("<main");
    expect(html).toContain("<section");
    expect(html).toContain("<header");
    // a v2 visitor page: the v2 scope, the installation at the top, the attachment's sign and its plain heading
    expect(html).toContain('class="k2-ui minimal-layout-main"');
    expect(html).toContain('class="mp-pub-col"');
    expect(html).toContain("Geschützter Anhang");
    expect(html).toContain("Anhang einer E-Mail");
    expect(html).toContain('<form method="post"');
    expect(html).toContain('name="password"');
    expect(html).toContain('type="password"');
    expect(html).toContain('autocomplete="current-password"');
    expect(html).toContain('maxlength="256"');
    expect(html).toContain('type="submit"');
    // a wrong password comes back at the field, announced
    expect(html).toContain('role="alert"');
    expect(html).toContain("Das Passwort ist falsch.");
    expect(html).toContain("2 KB · Gib das Passwort ein");
    expect(html).toContain('<footer class="minimal-layout-footer">');
    expect(html).toContain('aria-label="Sprache: Deutsch"');
    expect(html).not.toContain("private-name.txt");
    expect(html).not.toContain("<style>");
  });
});
