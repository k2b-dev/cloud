import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-phone-hidden.client";
import type { Kind } from "../../test/v2-phone-hidden.fixture";
import { measureV2Layout } from "./testing";

// A column that only a wide screen shows (`Pane phone="hidden"`, test/v2-phone-hidden.fixture.tsx): on a wide screen
// it stands beside the others as any column; on the phone it leaves with its line, wherever it stands, so the columns
// that stay are one under the other with one line between them and none above or below. It is CSS alone: the server's
// page shows the same before any script runs.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
let server: (kind: Kind) => { html: string; script: string };
const temp = mkdtempSync(resolve(tmpdir(), "k2-v2-phone-hidden-"));
beforeAll(async () => {
  const serverFile = resolve(temp, "server.js");
  await Bun.write(serverFile, await bundleV2Entry("v2-phone-hidden.server.tsx", "ssr"));
  ({ render: server } = (await import(serverFile)) as { render: typeof server });
  [client, browser] = await Promise.all([bundleV2Entry("v2-phone-hidden.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
  rmSync(temp, { recursive: true, force: true });
});

/** The page as the server sent it; with `live` hydrated over it, which fails on any node the client makes differently. */
const withPage = async (width: number, kind: Kind, live: boolean, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  const { html, script } = server(kind);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${script}<style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root">${html}</div></body></html>`,
    );
    if (live) {
      await page.addScriptTag({ content: `window.__k2HiddenAt = ${JSON.stringify(kind)};` });
      await page.addScriptTag({ content: client });
      await page.waitForFunction(() => window.__k2Hydrated === true);
    }
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** What shows of the split, in order: each column by its name and each line, with where it starts and ends. */
const shown = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".k2-split > :is(.k2-pane, .k2-seam)")]
      .filter((each) => each.checkVisibility())
      .map((each) => {
        const box = each.getBoundingClientRect();
        return {
          what: each.classList.contains("k2-seam") ? "line" : (each.getAttribute("aria-label") ?? ""),
          x: Math.round(box.x),
          top: Math.round(box.y),
          bottom: Math.round(box.bottom),
        };
      }),
  );

const names: Record<Kind, [string, string]> = {
  end: ["Dokument", "Markdown"],
  between: ["Dokument", "So liest es sich"],
  start: ["Markdown", "So liest es sich"],
};

for (const kind of ["end", "between", "start"] as const)
  for (const live of [false, true]) {
    const how = live ? "live" : "from the server";
    test(`390 px, ${kind}, ${how}: the column leaves with its line; one line between the two that stay`, async () => {
      await withPage(390, kind, live, async (page) => {
        const parts = await shown(page);
        expect(parts.map((part) => part.what)).toEqual([names[kind][0], "line", names[kind][1]]);
        const [first, line, second] = parts;
        // one under the other, the line between them
        expect([line?.top, second?.top]).toEqual([first?.bottom, line?.bottom]);
        expect((await measureV2Layout(page)).problems).toEqual([]);
      });
    }, 20_000);

    for (const width of [1440, 1024])
      test(`${width} px, ${kind}, ${how}: the column stands beside the others as any column`, async () => {
        await withPage(width, kind, live, async (page) => {
          const parts = await shown(page);
          expect(parts.map((part) => part.what)).toEqual(["Dokument", "line", "Markdown", "line", "So liest es sich"]);
          expect(new Set(parts.map((part) => part.top)).size).toBe(1);
          expect((await measureV2Layout(page)).problems).toEqual([]);
        });
      }, 20_000);
  }
