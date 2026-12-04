import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser } from "playwright";
import { browserTestConditions, launchBrowser, launchHookMs, pageErrors, settled } from "../../ui/test/browser";
import { solidTestPlugin } from "../../ui/test/solid-test-plugin";

// The composer's head on a phone (composer-head.browser-fixture.tsx): the word "An" keeps its width beside a long
// recipient, and the recipient gives way on one line, cut with "…" (Mail #4614 showed "An" shrinking letter by
// letter). Runs in Chromium and in WebKit (TEST_BROWSER=webkit).

const css = [resolve(import.meta.dir, "../../ui/src/v2/v2.css"), resolve(import.meta.dir, "composer.css")]
  .map((path) => readFileSync(path, "utf8"))
  .join("\n");

let browser: Browser;
let bundle: string;
beforeAll(async () => {
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "composer-head.browser-fixture.tsx")],
    target: "browser",
    conditions: browserTestConditions,
    format: "iife",
    plugins: [solidTestPlugin()],
  });
  if (!build.success) throw new AggregateError(build.logs, "Could not bundle the composer head fixture.");
  bundle = await build.outputs[0]!.text();
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

test("390 px: the word before the recipient keeps its width, and the recipient is cut with … on one line", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 600 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>html, body { margin: 0; }</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: bundle });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    const head = await page.evaluate(() => {
      // found by their words, so the test holds for any markup of the head
      const parts = [...document.querySelectorAll<HTMLElement>(".k2-composer-head *")];
      const word = parts.find((element) => element.textContent === "An");
      const recipient = parts.find((element) => element.textContent?.startsWith("Holzwerk") && element.children.length === 0);
      const end = document.querySelector(".k2-composer-head-end")!.getBoundingClientRect();
      const recipientBox = recipient!.getBoundingClientRect();
      return {
        // the word's box as wide as its text, on one line
        word: (() => {
          const text = document.createRange();
          text.selectNodeContents(word!);
          const lines = new Set([...text.getClientRects()].map((box) => Math.round(box.top))).size;
          return [word!.textContent, word!.getBoundingClientRect().width >= text.getBoundingClientRect().width - 0.5, lines];
        })(),
        recipient: {
          lines: Math.round(recipientBox.height),
          cut: recipient!.scrollWidth > recipient!.clientWidth,
          ellipsis: getComputedStyle(recipient!).textOverflow,
          beforeEnd: recipientBox.right <= end.left,
        },
      };
    });
    expect(head.word).toEqual(["An", true, 1]);
    expect(head.recipient).toEqual({ lines: 20, cut: true, ellipsis: "ellipsis", beforeEnd: true });
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
