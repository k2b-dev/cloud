import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, settled } from "../../test/browser";

// #4861: a page on v2.css alone (Core's v2 sheet, a visitor page, any app on @k2b/ui v2 without v1) drew the browser's
// scrollbar, a grey track and a wide thumb. v2.css carries the one shared scrollbar of v1 now: no track, a round
// thumb of 4px inside a fixed 0.5rem that widens to 6px under the pointer. Scrollers that hide their bar keep hiding it.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const rows = (count: number) => Array.from({ length: count }, () => `<div style="height: 32px"></div>`).join("");
const html = (theme: "light" | "dark") => `<!doctype html><html lang="en" class="${theme}"><head><style>${css}</style><style>
  body { margin: 0; }
  .cell { width: 240px; height: 300px; display: flex; flex-direction: column; background: var(--k2-surface); }
</style></head><body class="k2-ui">
  <div style="display: flex; gap: 16px; padding: 16px; background: var(--k2-surface)">
    <div class="cell"><div id="list" style="flex: 1; min-height: 0; overflow-y: auto">${rows(60)}</div></div>
    <div class="cell k2-pane" id="pane"><div class="k2-scroll">${rows(60)}</div></div>
    <div class="cell"><div class="k2-table-scroll" id="table" style="height: 100%"><div style="width: 800px">${rows(60)}</div></div></div>
  </div>
</body></html>`;

let browser: Browser;
beforeAll(async () => {
  // Headless Chromium hides classic scrollbars by default; these tests need them laid out and painted.
  browser = await launchBrowser({ ignoreDefaultArgs: ["--hide-scrollbars"] });
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const open = async (theme: "light" | "dark" = "light"): Promise<Page> => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 400 } });
  page.setDefaultTimeout(2000);
  await page.setContent(html(theme));
  await page.mouse.move(1, 1);
  await settled(page);
  return page;
};

/** The room a scroller's scrollbar takes beside and below its content, and the two standard scrollbar properties. */
const scroller = (page: Page, selector: string) =>
  page.evaluate((selector) => {
    const element = document.querySelector<HTMLElement>(selector)!;
    const style = getComputedStyle(element);
    const { x, y, width } = element.getBoundingClientRect();
    return {
      box: { x, y, width },
      room: [element.offsetWidth - element.clientWidth, element.offsetHeight - element.clientHeight],
      content: (element.firstElementChild as HTMLElement).getBoundingClientRect().width,
      width: style.scrollbarWidth,
      color: style.scrollbarColor,
    };
  }, selector);

/** How many pixels across the 8px scrollbar lane differ from the lane's own edge (the surface behind it), at one line. */
const inked = async (page: Page, lane: { x: number; y: number }) => {
  const png = (await page.screenshot({ clip: { ...lane, width: 8, height: 1 } })).toString("base64");
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const row = context.getImageData(0, 0, image.width, 1).data;
    let count = 0;
    for (let index = 0; index < row.length; index += 4)
      if ([0, 1, 2].some((channel) => Math.abs(row[index + channel]! - row[channel]!) > 12)) count += 1;
    return count / (image.width / 8);
  }, png);
};

describe(`v2's shared scrollbar (${browserName})`, () => {
  for (const theme of ["light", "dark"] as const)
    test(`${theme}: a long list shows a 4px thumb in a fixed 0.5rem without a track, 6px under the pointer`, async () => {
      const page = await open(theme);
      try {
        const rest = await scroller(page, "#list");
        // Chromium ignores ::-webkit-scrollbar beside either standard property, so neither is set here.
        expect([rest.room, rest.width, rest.color]).toEqual([[8, 0], "auto", "auto"]);
        expect(rest.content).toBe(rest.box.width - 8);
        const { x, y, width } = rest.box;
        const thumb = { x: x + width - 8, y: y + 12 };
        const track = { x: x + width - 8, y: y + 280 };
        expect([await inked(page, thumb), await inked(page, track)]).toEqual([4, 0]);
        await page.mouse.move(x + width - 4, y + 16);
        await settled(page);
        expect([await inked(page, thumb), await inked(page, track)]).toEqual([6, 0]);
        // the thumb widens inside its room: nothing moves
        expect(await scroller(page, "#list")).toEqual(rest);
      } finally {
        await page.close();
      }
    });

  test("scrollers that hide their scrollbar keep hiding it", async () => {
    const page = await open();
    try {
      for (const selector of ["#pane > .k2-scroll", "#table"]) {
        const { room, width } = await scroller(page, selector);
        expect([selector, room, width]).toEqual([selector, [0, 0], "none"]);
      }
    } finally {
      await page.close();
    }
  });

  test("the document keeps the browser's own scrollbar, also with a .k2-ui body", async () => {
    // WebKit styles the viewport's scrollbar from the body, so a styled `.k2-ui` body would give every long page a
    // classic track that narrows it.
    const room = async (stylesheet: string) => {
      const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
      try {
        await page.setContent(
          `<!doctype html><html><head><style>${stylesheet}</style></head><body class="k2-ui" style="margin:0"><div style="height:3000px"></div></body></html>`,
        );
        return await page.evaluate(() => window.innerWidth - document.documentElement.clientWidth);
      } finally {
        await page.close();
      }
    };
    expect(await room(css)).toBe(await room(""));
  });
});
