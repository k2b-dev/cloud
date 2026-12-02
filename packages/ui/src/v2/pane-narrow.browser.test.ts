import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled, storedCookie } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-pane-narrow.client";
import type { NarrowSnapshot } from "../../test/v2-pane-narrow.fixture";

// A pane's `narrow` width: in a split below 1080 px the list stands at 340 in place of 432, in the server's first
// picture already, until its grip moves it. Enter, a double click and an Escape in a drag bring the own width back.
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
let browser: Browser;
let client: string;
let render: (cookie: string, end: boolean) => { html: string; script: string; snapshot: NarrowSnapshot };
beforeAll(async () => {
  const server = resolve(mkdtempSync(resolve(tmpdir(), "k2-narrow-")), "_ssr/server.js");
  await Bun.write(server, await bundleV2Entry("v2-pane-narrow.server.tsx", "ssr"));
  ({ render } = await import(server));
  [browser, client] = await Promise.all([launchBrowser(), bundleV2Entry("v2-pane-narrow.client.tsx", "dom")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const list = (page: Page) =>
  page.evaluate(() => {
    const pane = document.querySelector('.k2-pane[aria-label="Personen"]')!;
    // a pane after a line counts its line
    return Math.round(pane.getBoundingClientRect().width) + (pane.previousElementSibling?.classList.contains("k2-seam") ? 1 : 0);
  });

const open = async (width: number, { attach = false, end = false } = {}) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  await page.route("http://narrow.test/**", async (route) => {
    // cookie-store: the server's request header; a client's writes are awaited with storedCookie before a reload.
    const cookie = (await page.context().cookies(route.request().url())).map(({ name, value }) => `${name}=${value}`).join("; ");
    const sent = render(cookie, end);
    await route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html><head>${sent.script}<style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root">${sent.html}</div><script>window.__narrowSnapshot=${JSON.stringify(sent.snapshot)}</script></body></html>`,
    });
  });
  const load = async () => {
    await page.goto(`http://narrow.test/${attach ? "?attach" : ""}`);
    // settled: the server's first picture before the page is alive is the subject of this comparison.
    const before = await list(page);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__narrowReady === true);
    await settled(page);
    expect(await list(page)).toBe(before);
    // The attached server grip must report its rendered width before focus or pointer activation.
    await page.waitForFunction(
      (width) => document.querySelector('.k2-grip[aria-label="Personen"]')?.getAttribute("aria-valuenow") === String(width),
      before,
    );
    return before;
  };
  return { page, errors, load };
};

for (const end of [false, true])
  for (const [width, stands] of [
    [1440, 432],
    [1120, 432],
    [1060, 340],
    [1024, 340],
  ] as const)
    test(`at ${width} px a list ${end ? "after" : "before"} the record stands at ${stands}, as the server sends it`, async () => {
      const { page, errors, load } = await open(width, { end });
      try {
        expect(await load()).toBe(stands);
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });

for (const attach of [false, true])
  test(`${attach ? "a server's page" : "an island"}: the grip moves a narrow list from where it stands and brings it back there`, async () => {
    const { page, errors, load } = await open(1024, { attach });
    try {
      expect(await load()).toBe(340);
      const grip = page.locator('.k2-grip[aria-label="Personen"]');
      await grip.focus();
      await page.keyboard.press("ArrowRight");
      await settled(page);
      expect(await list(page)).toBe(348);
      await page.keyboard.press("Enter");
      await settled(page);
      expect(await list(page)).toBe(340);
      // an Escape in a drag puts back where it stood
      const box = (await grip.boundingBox())!;
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 60, y, { steps: 3 });
      await settled(page);
      expect(await list(page)).toBe(400);
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await settled(page);
      expect(await list(page)).toBe(340);
      // a moved list keeps its width on any window and through a reload
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 60, y, { steps: 3 });
      await page.mouse.up();
      await page.setViewportSize({ width: 1440, height: 800 });
      await settled(page);
      expect(await list(page)).toBe(400);
      expect((await storedCookie(page, "k2_widths_people"))?.value).toBe(encodeURIComponent("[400]"));
      expect(await load()).toBe(400);
      // put back, it forgets the width: 432 here, 340 in a narrow split, also after a reload
      await page.locator('.k2-grip[aria-label="Personen"]').dblclick();
      await settled(page);
      expect(await list(page)).toBe(432);
      await page.setViewportSize({ width: 1024, height: 800 });
      await settled(page);
      expect(await list(page)).toBe(340);
      expect((await storedCookie(page, "k2_widths_people"))?.value).toBe(encodeURIComponent("[null]"));
      expect(await load()).toBe(340);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  });

test("an inserted pane retargets the existing seam, including its reset", async () => {
  const { page, errors, load } = await open(1440);
  try {
    await load();
    const first = page.locator(".k2-grip").first();
    await first.focus();
    await page.keyboard.press("ArrowRight");
    await settled(page);
    expect(await list(page)).toBe(440);
    await page.getByRole("button", { name: "Insert pane" }).click();
    await first.focus();
    await page.keyboard.press("ArrowLeft");
    await settled(page);
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await list(page)).toBe(440);
    expect(await first.getAttribute("aria-valuenow")).toBe("380");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});

test("the phone still gives a narrow pane the full row", async () => {
  const { page, errors, load } = await open(390);
  try {
    expect(await load()).toBe(390);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
});
