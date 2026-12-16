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
    const box = (element: Element) => element.getBoundingClientRect();
    const sign = box(head.querySelector(".k2-ohead-top > .k2-av")!);
    const name = head.querySelector(".k2-record-title")!;
    const facts = [...head.querySelectorAll(".k2-ohead-fact")].map((fact) => ({
      label: box(fact.querySelector("dt")!),
      value: box(fact.querySelector("dd")!),
    }));
    const open = head.querySelector('.k2-tab[aria-current="page"]')!;
    const style = getComputedStyle(name);
    return {
      tinted: getComputedStyle(head).backgroundColor !== getComputedStyle(document.body).backgroundColor,
      sign: [Math.round(sign.width), Math.round(sign.height)],
      name: [style.fontSize, style.fontWeight, Math.round(box(name).left - sign.right)],
      factsStart: Math.round(facts[0]!.label.left - box(name).left),
      gaps: facts.slice(1).map((fact, index) => Math.round(fact.label.left - facts[index]!.value.right)),
      tops: facts.map((fact) => Math.round(fact.label.top)),
      labelOverValue: facts.every((fact) => fact.value.top >= fact.label.bottom),
      problem: Math.round(box(head.querySelector(".k2-ohead-problem")!).left - box(name).left),
      note: Math.round(box(head.querySelector(".k2-ohead-note")!).left - box(name).left),
      tabsStart: Math.round(box(head.querySelector(".k2-ohead-tabs")!).left - box(name).left),
      // the open tab's mark lies on the head's bottom line
      mark: Math.round(box(open).bottom - box(head).bottom),
      // the identity in a bar's start keeps its line: no block head there
      inBar: document.querySelectorAll('[data-k2-part="Bar"] .k2-ohead').length,
      barName: document.querySelector('[data-k2-part="Bar"] .k2-bar-start .k2-record-name') !== null,
    };
  });

test("1440 px: a record's own head keeps the mockup's numbers", async () => {
  await withPage(1440, async (page) => {
    const head = await measure(page);
    expect(head).toMatchObject({
      tinted: true,
      sign: [40, 40],
      name: ["18px", "600", 14],
      factsStart: 0,
      labelOverValue: true,
      problem: 0,
      note: 0,
      tabsStart: 0,
      inBar: 0,
      barName: true,
    });
    expect(head.gaps.every((gap) => gap === 36)).toBe(true);
    expect(new Set(head.tops).size).toBe(1);
    expect(Math.abs(head.mark)).toBeLessThanOrEqual(1);
    expect((await measureV2Layout(page, { root: "[data-k2-workspace]" })).problems).toEqual([]);
  });
});

test("390 px: the facts stand two by two from the head's edge, the tabs still on its bottom line", async () => {
  await withPage(390, async (page) => {
    const head = await page.evaluate(() => {
      const element = document.querySelector<HTMLElement>(".k2-ohead")!;
      const edge = element.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(element).paddingLeft);
      const facts = [...element.querySelectorAll(".k2-ohead-fact")].map((fact) => fact.getBoundingClientRect());
      const open = element.querySelector('.k2-tab[aria-current="page"]')!.getBoundingClientRect();
      return {
        rows: new Set(facts.map((fact) => Math.round(fact.top))).size,
        firstAtEdge: Math.round(facts[0]!.left - edge),
        mark: Math.round(open.bottom - element.getBoundingClientRect().bottom),
      };
    });
    expect(head.rows).toBe(2);
    expect(head.firstAtEdge).toBe(0);
    expect(Math.abs(head.mark)).toBeLessThanOrEqual(1);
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

test("the facts' labels read on the head's tint", async () => {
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

for (const name of ["testkonto_kolbantik_kaeufer_de_1234567890", "Erika Muster mit einem zweiten Familiennamen"])
  test(`390 px keeps the avatar and actions beside ${name} with metadata below`, async () => {
    await withPage(
      390,
      async (page) => {
        const head = page.locator(".k2-ohead-top").first();
        const title = head.getByRole("heading", { name, exact: true });
        expect(await title.getAttribute("title")).toBe(name);
        const box = await title.boundingBox();
        const avatar = await head.locator(".k2-av").boundingBox();
        const meta = await head.locator(".k2-ohead-meta").boundingBox();
        const actions = await head.locator(".k2-ohead-end").boundingBox();
        expect(avatar?.width).toBe(40);
        expect(avatar!.x + avatar!.width).toBeLessThanOrEqual(box!.x);
        expect(box!.x + box!.width).toBeLessThanOrEqual(actions!.x);
        expect(meta!.y).toBeGreaterThanOrEqual(actions!.y + actions!.height);
        const metrics = await title.evaluate((el) => ({
          line: parseFloat(getComputedStyle(el).lineHeight),
          ellipsis: getComputedStyle(el).textOverflow,
          clipped: el.scrollWidth > el.clientWidth + 1,
        }));
        expect(metrics.ellipsis).toBe("ellipsis");
        expect(metrics.clipped).toBe(!name.includes(" "));
        if (name.includes(" ")) expect(box!.height).toBeGreaterThan(metrics.line);
        else expect(box!.height).toBe(metrics.line);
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
