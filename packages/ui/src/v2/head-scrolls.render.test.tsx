import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// `Pane headScrolls` on the server: the head stands first in the column, its line is there unseen and `inert` (no Tab
// stop before any script), and a fact repeats in the line only with a text or a number. A phone's sheet keeps its head
// in its place, so its grip and its swipe keep their head. The browser's side: head-scrolls.browser.test.ts.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-head-scrolls-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Pane, RecordHead, Text } = await import("./index");
const markup = (sheet: boolean) =>
  renderToString(() =>
    createComponent(Pane, {
      label: "Einlieferung",
      detail: true,
      headScrolls: true,
      back: { label: "Einlieferungen", href: "#" },
      ...(sheet ? { phone: "sheet" as const } : {}),
      get head() {
        return createComponent(RecordHead, {
          name: "Einlieferung EL-2611-00038",
          facts: [
            { label: "Stand", value: "Teilweise im Verkauf" },
            { label: "Listen", value: 3 },
            {
              label: "Vertrag",
              get value() {
                return createComponent(Text, { href: "#vertrag", children: "VT-2610-00012" });
              },
            },
          ],
        });
      },
    }),
  );

test("the head stands first in the column with its line unseen and inert", () => {
  const html = markup(false);
  expect(html).toMatch(/^<section[^>]*\sdata-head-scrolls=""/);
  // the head's place is inside the column, the line in it out of reach from the start
  expect(html).toMatch(/class="k2-scroll"[^>]*><div class="k2-slot" data-slot="head"/);
  expect(html).toMatch(/<div class="k2-ohead-line" inert(="")?>/);
  // a text and a number repeat in the line; a link stays in the head alone
  const line = html.slice(html.indexOf("k2-ohead-line"), html.indexOf("<header"));
  expect(line).toContain("Teilweise im Verkauf");
  expect(line).toContain(">3<");
  expect(line).not.toContain("VT-2610-00012");
  expect(html.slice(html.indexOf("<header"))).toContain("VT-2610-00012");
});

test("a phone's sheet keeps its head in its place: no line, the head above the column", () => {
  const html = markup(true);
  expect(html).not.toContain("data-head-scrolls");
  expect(html).not.toContain("k2-ohead-line");
  expect(html).toMatch(/<div class="k2-slot" data-slot="head"[^>]*><header class="k2-ohead"/);
  expect(html.indexOf('data-slot="head"')).toBeLessThan(html.indexOf('class="k2-scroll"'));
});
