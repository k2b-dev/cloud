import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// A head that condenses (RecordHead condense) is drawn full on the server: the first drawing in the browser is the same
// page, and the line comes only once a column scrolls. Its brief stands in the markup already, out of sight and
// hidden from assistive technology; a head that does not condense, or scrolls away (`Pane headScrolls`), has none.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-record-head-condense-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Pane, RecordHead, Workspace } = await import("./index");
type HeadProps = Parameters<typeof RecordHead>[0];
const markup = (head: HeadProps, headScrolls = false) =>
  renderToString(() =>
    createComponent(Workspace, {
      get children() {
        return createComponent(Pane, {
          label: "Beleg",
          headScrolls,
          get head() {
            return createComponent(RecordHead, head);
          },
          children: "Inhalt",
        });
      },
    }),
  );

test("the server draws the full head with its brief out of sight", () => {
  const html = markup({ name: "RE-2612-00004", condense: true, brief: "1.456,60 €", meta: "Rechnung an Kunsthandel Brunner" });
  expect(html).toMatch(/<header[^>]*class="k2-ohead"[^>]*data-condenses=""/);
  expect(html).not.toContain("data-condensed");
  expect(html).toMatch(/<span class="k2-ohead-brief" aria-hidden="true" inert[^>]*>(<!--[^>]*-->)*1\.456,60 €/);
  // the name stays the page's heading
  expect(html).toMatch(/<h1 class="k2-record-title"[^>]*>RE-2612-00004/);
});

test("a head that does not condense, or scrolls away, has no brief", () => {
  expect(markup({ name: "RE-2612-00004", brief: "1.456,60 €" })).not.toContain("k2-ohead-brief");
  const scrolls = markup({ name: "RE-2612-00004", condense: true, brief: "1.456,60 €" }, true);
  expect(scrolls).not.toContain("k2-ohead-brief");
  expect(scrolls).not.toContain("data-condenses");
});
