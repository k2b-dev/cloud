import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PanesLayout } from "@k2b/ui";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";
import type { ComposePreview } from "../../contracts";

const root = mkdtempSync(join(tmpdir(), "mail-composer-editor-render-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const [{ default: MailComposerEditor }, { LocaleProvider }] = await Promise.all([import("./MailComposerEditor.tsx"), import("@k2b/ui")]);
const History = () => "Earlier message";

const panes = (active: string, ...items: string[]): PanesLayout => ({
  version: 2,
  root: { type: "group", items, active },
});

const renderEditor = (
  format: "plain" | "markdown",
  value: PanesLayout,
  history = false,
  preview: ComposePreview | null = null,
  options: { locale?: "en" | "de"; previewError?: string } = {},
) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: options.locale ?? "en",
      get children() {
        return createComponent(MailComposerEditor, {
          format: () => format,
          body: () => "Draft body",
          onBodyInput: () => undefined,
          editable: () => true,
          completions: () => [],
          panes: () => value,
          onPanesChange: () => undefined,
          preview: () => preview,
          previewError: () => options.previewError,
          previewPending: () => false,
          onRetryPreview: () => undefined,
          onEditorReady: () => undefined,
          history: history ? () => createComponent(History, {}) : undefined,
        });
      },
    }),
  );

describe("MailComposerEditor", () => {
  test("adds conversation history beside the plain-text editor", () => {
    const html = renderEditor("plain", panes("history", "editor", "history"), true);

    expect(html).toContain("Write");
    expect(html).toContain("History");
    expect(html).toContain("Earlier message");
    expect(html).not.toContain("Preview");
  });

  test.each([
    ["en", "Preparing draft..."],
    ["de", "Entwurf wird vorbereitet…"],
  ] as const)("reserves one standalone plain editor until its browser module loads (%s)", (locale, title) => {
    const html = renderEditor("plain", panes("editor", "editor"), false, null, { locale });

    expect(html.match(/class="k2b-placeholder /g)).toHaveLength(1);
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain(title);
    expect(html).not.toContain('contenteditable="true"');
    expect(html).not.toContain('role="tablist"');
    expect(html).not.toContain("History");
    expect(html).not.toContain("Preview");
  });

  test("keeps preview and adds history for a Markdown conversation", () => {
    const html = renderEditor("markdown", panes("preview", "editor", "preview", "history"), true);

    expect(html).toContain("Write");
    expect(html).toContain("Preview");
    expect(html).toContain("History");
    expect(html).toContain("Preparing preview...");
    expect(html).not.toContain("Earlier message");
    expect(html).not.toContain("Updating");
  });

  test("removes the browser body margin from the HTML preview", () => {
    const html = renderEditor("markdown", panes("preview", "preview"), false, {
      html: "<p>Preview body</p>",
      text: "Preview body",
      formattingWarnings: [],
    });

    expect(html).toContain("body{margin:0}");
    expect(html).toContain("Preview body");
    expect(html).not.toContain("Email leaves out");
  });

  test("shows the server's logo image and lets the preview load images only from data: URLs", () => {
    const logo =
      '<img src="data:image/png;base64,aGVsbG8=" alt="Example Team" width="200" height="67" style="display:block;border:0;height:auto;max-width:100%">';
    const html = renderEditor("markdown", panes("preview", "preview"), false, {
      html: `<p>Kind regards</p>${logo}`,
      text: "Kind regards\n\nExample Team",
      formattingWarnings: [],
    });
    const srcdoc = /<iframe[^>]* srcdoc="([^"]*)"/
      .exec(html)?.[1]
      ?.replaceAll("&quot;", '"')
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&amp;", "&");

    expect(srcdoc).toContain("content=\"default-src 'none'; img-src data:; style-src 'unsafe-inline'\"");
    expect(srcdoc?.indexOf("Content-Security-Policy")).toBeLessThan(srcdoc?.indexOf("<img") ?? 0);
    expect(srcdoc).toContain('alt="Example Team" width="200" height="67"');
    expect(srcdoc).not.toMatch(/src=["']https?:/i);
  });

  test("lists the formatting that email leaves out below the preview, in English and German", () => {
    const preview: ComposePreview = {
      html: "<p>Preview body</p>",
      text: "Preview body",
      formattingWarnings: [
        { code: "ignored_mailbox_css", property: "font-family" },
        { code: "ignored_mailbox_css" },
        { code: "unsupported_element", element: "small" },
        { code: "unsupported_attribute", element: "div", attribute: "style" },
        { code: "unsupported_attribute", element: "span", attribute: "class" },
        { code: "unsupported_link", element: "a" },
      ],
    };
    const english = renderEditor("markdown", panes("preview", "preview"), false, preview);
    expect(english).toContain("Email leaves out some formatting of this message.");
    expect(english).toContain("The mailbox email design sets font-family to a value email no longer accepts. Mail ignores it.");
    expect(english).toContain("Mail uses the built-in design because the mailbox email design cannot be applied.");
    expect(english).toContain("&lt;small> is not supported and was removed. Its text stays.");
    expect(english).toContain("Inline styles on &lt;div> were removed.");
    expect(english).toContain("The class attribute was removed from &lt;span>.");
    expect(english).toContain("A link address that email does not support was removed.");
    expect(english.indexOf("<iframe")).toBeLessThan(english.indexOf("Email leaves out"));

    const german = renderEditor("markdown", panes("preview", "preview"), false, preview, { locale: "de" });
    expect(german).toContain("Ein Teil der Formatierung dieser Nachricht wird in der E-Mail weggelassen.");
    expect(german).toContain("Das E-Mail-Design des Postfachs setzt font-family auf einen Wert, den E-Mails nicht mehr zulassen.");
    expect(german).toContain("Mail verwendet das integrierte Design, weil sich das E-Mail-Design des Postfachs nicht anwenden lässt.");
    expect(german).toContain("Das Attribut class wurde von &lt;span> entfernt.");
  });

  test("shows a failed preview in place of the outdated one, with its reason and a retry, in English and German", () => {
    const outdated = { html: "<p>Outdated preview</p>", text: "Outdated preview", formattingWarnings: [] };
    const english = renderEditor("markdown", panes("preview", "preview"), false, outdated, {
      previewError: "This message is too complex to render safely. Shorten it or simplify its formatting.",
    });
    expect(english).toContain('role="alert"');
    expect(english).toMatch(/k2b-placeholder__title[^>]*>Preview not created</);
    expect(english).toContain("This message is too complex to render safely. Shorten it or simplify its formatting. You can ");
    expect(english).toContain(">try again<");
    expect(english).not.toContain("Outdated preview");

    const german = renderEditor("markdown", panes("preview", "preview"), false, outdated, {
      locale: "de",
      previewError: "Diese Nachricht ist zu komplex, um sie sicher darzustellen. Kürze sie oder vereinfache die Formatierung.",
    });
    expect(german).toMatch(/k2b-placeholder__title[^>]*>Vorschau nicht erstellt</);
    expect(german).toContain("Diese Nachricht ist zu komplex");
    expect(german).toContain(">erneut versuchen<");
    expect(german).not.toContain("Outdated preview");
  });

  test("does not repeat the generic preview failure as its own reason", () => {
    const html = renderEditor("markdown", panes("preview", "preview"), false, null, { previewError: "Preview could not be rendered" });
    expect(html.match(/Preview not created/g)).toHaveLength(1);
    expect(html).not.toContain("Preview could not be rendered");
    expect(html).toContain(">try again<");
  });
});
