import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-notice-band.client";

// A notice is a band from line to line (test/v2-notice-band.client.tsx): its tint reaches from edge to edge of what
// holds it, also in a Section and in a Dialog's body, its words stand on the text edge, it draws no frame and no line
// of its own, and notices one under the other touch. A notice that asked to be a card (`inset`) is a band as well.
// Read from the boxes as they are drawn, at 1440 and 390 px.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const fonts = dirname(Bun.resolveSync("@tabler/icons-webfont/dist/tabler-icons.min.css", import.meta.dir));
const iconCss = readFileSync(join(fonts, "tabler-icons.min.css"), "utf8").replace(
  /src:url\("\.\/fonts\/tabler-icons\.woff2[^)]*\)/,
  `src:url(data:font/woff2;base64,${readFileSync(join(fonts, "fonts/tabler-icons.woff2")).toString("base64")})`,
);
/** `NOTICE_BAND_SHOTS=<folder>` saves the light pane and dialog at 390 and 1440 px. */
const shots = process.env.NOTICE_BAND_SHOTS;

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-notice-band.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, dialog: boolean, run: (page: Page) => Promise<void>) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(3000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${iconCss}</style><style>${css}</style><style>html,body{margin:0;height:100%}#root{position:fixed;inset:0;display:flex}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.evaluate((dialog) => (window.__noticeDialog = dialog), dialog);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await page.evaluate(() => document.fonts.ready);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Each notice in `scope`: where it stands, what holds it and whether it draws a line or a frame. */
const bands = (page: Page, scope: string) =>
  page.evaluate((scope) => {
    const notices = [...document.querySelectorAll<HTMLElement>(`${scope} .k2-notice`)];
    return notices.map((notice, index) => {
      const holder = notice.parentElement!;
      const box = notice.getBoundingClientRect();
      const held = holder.getBoundingClientRect();
      const style = getComputedStyle(notice);
      const holds = getComputedStyle(holder);
      const inner = {
        left: held.left + Number.parseFloat(holds.borderLeftWidth),
        right: held.right - Number.parseFloat(holds.borderRightWidth),
      };
      const sign = notice.querySelector<HTMLElement>(":scope > .k2-icon, :scope > .k2-notice-title, :scope > .k2-notice-text")!;
      const edge = Number.parseFloat(style.getPropertyValue("--k2-edge")) || 16;
      const next = notices[index + 1];
      return {
        tone: notice.dataset.tone,
        // no frame, no line, no rounding of its own
        lines: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].every(
          (width) => width === "0px",
        ),
        round: style.borderTopLeftRadius === "0px",
        // its tint from edge to edge of what holds it
        across: Math.abs(box.left - inner.left) < 0.5 && Math.abs(box.right - inner.right) < 0.5,
        // its first sign or words on the text edge
        onEdge: Math.abs(sign.getBoundingClientRect().left - box.left - edge) < 0.5,
        // the next notice in the same holder starts where this one ends
        touches:
          next && next.parentElement === holder && notice.nextElementSibling === next
            ? Math.abs(next.getBoundingClientRect().top - box.bottom) < 0.5
            : null,
      };
    });
  }, scope);

const band = { lines: true, round: true, across: true, onEdge: true };

const save = async (page: Page, target: string, name: string) => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page
    .locator(target)
    .first()
    .screenshot({ path: resolve(shots, name) });
};

for (const width of [1440, 390]) {
  test(`${width}: in a Section, stacked in the column and where a card was asked for, each notice is a band from edge to edge, the stacked ones touching`, async () => {
    await withPage(width, false, async (page) => {
      const found = await bands(page, ".k2-pane");
      expect(found).toEqual([
        { tone: "note", ...band, touches: null },
        { tone: "warn", ...band, touches: true },
        { tone: "bad", ...band, touches: null },
        { tone: "ai", ...band, touches: null },
      ]);
      await save(page, ".k2-pane", `notice-band-pane-${width}.png`);
    });
  });

  test(`${width}: in a Dialog's body two notices are one band each from edge to edge and touch`, async () => {
    await withPage(width, true, async (page) => {
      await page.locator(".k2-dialog .k2-notice").first().waitFor();
      await settled(page);
      expect(await bands(page, ".k2-dialog")).toEqual([
        { tone: "note", ...band, touches: true },
        { tone: "warn", ...band, touches: null },
      ]);
      await save(page, ".k2-dialog", `notice-band-dialog-${width}.png`);
    });
  });
}
