import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { sentVsLive } from "../../test/sent-vs-live";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-table-avatar-name.client";

// A table cell that leads with a person (`Column avatar`, test/v2-table-avatar-name.fixture.tsx): where the cell's
// words hold the person's name, the avatar is decoration and the name is said once; where they say only when (who
// changed a file, "heute, 09:42"), the avatar carries the name, so the cell's accessible name says who (#5364).
// Rendered on the server and hydrated in the browser, in Chromium and WebKit.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
let server: { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "k2-v2-table-avatar-name-"));
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-table-avatar-name.server.tsx", "ssr"));
  const { render }: { render: () => { html: string; script: string } } = await import(serverFile);
  server = render();
  [client, browser] = await Promise.all([bundleV2Entry("v2-table-avatar-name.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

const withPage = async (run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8">${server.script}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${server.html}</div></body></html>`,
    );
    await page.evaluate(() => {
      window.__k2Sent = document.getElementById("root")!.cloneNode(true);
    });
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Hydrated === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

test("a cell whose words say only when carries the person's name; one whose words hold it says it once", async () => {
  await withPage(async (page) => {
    // only a time in the words: the avatar names who changed the file
    expect(await page.getByRole("cell", { name: "Tobias Brandt heute, 09:42", exact: true }).count()).toBe(1);
    expect(await page.getByRole("img", { name: "Tobias Brandt", exact: true }).count()).toBe(1);
    // the name in the words: said once, the avatar is decoration
    expect(await page.getByRole("cell", { name: "Nora Weber", exact: true }).count()).toBe(1);
    expect(await page.getByRole("img", { name: "Nora Weber" }).count()).toBe(0);
    // the name in the first of two lines: also said once
    expect(await page.getByRole("cell", { name: "Tobias Brandt bearbeitet", exact: true }).count()).toBe(1);
    expect(await page.getByRole("cell", { name: /Tobias Brandt.*Tobias Brandt/ }).count()).toBe(0);
  });
});

test("hydration: the live table is what the server sent", async () => {
  await withPage(async (page) => {
    expect(await page.evaluate(sentVsLive)).toEqual([]);
  });
});
