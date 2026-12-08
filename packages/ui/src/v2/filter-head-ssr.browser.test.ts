import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { launchBrowser, launchHookMs, settled } from "../../test/browser";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";
import { bundleV2Entry } from "../../test/v2-bundle";

// The server's page is the page the browser keeps (W3 #4671): a head whose filter bar is quiet stands in one row on the
// server already, at the height and with the list where the live page has them; nothing jumps when the page comes alive.

const ssrRoot = mkdtempSync(resolve(tmpdir(), "k2-v2-filter-head-ssr-"));
registerSsrTestPlugin({ dev: true, rootDir: ssrRoot });
process.once("exit", () => rmSync(ssrRoot, { recursive: true, force: true }));
const { LocaleProvider } = await import("../intl/locale");
const { FilterHeadScreen } = await import("../../test/v2-filter-head.fixture");

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-filter-head.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const serverMarkup = (search: string) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(FilterHeadScreen, { search });
      },
    }),
  );

/** The head block and where the list starts. */
const place = (page: Page) =>
  page.evaluate(() => {
    const head = document.querySelector<HTMLElement>('.k2-pane > [data-slot="head"]')!;
    const bar = head.querySelector(":scope > .k2-bar")!.getBoundingClientRect();
    const quiet = document.querySelector(".k2-fbar[data-quiet]")?.getBoundingClientRect();
    return {
      block: head.getAttribute("data-block"),
      head: Math.round(bar.height),
      list: Math.round(document.querySelector(".k2-list")!.getBoundingClientRect().top),
      bar: quiet ? { top: Math.round(quiet.top), height: Math.round(quiet.height) } : null,
    };
  });

const open = async (width: number, search: string, body: string, run: (page: Page) => Promise<void>, script?: string, root = "") => {
  const page = await browser.newPage({ viewport: { width, height: 760 } });
  page.setDefaultTimeout(2000);
  await page.route("http://filter-head-ssr.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss} ${root}</style></head><body class="k2-ui"><div id="root">${body}</div></body></html>`,
    }),
  );
  try {
    await page.goto(`http://filter-head-ssr.test/karten${search}`);
    if (script) {
      await page.addScriptTag({ content: script });
      await page.waitForFunction(() => window.__k2Mounted === true);
    }
    await settled(page);
    await run(page);
  } finally {
    await page.close();
  }
};

// the full head in a list of 480 px (an item open beside it): its end has no room for all its buttons until the page
// is alive and folds them; the quiet bar must not wrap meanwhile
const narrow = "#root { right: auto; width: 480px; }";
for (const [width, root] of [
  [1440, ""],
  [1024, ""],
  [390, ""],
  [1024, narrow],
] as const)
  for (const search of ["?full", ""])
    test(`at ${width} px${root ? " in 480 px" : ""} (${search || "plain"}) the server's head is the head the browser keeps`, async () => {
      let server: Awaited<ReturnType<typeof place>> | undefined;
      await open(
        width,
        search,
        serverMarkup(search),
        async (page) => {
          server = await place(page);
        },
        undefined,
        root,
      );
      await open(
        width,
        search,
        "",
        async (page) => {
          expect(await place(page)).toEqual(server!);
        },
        client,
        root,
      );
    });
