import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// A split that is all its column holds, on the server: the column says so (`data-split-only`), so from 768 px each of
// the split's panes scrolls on its own from the first picture (v2.css). Anything else in the column, a foot, or a split
// deeper in the content leaves the column in one piece. The browser's side: split-scroll.browser.test.ts.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-split-only-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Pane, Section, Text } = await import("./index");
const split = () =>
  createComponent(Pane.Split, {
    get children() {
      return [
        createComponent(Pane, { label: "Dokument", children: "Seite" }),
        createComponent(Pane, { label: "Angaben", children: "Fakten" }),
      ];
    },
  });
/** The outer column's scroller: the first in the markup, as the outer pane has no head. */
const column = (children: () => JSX.Element, more: { foot?: JSX.Element } = {}) =>
  renderToString(() =>
    createComponent(Pane, {
      label: "Rechnung",
      ...more,
      get children() {
        return children();
      },
    }),
  ).match(/<div class="k2-scroll"[^>]*>/)?.[0];

test("a split that is all its column holds marks the column", () => {
  expect(column(split)).toContain("data-split-only");
});

test("anything else in the column, a foot, or a split deeper in it leaves the column in one piece", () => {
  expect(column(() => [createComponent(Text, { children: "Offen 1.456,60 €" }), split()])).not.toContain("data-split-only");
  expect(column(split, { foot: "Speichern" })).not.toContain("data-split-only");
  expect(
    column(() =>
      createComponent(Section, {
        title: "Belege",
        get children() {
          return split();
        },
      }),
    ),
  ).not.toContain("data-split-only");
});
