import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { launchBrowser, launchHookMs } from "../../ui/test/browser";
import { textOfHtml } from "./html-text";

// The server reads named characters from a list and the browser from its own, so both must know the same names: a text
// that a formula writes is then the same in the first picture of a page and after it. Runs in Chromium and WebKit.

let browser: Browser;
let script: string;
beforeAll(async () => {
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "html-text.ts")],
    target: "browser",
    conditions: ["browser"],
    format: "esm",
  });
  if (!build.success) throw new AggregateError(build.logs, "Could not bundle the reader of HTML.");
  script = await build.outputs[0]!.text();
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("the browser and the server read the same characters", async () => {
  const names = readFileSync(resolve(import.meta.dir, "../test/named-characters.txt"), "utf8")
    .trim()
    .split(/\s+/);
  expect(names).toHaveLength(2125);
  const references = [
    ...names.map((name) => `&${name};`),
    ...["&amp;eacute;", "&#233;", "&#xE9;", "&#8364;", "&#128;", "&#0;", "&#1114112;", "&copyright;", "&notit;", "&unknown;", "&_;"],
  ];
  const cells = references.map((reference) => `x${reference}x`);

  const page = await browser.newPage();
  try {
    const read = await page.evaluate(
      async ({ script, cells }) => {
        const { textOfHtml } = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(script)}`);
        return cells.map((cell) => {
          const drawn = document.createElement("td");
          drawn.innerHTML = cell;
          return { cell, drawn: drawn.textContent, text: textOfHtml(cell) as string };
        });
      },
      { script, cells },
    );
    expect(read).toEqual(cells.map((cell) => ({ cell, drawn: textOfHtml(cell), text: textOfHtml(cell) })));
  } finally {
    await page.close();
  }
  // The list itself belongs to the server.
  expect(script.length).toBeLessThan(5_000);
});
