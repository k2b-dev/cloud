import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../../ui/test/ssr-test-plugin";

const root = mkdtempSync(resolve(tmpdir(), "grids-public-document-page-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { PublicDocumentShare } = await import("./PublicDocumentShare");

const file = {
  filename: "RE-2026-0182.pdf",
  kind: "PDF",
  sentence: "Rechnung · shared by Jonas Kern",
  size: "84 kB",
  issued: "Fri, 11/27/2026",
  validUntil: "Wed, 12/02",
  left: "4 days left",
  endsToday: false,
  downloadHref: "/share/grids/documents/gdl_test/download",
};

describe("public document share page", () => {
  test("stands in the Empfang frame's document column on v2, the found file and the dead link alike", async () => {
    const source = await Bun.file(new URL("./page.tsx", import.meta.url)).text();

    expect(source.match(/<MinimalLayout c=\{c\} ui="v2" reception=\{\{ width: "document" \}\}>/g)).toHaveLength(2);
    // the frame's plate names the installation: the page reads no name of its own for it
    expect(source).not.toContain("publicOrg");
    expect(source).not.toContain('c.get("page").theme = "light"');
    expect(source).not.toContain("<LocaleProvider");
  });

  test("is the column's content: the file with its sentence, three facts, its first page and the download", () => {
    const html = renderToString(() => createComponent(PublicDocumentShare, { document: file }));
    // no frame, head or footer of its own: the plate, the column and the footer are MinimalLayout's
    expect(html).not.toContain('data-k2-part="Workspace"');
    expect(html).not.toContain('data-k2-part="Pane"');
    expect(html).not.toContain("<main");
    expect(html).toContain('<article class="gp-pubdoc"');
    expect(html).toContain(">RE-2026-0182.pdf</h1>");
    expect(html).toContain("Rechnung · shared by Jonas Kern");
    expect(html).toContain("ti-file-type-pdf");
    expect(html).toContain("gp-pub-a4");
    for (const fact of ["Size", "84 kB", "Issued", "Fri, 11/27/2026", "Link valid until", "Wed, 12/02", " · 4 days left"])
      expect(html).toContain(fact);
    // one task: the head's download on a wide column and the phone's under the head, both saving the file
    expect(html.match(/href="\/share\/grids\/documents\/gdl_test\/download"/g)).toHaveLength(2);
    expect(html).toContain("download");
    expect(html).toContain("Download");
    // no v1 card, no application chrome, no embedded viewer
    expect(html).not.toContain("k2b-paper");
    expect(html).not.toContain("AppWorkspace");
    expect(html).not.toContain("<iframe");
  });

  test("a link on its last day says until when, in amber", () => {
    const html = renderToString(() =>
      createComponent(PublicDocumentShare, { document: { ...file, left: "until 18:00 today", endsToday: true } }),
    );
    expect(html).toContain("data-ends-today");
    expect(html).toContain(" · until 18:00 today");
  });

  test("an expired or revoked link says so in one sentence with the way forward, without a download", () => {
    const html = renderToString(() => createComponent(PublicDocumentShare, {}));
    expect(html).toContain(">This link no longer works</h1>");
    expect(html).toContain("Ask the person who sent you the link for a new one.");
    expect(html).toContain("ti-link-off");
    expect(html).not.toContain("/download");
  });

  test("a non-PDF share shows its format in its sign and no page", () => {
    const html = renderToString(() =>
      createComponent(PublicDocumentShare, { document: { ...file, filename: "payments.csv", kind: "CSV" } }),
    );
    expect(html).toContain("payments.csv");
    expect(html).toContain("ti-file-type-csv");
    expect(html).not.toContain("gp-pub-a4");
  });
});
