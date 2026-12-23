import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-segmented.client";
import { measureV2Layout } from "./testing";

// A few values side by side, one chosen (SegmentedControl, test/v2-segmented.client.tsx): a radio group in one frame
// with one Tab stop; the arrows move and choose; the chosen value takes a fill and nothing moves; the form sends the
// value under its name, also the one a field names.

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; height: 100%; } #root { position: fixed; inset: 0; display: flex; } #root > form { display: contents; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-segmented.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>, hasTouch = false) => {
  const page = await browser.newPage({ hasTouch, viewport: { width, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.setContent(
      `<!doctype html><html lang="de"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"><div id="root"></div></body></html>`,
    );
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Where each value of the group stands, and how it looks: its box, its weight and whether it has a fill. */
const boxes = (page: Page, name: string) =>
  page.getByRole("radiogroup", { name }).evaluate((group) =>
    [group, ...group.querySelectorAll<HTMLElement>('[role="radio"]')].map((each) => {
      const box = each.getBoundingClientRect();
      const style = getComputedStyle(each);
      return {
        box: [Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(box.height)].join(" "),
        weight: style.fontWeight,
        fill: style.backgroundColor !== "rgba(0, 0, 0, 0)",
      };
    }),
  );

for (const width of [1440, 1024, 390])
  test(`${width} px: one Tab stop, the arrows choose, the chosen value fills and nothing moves, the form sends it`, async () => {
    await withPage(width, async (page) => {
      const format = page.getByRole("radiogroup", { name: "Format" });
      expect(await format.getByRole("radio").count()).toBe(3);
      expect(await format.getByRole("radio", { checked: true }).textContent()).toBe("WebP");
      // one frame of a control's height, its values side by side
      const before = await boxes(page, "Format");
      expect(before[0]!.box.split(" ")[3]).toBe("36");
      expect(new Set(before.slice(1).map((each) => each.box.split(" ")[1])).size).toBe(1);
      // the chosen value alone has a fill; every value keeps the same weight
      expect(before.slice(1).map((each) => each.fill)).toEqual([false, false, true]);
      expect(new Set(before.slice(1).map((each) => each.weight)).size).toBe(1);
      // one Tab stop: on the chosen value
      const stops = await format
        .getByRole("radio")
        .evaluateAll((radios) => radios.map((radio) => radio.getAttribute("tabindex")).filter((index) => index === "0").length);
      expect(stops).toBe(1);
      // the arrows move and choose
      await format.getByRole("radio", { checked: true }).focus();
      await page.keyboard.press("ArrowLeft");
      await settled(page);
      expect(await page.evaluate(() => window.__k2Format)).toBe("png");
      expect(await page.evaluate(() => document.activeElement?.textContent)).toBe("PNG");
      // a press chooses
      await format.getByRole("radio", { name: "JPEG" }).click();
      await settled(page);
      expect(await page.evaluate(() => window.__k2Format)).toBe("jpeg");
      // nothing moved: every value and the frame stand where they stood
      const after = await boxes(page, "Format");
      expect(after.map((each) => each.box)).toEqual(before.map((each) => each.box));
      expect(after.slice(1).map((each) => each.fill)).toEqual([true, false, false]);
      // a field names its control and gives it its name; the form sends both values
      const unit = page.getByRole("radiogroup", { name: "Einheit" });
      expect(await unit.getByRole("radio").count()).toBe(2);
      // as wide as its values, also in a field's grid: the frame ends after its last value
      const ends = await unit.evaluate((group) => {
        const last = group.querySelector<HTMLElement>('[role="radio"]:last-of-type')!.getBoundingClientRect().right;
        return Math.round(group.getBoundingClientRect().right - last);
      });
      expect(ends).toBeLessThanOrEqual(3);
      const sent = await page.evaluate(() => Object.fromEntries(new FormData(document.querySelector<HTMLFormElement>("#settings")!)));
      expect(sent).toEqual({ format: "jpeg", unit: "px" });
      expect((await measureV2Layout(page)).problems).toEqual([]);
    });
  }, 20_000);

for (const width of [1440, 390])
  test(`${width} px: values with an address are links, the chosen one current, filling the whole width: each its words and an equal share of the rest`, async () => {
    await withPage(width, async (page) => {
      const found = await page.evaluate(() => {
        const control = document.querySelector('nav.k2-seg[aria-label="Kontoart"]')!;
        const items = [...control.querySelectorAll<HTMLAnchorElement>(":scope > a.k2-seg-item")];
        const section = control.parentElement!.getBoundingClientRect();
        const box = control.getBoundingClientRect();
        return {
          links: items.map((item) => [item.textContent, item.getAttribute("href"), item.getAttribute("aria-current")]),
          // what each value has beside its words: its padding and an equal share of the track's rest
          beside: items.map((item) => {
            const words = document.createRange();
            words.selectNodeContents(item);
            return item.getBoundingClientRect().width - words.getBoundingClientRect().width;
          }),
          height: Math.round(box.height),
          // inside its section on the text edge, filling it but for the edges
          room: Math.round(section.width - box.width),
          radios: control.querySelectorAll("input").length,
        };
      });
      expect(found.links).toEqual([
        ["Cloud-Konto", "?method=cloud", "true"],
        ["FreeIPA", "?method=freeipa", null],
      ]);
      expect(Math.abs(found.beside[0]! - found.beside[1]!)).toBeLessThanOrEqual(1);
      expect(found.height).toBe(36);
      expect(found.room).toBeLessThanOrEqual(2 * 24);
      expect(found.radios).toBe(0);
    });
  });

test("disabled segment links keep their names and selection but cannot open an address", async () => {
  await withPage(390, async (page) => {
    const group = page.getByRole("navigation", { name: "Kontoart" });
    const links = group.getByRole("link");
    const box = await group.boundingBox();
    await page.evaluate(() => window.__disableSegments(true));
    await settled(page);
    expect(await group.getByRole("link", { disabled: true }).allTextContents()).toEqual(["Cloud-Konto", "FreeIPA"]);
    expect(await links.first().getAttribute("aria-current")).toBe("true");
    expect(await group.locator("[href]").count()).toBe(0);
    expect(await group.boundingBox()).toEqual(box);
    await links.last().focus();
    expect(await group.locator(":focus").count()).toBe(0);
    await page.getByRole("radiogroup", { name: "Einheit" }).getByRole("radio", { checked: true }).focus();
    await page.keyboard.press("Tab");
    expect(await group.locator(":focus").count()).toBe(0);
    await page.evaluate(() => window.__disableSegments(false));
    await settled(page);
    expect(await links.last().getAttribute("href")).toBe("?method=freeipa");
    expect(await group.getByRole("link", { disabled: true }).count()).toBe(0);
  });
});

for (const touch of [false, true])
  test(`compact segments keep the radio and link tracks at 32 px on ${touch ? "touch" : "desktop"}`, async () => {
    await withPage(
      touch ? 390 : 1440,
      async (page) => {
        const radio = page.getByRole("radiogroup", { name: "Format" });
        const links = page.getByRole("navigation", { name: "Kontoart" });
        await page.evaluate(() => window.__compactSegments(true));
        await settled(page);
        for (const group of [radio, links]) {
          const size = await group.evaluate((track) => ({
            track: track.clientHeight,
            item: track.querySelector(".k2-seg-item")?.clientHeight,
            fits: track.scrollWidth <= track.clientWidth,
          }));
          expect(size).toEqual({ track: 32, item: 28, fits: true });
          if (touch) {
            const targets = await group.locator(".k2-seg-item").evaluateAll((items) =>
              items.map((item) => {
                const { x, y, width, height } = item.getBoundingClientRect();
                // Each value owns the first and last pixel of its 44 px tap area.
                return [-21.5, 21.5].every((dy) => item.contains(document.elementFromPoint(x + width / 2, y + height / 2 + dy)));
              }),
            );
            expect(targets).toEqual(radio === group ? [true, true, true] : [true, true]);
          }
        }
        const option = radio.getByRole("radio", { name: "PNG" });
        if (touch) {
          const box = (await option.boundingBox())!;
          // The extra area above the visible track must still belong to this option.
          await page.touchscreen.tap(box.x + box.width / 2, box.y - 6);
        } else {
          await radio.getByRole("radio", { name: "WebP" }).focus();
          await page.keyboard.press("ArrowLeft");
        }
        expect(await option.getAttribute("aria-checked")).toBe("true");
        expect(await links.getByRole("link", { name: "Cloud-Konto" }).getAttribute("aria-current")).toBe("true");
        await page.evaluate(() => window.__compactSegments(false));
        await settled(page);
        expect(await radio.evaluate((track) => track.clientHeight)).toBe(36);
        expect(await option.getAttribute("aria-checked")).toBe("true");
      },
      touch,
    );
  });

test("an icon-only option keeps its accessible name and hint for radios and links", async () => {
  await withPage(390, async (page) => {
    await page.evaluate(() => window.__compactSegments(true));
    const words = page.getByRole("link", { name: "Cloud-Konto", exact: true });
    expect(await words.textContent()).toBe("Cloud-Konto");
    expect(await words.getAttribute("data-k2-tip")).toBeNull();
    for (const [role, name] of [
      ["radio", "Prozent"],
      ["link", "FreeIPA"],
    ] as const) {
      const target = page.getByRole(role, { name, exact: true });
      // an empty tip says the control's own name
      expect(await target.getAttribute("data-k2-tip")).toBe("");
      expect(await target.textContent()).toBe("");
    }
  });
});
