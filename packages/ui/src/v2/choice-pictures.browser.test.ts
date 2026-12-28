import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, launchHookMs, pageErrors, settled } from "../../test/browser";
import { bundleV2Entry } from "../../test/v2-bundle";
import type {} from "../../test/v2-choice-pictures.client";

// The picture cards of Choice and TileButton, with every picture a dialog of Cloud shows (v2-choice-pictures.client.tsx).

const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const testCss =
  "html, body { margin: 0; } form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 20px; } .ti { display: inline-block; width: 1em; height: 1em; }";

let browser: Browser;
let client: string;
beforeAll(async () => {
  [client, browser] = await Promise.all([bundleV2Entry("v2-choice-pictures.client.tsx", "dom"), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const withPage = async (width: number, run: (page: Page) => Promise<void>, scene = "", dark = false) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.setDefaultTimeout(2000);
  const errors = pageErrors(page);
  try {
    await page.route("https://pictures.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style><style>${testCss}</style></head><body class="k2-ui"${dark ? ' data-theme="dark"' : ""}><div id="root"></div></body></html>`,
      }),
    );
    await page.goto(`https://pictures.test/${scene ? `?scene=${scene}` : ""}`);
    await page.addScriptTag({ content: client });
    await page.waitForFunction(() => window.__k2Mounted === true);
    await settled(page);
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Cards per line and where the first picture stands, for every scene of the page. */
const layout = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll("section")].flatMap((section) => {
        const cards = [...section.querySelectorAll<HTMLElement>(".k2-tile-button:has(.k2-tile-button-picture)")];
        if (!cards.length) return [];
        const lines = new Map<number, number>();
        for (const card of cards) {
          const top = Math.round(card.getBoundingClientRect().top);
          lines.set(top, (lines.get(top) ?? 0) + 1);
        }
        const picture = cards[0]!.querySelector(".k2-tile-button-picture")!.getBoundingClientRect();
        const copy = cards[0]!.querySelector(".k2-tile-button-copy")!.getBoundingClientRect();
        return [[section.dataset.scene!, `${[...lines.values()].join("+")} ${picture.bottom <= copy.top + 1 ? "above" : "beside"}`]];
      }),
    ),
  );

test(
  "two cards share a line, three and four as soon as they have the room, and on a phone they stand below each other",
  () =>
    withPage(680, async (page) => {
      const at = async (width: number) => {
        await page.setViewportSize({ width, height: 900 });
        await settled(page);
        const { source, provider, space, series } = await layout(page);
        return { source, provider, space, series };
      };
      // the inside of a dialog of 720 px, of one of 480 px, of a phone's sheet, and of a wide page
      expect(await at(680)).toEqual({ source: "2 above", provider: "3 above", space: "2+2 above", series: "3 above" });
      expect(await at(440)).toEqual({ source: "2 above", provider: "1+1+1 beside", space: "2+2 above", series: "2+1 above" });
      expect(await at(358)).toEqual({ source: "1+1 above", provider: "1+1+1 beside", space: "1+1+1+1 beside", series: "1+1+1 beside" });
      expect(await at(900)).toEqual({ source: "2 above", provider: "3 above", space: "4 above", series: "3 above" });
    }),
  20_000,
);

for (const width of [680, 440, 358])
  test(`at ${width} px no picture leaves its card and all pictures of a question stand on one height`, () =>
    withPage(width, async (page) => {
      const found = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".k2-tile-button:has(.k2-tile-button-picture)")].flatMap((card) => {
          const ground = card.querySelector(".k2-tile-button-picture")!.getBoundingClientRect();
          const wrong = [...card.querySelectorAll('.k2-tile-button-scene :is([class^="k2-pic-"], .k2-av, .k2-mk)')].filter((shape) => {
            const box = shape.getBoundingClientRect();
            return (
              box.left < ground.left - 0.5 ||
              box.right > ground.right + 0.5 ||
              box.top < ground.top - 0.5 ||
              box.bottom > ground.bottom + 0.5
            );
          });
          const words = card.querySelector(".k2-tile-button-copy")!;
          return [
            ...wrong.map((shape) => `${card.textContent}: ${shape.getAttribute("class")}`),
            ...(words.scrollWidth > words.clientWidth ? [`${card.textContent}: words`] : []),
          ];
        }),
      );
      expect(found).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }));

test("a picture card is a native radio: arrows choose, the focus shows, the picture says nothing, and nothing moves", () =>
  withPage(
    680,
    async (page) => {
      const group = page.getByRole("radiogroup", { name: "source" });
      const send = group.getByRole("radio", { name: "Your system sends", exact: true });
      const fetch = group.getByRole("radio", { name: "Pulse fetches", exact: true });
      const boxes = async () => {
        await settled(page);
        return group.locator("label").evaluateAll((cards) => cards.map((card) => JSON.stringify(card.getBoundingClientRect())));
      };
      const before = await boxes();
      const edge = async (at: number) => {
        await settled(page);
        return group
          .locator("label")
          .nth(at)
          .evaluate((card) => ({ outline: getComputedStyle(card).outlineStyle, chosen: getComputedStyle(card, "::after").boxShadow }));
      };
      const quiet = await edge(1);
      expect(quiet.outline).toBe("none");
      await page.keyboard.press("Tab");
      expect(await send.evaluate((input) => input === document.activeElement)).toBe(true);
      expect((await edge(0)).outline).toBe("solid");
      await page.keyboard.press("ArrowRight");
      expect(await fetch.isChecked()).toBe(true);
      expect(await fetch.evaluate((input) => input === document.activeElement)).toBe(true);
      expect((await edge(1)).outline).toBe("solid");
      expect((await edge(1)).chosen).not.toBe(quiet.chosen);
      expect((await edge(0)).outline).toBe("none");
      expect(await boxes()).toEqual(before);
      expect(await fetch.evaluate((input) => document.getElementById(input.getAttribute("aria-describedby") ?? "")?.textContent)).toBe(
        "Pulse asks an address at regular intervals.",
      );
      expect(await group.locator(".k2-tile-button-picture").evaluateAll((all) => all.every((one) => one.ariaHidden === "true"))).toBe(true);
      // a press on the picture chooses as well
      await group.locator(".k2-tile-button-picture").first().click();
      expect(await send.isChecked()).toBe(true);
    },
    "source",
  ));

