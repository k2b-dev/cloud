import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-object-head.client";
import { measureV2Layout } from "./testing";

// A record's own head (test/v2-object-head.client.tsx), as accounts-v2-mockup v4 measures it: on the app's tint, the
// sign of 40 px and the name in 18/600 with one quiet line, the deeds at the end; the facts label over value, 36 px
// apart, starting where the name starts (two by two on the phone); the problem; the tabs as the head's last line, the
// open tab's mark on the head's bottom line. In the start of a head bar, RecordHead stays the identity in the line.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss = "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-object-head.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>, name?: string) => {
  const page = await browser.newPage({ viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    if (name)
      await page.locator("#root").evaluate((root, value) => {
        root.setAttribute("data-name", value);
      }, name);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

const measure = (page: Page) =>
  page.evaluate(() => {
    const head = document.querySelector<HTMLElement>('.k2-ohead[data-k2-part="RecordHead"]')!;
    const row = head.querySelector<HTMLElement>(".k2-ohead-top")!;
    const more = document.querySelector<HTMLElement>(".k2-ohead-more")!;
    const box = (element: Element) => element.getBoundingClientRect();
    const edge = (element: HTMLElement) => box(element).left + Number.parseFloat(getComputedStyle(element).paddingLeft);
    const sign = box(row.querySelector(":scope > .k2-av")!);
    const name = row.querySelector(".k2-record-title")!;
    const style = getComputedStyle(name);
    const from = (selector: string) => Math.round(box(more.querySelector(selector)!).left - edge(more));
    return {
      tinted: getComputedStyle(row).backgroundColor !== "rgba(0, 0, 0, 0)" || getComputedStyle(head).backgroundColor !== "rgba(0, 0, 0, 0)",
      white: getComputedStyle(more).backgroundColor === "rgba(0, 0, 0, 0)",
      sign: [Math.round(sign.width), Math.round(sign.height), Math.round(sign.left - edge(row))],
      name: [style.fontSize, style.fontWeight, Math.round(box(name).left - sign.right)],
      // the white row starts at the edge of the head, whatever it holds
      starts: [".k2-ohead-facts", ".k2-ohead-problem", ".k2-ohead-note"].map(from),
      tabsStart: Math.round(box(head.querySelector(".k2-ohead-tabs .k2-tab")!).left - edge(row)),
      // the open tab's mark lies on the head's bottom line, and the white row begins right under it
      mark: Math.round(box(head.querySelector('.k2-tab[aria-current="page"]')!).bottom - box(more).top),
      // the identity in a bar's start keeps its line: no block head there
      inBar: document.querySelectorAll('[data-k2-part="Bar"] .k2-ohead').length,
      barName: document.querySelector('[data-k2-part="Bar"] .k2-bar-start .k2-record-name') !== null,
    };
  });

// at 1024 px the facts have no room beside the name with any font, so the white row holds them
for (const width of [1024, 390])
  test(`${width} px: a record's own head stands on the tint with its tabs, and the white row under it starts at its edge`, async () => {
    await withPage(width, async (page) => {
      expect(await measure(page)).toEqual({
        tinted: true,
        white: true,
        sign: [36, 36, 0],
        name: ["18px", "500", 12],
        starts: [0, 0, 0],
        tabsStart: 0,
        mark: 0,
        inBar: 0,
        barName: true,
      });
      expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
    });
  });

/** WCAG contrast of the element's ink on the first opaque ground behind it. */
const contrast = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
      const rgb = (color: string) => {
        canvas.clearRect(0, 0, 1, 1);
        canvas.fillStyle = color;
        canvas.fillRect(0, 0, 1, 1);
        return [...canvas.getImageData(0, 0, 1, 1).data];
      };
      let ground: Element | null = element;
      while (ground && rgb(getComputedStyle(ground).backgroundColor)[3] !== 255) ground = ground.parentElement;
      const light = (color: string) => {
        const [r, g, b] = rgb(color)
          .slice(0, 3)
          .map((value) => {
            const part = value / 255;
            return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
          });
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const [one, two] = [light(getComputedStyle(element).color), light(ground ? getComputedStyle(ground).backgroundColor : "#fff")];
      return (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
    });

test("the facts' labels read on their ground", async () => {
  await withPage(1440, async (page) => {
    expect(await contrast(page, ".k2-ohead-fact > dt")).toBeGreaterThanOrEqual(4.5);
  });
});

test("a note says what it is over what follows, with its deed at the end, on the phone under the words", async () => {
  for (const width of [1440, 390])
    await withPage(width, async (page) => {
      const note = await page.locator(".k2-ohead-note").evaluate((element) => {
        const box = (selector: string) => element.querySelector(selector)!.getBoundingClientRect();
        return {
          over: box("b").bottom <= box("small").top,
          beside: box(".k2-btn").left >= box("p").right,
          under: box(".k2-btn").top >= box("p").bottom,
        };
      });
      expect(note).toEqual({ over: true, beside: width === 1440, under: width === 390 });
    });
});

test("on the phone a deed keeps its name as its symbol, and the close gives way to the pane's way back", async () => {
  await withPage(390, async (page) => {
    const edit = page.getByRole("button", { name: "Bearbeiten" });
    expect((await edit.boundingBox())!.width).toBeLessThan(60);
    await page.getByRole("link", { name: "Schließen" }).waitFor({ state: "hidden" });
  });
  await withPage(1440, async (page) => {
    await page.getByRole("link", { name: "Schließen" }).waitFor({ state: "visible" });
  });
});

for (const name of ["testkonto_beispielladen_kaeufer_1234567890", "Erika Muster mit einem zweiten Familiennamen und einem dritten"])
  test(`390 px keeps the avatar and actions beside ${name}, and both it and its quiet line whole`, async () => {
    await withPage(
      390,
      async (page) => {
        const head = page.locator(".k2-ohead-top").first();
        const title = head.getByRole("heading", { name, exact: true });
        expect(await title.getAttribute("title")).toBe(name);
        const box = (await title.boundingBox())!;
        const avatar = (await head.locator(".k2-av").boundingBox())!;
        const actions = (await head.locator(".k2-ohead-end").boundingBox())!;
        expect(avatar.width).toBe(36);
        expect(avatar.x + avatar.width).toBeLessThanOrEqual(box.x);
        expect(box.x + box.width).toBeLessThanOrEqual(actions.x);
        // two lines at most; what they cut stands whole at the start of the white row, with the quiet line
        const line = await title.evaluate((title) => Number.parseFloat(getComputedStyle(title).lineHeight));
        expect(box.height).toBeLessThanOrEqual(2 * line);
        const cut = await title.evaluate((title) => title.scrollHeight > title.clientHeight + 8);
        const meta = await head
          .locator(".k2-ohead-meta")
          .evaluate((line) => line.getBoundingClientRect().width > 2 && line.scrollWidth <= line.clientWidth + 1);
        const whole = [cut && name, !meta && "milan.horvat · Vollkonto · Login · Lokal"].filter(Boolean);
        expect((await page.locator(".k2-ohead-whole").first().innerText()).trim()).toBe(whole.join("\n"));
      },
      name,
    );
  });
test("a record identifier links to its record and has a separate working copy button", async () => {
  await withPage(1440, async (page) => {
    const link = page.getByRole("link", { name: "Kunde K7R2M" });
    expect(await link.getAttribute("href")).toBe("/customers/K7R2M");
    await page.evaluate(() =>
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (value: string) => {
            document.body.dataset.copied = value;
          },
        },
      }),
    );
    await page.locator(".k2-record-id button").click();
    expect(await page.locator("body").getAttribute("data-copied")).toBe("K7R2M");
  });
});
