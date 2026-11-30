import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// A day bar draws on the server what the browser draws: each span at its share of the hours, now as a line at its
// share, the hours under it, and one name for the whole picture.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-day-bar-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { DayBar } = await import("./index");
const markup = (now?: number) =>
  renderToString(() =>
    createComponent(DayBar, {
      label: "Heute, 07 bis 20 Uhr: 2 Termine",
      from: 7,
      to: 20,
      now,
      spans: [
        { start: 8.5, end: 9.5, label: "Teamrunde", color: "#2563eb" },
        // starts before the bar and ends after it: cut at its edges
        { start: 5, end: 22, label: "Bereitschaft" },
      ],
    }),
  );

test("spans and now stand at their share of the hours, cut at the bar's edges", () => {
  const html = markup(13.5);
  expect(html).toContain('role="img"');
  expect(html).toContain('aria-label="Heute, 07 bis 20 Uhr: 2 Termine"');
  // 8.5 h is 1.5 of 13 hours: 11.538…%
  expect(html).toMatch(/--k2-from:\s*11\.53\d*%/);
  expect(html).toMatch(/--k2-from:\s*0%/);
  expect(html).toMatch(/calc\(100% - 0%\)/);
  // now at 13.5 h: 6.5 of 13 hours
  expect(html).toMatch(/<b[^>]*--k2-from:\s*50%/);
  expect([...html.matchAll(/<span>(\d\d)<\/span>/g)].map((match) => match[1])).toEqual(["07", "10", "13", "16", "20"]);
});

test("without now, or with now outside its hours, no line", () => {
  expect(markup()).not.toContain("<b");
  expect(markup(21)).not.toContain("<b");
});
