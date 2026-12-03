import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, pageErrors, settled, storedCookie } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-grip-pair.client";
import type { PairSnapshot } from "../../test/v2-grip-pair.fixture";

// #5387: the grip between two columns with widths moved one of them and the flexible column, and its edges stood on
// half pixels while it moved. Now it moves exactly the two columns at it, within their limits, on whole pixels; the
// flexible column keeps its width. The kept widths (#5365) and the reset by Enter or a double click follow the pair.
// Fixture: test/v2-grip-pair.fixture.tsx at 1900 px, sidebar 248 | Packliste 360 | Scan 440 | Lieferung the rest; both
// as a hydrated island and as a server frame that `attachWorkspaces` brings to life. Chromium and WebKit; widths while
// the button is held only in Chromium (Playwright's WebKit renders no frame then, see grips.browser.test.ts).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const dist = resolve(import.meta.dir, "../../dist");
const grip = '.k2-grip[aria-label="Packliste"]';
let browser: Browser;
let client: string;
let render: (cookie: string, max?: number) => { html: string; script: string; snapshot: PairSnapshot };
beforeAll(async () => {
  const server = resolve(mkdtempSync(resolve(tmpdir(), "k2-pair-")), "_ssr/server.js");
  await Bun.write(server, await bundleV2Entry("v2-grip-pair.server.tsx", "ssr"));
  ({ render } = await import(server));
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-grip-pair.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const panes = ["Packliste", "Scan", "Lieferung"] as const;
/** The three widths (a column after a line with its line, as the grip counts it), and every edge of the panes and lines
 * that is not on a whole pixel. */
const geometry = (page: Page) =>
  page.evaluate((names) => {
    const widths = names.map((name) => {
      const pane = document.querySelector(`.k2-pane[aria-label="${name}"]`);
      if (!pane) return -1;
      return pane.getBoundingClientRect().width + (pane.previousElementSibling?.classList.contains("k2-seam") ? 1 : 0);
    });
    const off: string[] = [];
    for (const element of document.querySelectorAll(".k2-split > .k2-pane, .k2-split > .k2-seam")) {
      const box = element.getBoundingClientRect();
      for (const x of [box.left, box.right]) if (Math.abs(x - Math.round(x)) > 0.01) off.push(`${element.className} ${x}`);
    }
    return { widths, off };
  }, panes);

const open = async (attached: boolean, max?: number) => {
  const page = await browser.newPage({ viewport: { width: 1900, height: 900 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  await page.route("http://pair.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path !== "/") return route.fulfill({ path: resolve(dist, `.${path}`) });
    // cookie-store: the server request header; client writes have been awaited with storedCookie before reload
    const cookie = (await page.context().cookies(route.request().url())).map(({ name, value }) => `${name}=${value}`).join("; ");
    const sent = render(cookie, max);
    await route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="de"><head><meta charset="utf-8">${sent.script}<link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${sent.html}</div><script>window.__pairSnapshot=${JSON.stringify(sent.snapshot)}</script></body></html>`,
    });
  });
  const load = async () => {
    await page.goto(`http://pair.test/${attached ? "?attach" : ""}`);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__pairReady === true);
    await settled(page);
    return (await geometry(page)).widths;
  };
  await load();
  return { page, errors, load };
};

/** Presses the grip and moves the pointer by `steps` (fractional px), each from the last; the button stays down. */
const press = async (page: Page, steps: number[]) => {
  const box = await page.locator(grip).boundingBox();
  if (!box) throw new Error("no grip");
  let x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (const dx of steps) {
    x += dx;
    await page.mouse.move(x, y);
  }
};

for (const attached of [false, true]) {
  const name = attached ? "attached server frame" : "hydrated island";

  test(`${name}: the grip between two widths moves exactly those two, on whole pixels; the flexible column keeps its width`, async () => {
    const { page, errors } = await open(attached);
    try {
      const before = await geometry(page);
      expect(before.widths.slice(0, 2)).toEqual([360, 440]);
      expect(before.off).toEqual([]);
      await press(page, [10.3, 10.4, 10.3, 10.3]);
      if (browserName === "chromium") {
        await settled(page);
        const held = await geometry(page);
        expect(held.off).toEqual([]);
        expect(held.widths[0]! + held.widths[1]!).toBe(800);
        expect(held.widths[2]).toBe(before.widths[2]);
      }
      await page.mouse.up();
      await settled(page);
      const after = await geometry(page);
      expect(after.widths).toEqual([401, 399, before.widths[2]!]);
      expect(after.off).toEqual([]);
      // the grip says the first column's width
      expect(await page.locator(grip).getAttribute("aria-valuenow")).toBe("401");
      // to the end: the scan stops at its minimum (320 px, and the line before it), the delivery still keeps its width
      await page.locator(grip).focus();
      await page.keyboard.press("End");
      await settled(page);
      expect((await geometry(page)).widths).toEqual([479, 321, before.widths[2]!]);
      // and back down: the list stops at its minimum
      await page.keyboard.press("Home");
      await settled(page);
      expect((await geometry(page)).widths).toEqual([280, 520, before.widths[2]!]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test(`${name}: both widths are kept for the next page, and a double click or Enter puts both back and forgets them`, async () => {
    const { page, errors, load } = await open(attached);
    try {
      const defaults = (await geometry(page)).widths;
      await press(page, [-30, -30]);
      await page.mouse.up();
      await settled(page);
      const dragged = (await geometry(page)).widths;
      expect(dragged).toEqual([300, 500, defaults[2]!]);
      const kept: unknown = JSON.parse(decodeURIComponent((await storedCookie(page, "k2_widths_pack"))?.value ?? "[]"));
      expect(kept).toEqual([300, 500]);
      expect(await load()).toEqual(dragged);
      await page.locator(grip).dblclick();
      await settled(page);
      expect((await geometry(page)).widths).toEqual(defaults);
      const forgotten: unknown = JSON.parse(decodeURIComponent((await storedCookie(page, "k2_widths_pack"))?.value ?? "[]"));
      expect(forgotten).toEqual([null, null]);
      expect(await load()).toEqual(defaults);
      // Enter does the same
      await press(page, [40]);
      await page.mouse.up();
      await page.keyboard.press("Enter");
      await settled(page);
      expect((await geometry(page)).widths).toEqual(defaults);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test(`${name}: the grip beside the pair starts from the width the pair gave its column`, async () => {
    const { page, errors } = await open(attached);
    try {
      // the scan's own grip is live before the pair moves its column (a server frame's grip comes alive on first use)
      await page.locator('.k2-grip[aria-label="Scan"]').focus();
      await settled(page);
      await press(page, [-30, -30]);
      await page.mouse.up();
      await settled(page);
      expect((await geometry(page)).widths.slice(0, 2)).toEqual([300, 500]);
      // the scan's own grip, on the line before the delivery: one arrow step from 500
      await page.locator('.k2-grip[aria-label="Scan"]').focus();
      await page.keyboard.press("ArrowRight");
      await settled(page);
      expect((await geometry(page)).widths.slice(0, 2)).toEqual([300, 508]);
      expect(await page.locator('.k2-grip[aria-label="Scan"]').getAttribute("aria-valuenow")).toBe("508");
      // and the pair's grip follows that change too
      await page.locator(grip).focus();
      await page.keyboard.press("ArrowRight");
      await settled(page);
      expect((await geometry(page)).widths.slice(0, 2)).toEqual([308, 500]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

  test(`${name}: the pair's grip says the first column's width from the start, and the least the second leaves it`, async () => {
    // a kept width of at most 460: the scan cannot grow past 460, so the list cannot go below 800 - 460 = 340
    const { page, errors } = await open(attached, 460);
    try {
      const said = () =>
        page
          .locator(grip)
          .evaluate((element) => ["aria-valuemin", "aria-valuenow", "aria-valuetext"].map((name) => element.getAttribute(name)));
      // before the pointer or the focus reached it (a server frame is not live yet)
      expect((await said()).slice(1)).toEqual(["360", "360 px"]);
      await press(page, [20.4, 20.3]);
      await page.mouse.up();
      await settled(page);
      expect(await said()).toEqual(["340", "401", "401 px"]);
      await page.keyboard.press("Home");
      await settled(page);
      expect((await geometry(page)).widths.slice(0, 2)).toEqual([340, 460]);
      expect(await said()).toEqual(["340", "340", "340 px"]);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });
}
