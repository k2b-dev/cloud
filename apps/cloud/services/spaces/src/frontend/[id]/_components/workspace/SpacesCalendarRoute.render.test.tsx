import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../../../../../packages/ui/test/ssr-test-plugin";

const root = mkdtempSync(join(tmpdir(), "spaces-calendar-render-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: SpaceScreen } = await import("./SpaceScreen");
const { spaceScreenProps } = await import("./space-screen.fixture");
const { LocaleProvider } = await import("@k2b/ui");

/** The words of the line above the calendar in the first picture of the server, or nothing without a line. */
const lineOf = (address: string) => {
  const html = renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "en",
      get children() {
        return createComponent(SpaceScreen, spaceScreenProps(`/app/spaces/Space1?view=calendar&cv=week&cd=2026-10-15${address}`));
      },
    }),
  );
  let words: string | undefined;
  new HTMLRewriter()
    .on(".sp-cal-line", {
      element() {
        words = "";
      },
      text(chunk) {
        words += chunk.text;
      },
    })
    .transform(html);
  return { words: words?.replace(/\s+/g, " ").trim(), hasHead: html.includes("k2-tcal-head"), html };
};

test("the first picture of the server has the line when it is needed, and none otherwise", () => {
  const none = lineOf("");
  expect([none.words, none.hasHead]).toEqual([undefined, true]);
  expect(none.html).toContain('aria-label="Filter entries"');
  expect(none.html).toContain('aria-label="Color entries by: Tags"');
  expect(lineOf("&overdue=3").words).toBe("3 overdue");
  const filtered = lineOf("&cpriority=urgent&ccolor=person");
  expect(filtered.words).toMatch(/^Priority is Urgent ?Reset ?\d+ entr(y|ies)$/);
  expect(filtered.html).toContain('aria-label="Filter entries: 1 filter set"');
  expect(filtered.html).toContain('aria-label="Color entries by: Person"');
  expect(lineOf("&cpriority=high&overdue=1").words).toMatch(/^1 overdue ?Priority is High/);
  // Events alone are never overdue.
  expect(lineOf("&ctype=event&overdue=3").words).toMatch(/^Kind is Events/);
  expect(lineOf("&ctags=Tag003&cpriority=low").words).toContain("Nothing here with this filter");
});
