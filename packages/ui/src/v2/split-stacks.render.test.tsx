import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// A split of ordinary columns inside a column, on the server: its room (every column at its minimum, with the lines
// between them) and the rule that stacks it below that room are in the first picture, so nothing moves when the page
// comes alive (#6118). A split that holds a detail keeps its columns beside each other. The browser's side:
// split-stacks.browser.test.ts.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-split-stacks-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Pane } = await import("./index");
const inColumn = (detail: boolean) =>
  renderToString(() =>
    createComponent(Pane, {
      label: "Vorgang",
      get children() {
        return createComponent(Pane.Split, {
          get children() {
            return [
              createComponent(Pane, { label: "Posten", width: { min: 320, default: 380 }, children: "Posten 1" }),
              createComponent(Pane, { label: "Auftrag", detail, children: "Auftrag A-2612-0031" }),
            ];
          },
        });
      },
    }),
  );

test("a split inside a column stacks below its columns' minimums with the lines between them: 320 + 1 + 400 px", () => {
  const html = inColumn(false);
  expect(html.match(/<div class="k2-split"[^>]*>/)?.[0]).toContain("data-flows");
  expect(html).toContain("(width < 721px)");
});

test("a split that holds a detail keeps its columns beside each other", () => {
  const html = inColumn(true);
  expect(html.match(/<div class="k2-split"[^>]*>/)?.[0]).not.toContain("data-flows");
  expect(html).not.toContain("data-k2-rule");
});

test("a phone stack has a separate history key from its pane", () => {
  const html = renderToString(() =>
    createComponent(Pane.Split, {
      scrollKey: "stack",
      get children() {
        return createComponent(Pane, { label: "Items", scrollKey: "column", children: "Order" });
      },
    }),
  );
  expect(html.match(/<div class="k2-split"[^>]*>/)?.[0]).toContain('data-scroll-preserve="stack"');
  expect(html.match(/<div class="k2-scroll"[^>]*>/)?.[0]).toContain('data-scroll-preserve="column"');
});