test("a TileButton with a picture answers with one click and shows pointer, focus, press, choice and disabled", () =>
  withPage(
    680,
    async (page) => {
      const one = page.getByRole("button", { name: "Only this event The others stay.", exact: true });
      const looks = async () => {
        await settled(page);
        return one.evaluate((tile) => ({
          edge: getComputedStyle(tile, "::after").boxShadow,
          ground: getComputedStyle(tile.querySelector(".k2-tile-button-picture")!).backgroundColor,
          outline: getComputedStyle(tile).outlineStyle,
        }));
      };
      const rest = await looks();
      expect(rest.outline).toBe("none");
      await one.hover();
      const hovered = await looks();
      expect(hovered.edge).not.toBe(rest.edge);
      expect(hovered.ground).toBe(rest.ground);
      await page.mouse.down();
      expect((await looks()).ground).not.toBe(rest.ground);
      await page.mouse.up();
      expect(await page.locator("output").innerText()).toBe("Only this event");
      await page.mouse.move(0, 0);
      await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+Tab");
      expect((await looks()).outline).toBe("solid");
      await page.keyboard.press("Enter");
      expect(await page.locator("output").innerText()).toBe("Only this event, Only this event");
      await settled(page);
      const pressed = page.getByRole("button", { name: "Delete all By month" });
      expect(await pressed.getAttribute("aria-pressed")).toBe("true");
      expect(await pressed.evaluate((tile) => getComputedStyle(tile, "::after").boxShadow)).toContain("2px");
      const disabled = page.getByRole("button", { name: "Delete one Not possible" });
      expect(await disabled.isDisabled()).toBe(true);
      expect(await disabled.evaluate((tile) => getComputedStyle(tile).opacity)).toBe("0.5");
      await disabled.click({ force: true });
      expect(await page.locator("output").innerText()).toBe("Only this event, Only this event");
    },
    "series",
  ));

test("the point stands at the end of the words with and without a picture, and words without a sign keep the card's edge", () =>
  withPage(680, async (page) => {
    const places = await page.evaluate(() =>
      [...document.querySelectorAll("label.k2-tile-button")].map((card) => {
        const [box, mark, copy, title] = [
          card,
          ...[".k2-mark", ".k2-tile-button-copy", ".k2-tile-button-title"].map((part) => card.querySelector(part)!),
        ].map((element) => element!.getBoundingClientRect());
        return {
          name: card.querySelector(".k2-tile-button-title")!.textContent!,
          after: mark!.left >= copy!.right - 5 && box!.right - mark!.right <= 16,
          start: Math.round(
            (card.querySelector(".k2-tile-button-visual") ?? card.querySelector(".k2-tile-button-title")!).getBoundingClientRect().left -
              box!.left,
          ),
          title: title!.width > 0,
        };
      }),
    );
    expect(places.filter((place) => !place.after || !place.title)).toEqual([]);
    expect(places.find((place) => place.name === "With a sign")!.start).toBe(12);
    expect(places.find((place) => place.name === "Without a sign")!.start).toBe(12);
  }));

for (const dark of [false, true])
  test(`the colours follow the app: no colour of a picture is lost on the ground of the ${dark ? "dark" : "light"} theme`, () =>
    withPage(
      680,
      async (page) => {
        const contrasts = await page.evaluate(() => {
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 1;
          const ink = canvas.getContext("2d", { willReadFrequently: true })!;
          const light = (color: string) => {
            ink.fillStyle = color;
            ink.fillRect(0, 0, 1, 1);
            const [r, g, b] = [...ink.getImageData(0, 0, 1, 1).data].slice(0, 3).map((channel) => {
              const value = channel / 255;
              return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
          };
          const contrast = (a: string, b: string) => {
            const [high, low] = [light(a), light(b)].sort((x, y) => y - x);
            return (high! + 0.05) / (low! + 0.05);
          };
          const surface = getComputedStyle(document.body).getPropertyValue("--k2-surface");
          const least = (values: number[]) => Math.min(...values);
          // pale and dark app colours, on the same shapes
          return ["#eab308", "#1e40af", "#4d7c0f", "#0284c7"].map((app) => {
            for (const scene of document.querySelectorAll<HTMLElement>("section")) scene.style.setProperty("--k2-app", app);
            const signs = [...document.querySelectorAll(".k2-pic-sign[data-color]")].map((sign) => {
              const style = getComputedStyle(sign);
              return contrast(style.color, style.backgroundColor);
            });
            const lines = [...document.querySelectorAll(".k2-pic-app-line, .k2-pic-day[data-state=included] > path")].map((line) =>
              contrast(getComputedStyle(line).stroke, surface),
            );
            const words = [...document.querySelectorAll(".k2-pic-day[data-state=this]")].map((day) =>
              contrast(getComputedStyle(day.querySelector("text")!).fill, getComputedStyle(day.querySelector("rect")!).fill),
            );
            return [least(signs), least(lines), least(words)].every((value) => value >= 3)
              ? "ok"
              : `${app}: ${[least(signs), least(lines), least(words)]}`;
          });
        });
        expect(contrasts).toEqual(["ok", "ok", "ok", "ok"]);
      },
      "",
      dark,
    ));
