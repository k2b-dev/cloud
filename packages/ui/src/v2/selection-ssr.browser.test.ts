import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-selection-ssr.client";

// A pane that is dirty and has entries chosen as the page loads: the server's picture already shows the one floating
// bar (the UnsavedBar) and what is chosen in the status row, whichever of the two bars comes first, and the page that
// comes alive shows the same.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
let render: () => { html: string; script: string };
beforeAll(async () => {
  const server = resolve(mkdtempSync(resolve(tmpdir(), "k2-selection-ssr-")), "_ssr/server.js");
  await Bun.write(server, await bundleV2Entry("v2-selection-ssr.server.tsx", "ssr"));
  ({ render } = await import(server));
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-selection-ssr.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const picture = (page: Page) =>
  page.evaluate(() => {
    const bar = document.querySelector(".k2-selbar")!;
    const row = document.querySelector('[data-k2-part="StatusRow"]')!;
    return {
      bar: getComputedStyle(bar).visibility,
      saveBar: document.querySelectorAll(".k2-unsaved").length,
      row: row.hasAttribute("data-selecting"),
      words: row.querySelector(".k2-status-lead")?.textContent,
    };
  });

test("dirty with entries chosen: the server's picture is the live one", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    const sent = render();
    await page.setContent(
      `<!doctype html><html lang="de"><head>${sent.script}<style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${sent.html}</div></body></html>`,
    );
    // settled: the server's picture before the page is alive is the subject here
    const server = await picture(page);
    expect(server).toEqual({ bar: "hidden", saveBar: 1, row: true, words: "3 selected" });
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Hydrated === true);
    await settled(page);
    expect(await picture(page)).toEqual(server);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
