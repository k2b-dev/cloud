import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { MinimalLayoutProps } from "@k2b/cloud/ssr";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";

const root = mkdtempSync(resolve(tmpdir(), "mail-public-attachment-page-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { default: PublicAttachmentPage } = await import("./PublicAttachmentPage");
type State = Parameters<typeof PublicAttachmentPage>[0]["state"];

const page: { theme?: "light" | "dark" } = {};
const c = {
  get: (key: string) => (key === "page" ? page : {}),
  req: { raw: { headers: new Headers({ Cookie: "theme=dark", "Accept-Language": "de-CH" }), url: "https://cloud.test/share/mail" } },
} as unknown as MinimalLayoutProps["c"];
const render = (state: State) => renderToString(() => createComponent(PublicAttachmentPage, { c, locale: "de", state }));

describe("public attachment page", () => {
  test("before a protected attachment downloads: a plain form, the error at its field, no file named", () => {
    const html = render({ kind: "unlock", error: "Das Passwort stimmt nicht, oder der Link gilt nicht mehr." });

    // The page follows the saved preference through the document template, never a fixed theme.
    expect(page.theme).toBeUndefined();
    expect(html).toContain('class="k2-ui minimal-layout-main"');
    expect(html).toContain('<section class="mp-task" aria-labelledby="mp-task-title"');
    expect(html).toContain("Geschützter Anhang");
    expect(html).toContain("Anhang einer E-Mail");
    expect(html).toContain("Gib das Passwort ein, das du vom Absender bekommen hast.");
    // it unlocks without JavaScript: a plain post of `password` to the page's own address
    expect(html).toContain('<form method="post"');
    expect(html).toContain('name="password"');
    expect(html).toContain('type="password"');
    expect(html).toContain('autocomplete="current-password"');
    expect(html).toContain('maxlength="256"');
    // the password takes the focus as the page opens, from the server's markup (no island on this page)
    expect(html).toMatch(/<input[^>]*type="password"[^>]*autofocus|<input[^>]*autofocus[^>]*type="password"/);
    // the error carries its sign before its words
    expect(html).toMatch(/role="alert"[^>]*>(<!--[^>]*-->)*<i class="ti ti-alert-circle/);
    expect(html).toContain('type="submit"');
    expect(html).toContain("Download freigeben");
    // a wrong password comes back at the field, announced
    expect(html).toContain('role="alert"');
    expect(html).toContain("Das Passwort stimmt nicht, oder der Link gilt nicht mehr.");
    expect(html).toContain('<footer class="minimal-layout-footer">');
    expect(html).not.toContain("<style>");
  });

  test("unlocked: the file with its size and the download as the one action", () => {
    const html = render({
      kind: "ready",
      filename: "Mietvertrag-Entwurf.pdf",
      byteLength: 1_258_291,
      downloadHref: "/share/mail/attachments/tok",
    });
    expect(html).toContain("Mietvertrag-Entwurf.pdf");
    expect(html).toContain("1,2 MB · Anhang einer E-Mail");
    expect(html).toContain("ti-file-type-pdf");
    expect(html).toContain("Freigegeben. Der Download startet gleich.");
    expect(html).toContain('href="/share/mail/attachments/tok"');
    expect(html).toContain("Startet nichts? Dann tippe auf „Herunterladen“.");
    expect(html).not.toContain('name="password"');
  });

  test("a link that no longer works and one tried too often are pages with what to do, never bare text", () => {
    const gone = render({ kind: "gone" });
    expect(gone).toContain("Dieser Link gilt nicht mehr");
    expect(gone).toContain("Frag die Person, die dir die E-Mail geschickt hat, nach einem neuen.");
    expect(gone).not.toContain("<form");
    const limited = render({ kind: "limited" });
    expect(limited).toContain("Zu viele Versuche");
    expect(limited).toContain("Warte ein paar Minuten");
    expect(limited).not.toContain("<form");
  });
});
