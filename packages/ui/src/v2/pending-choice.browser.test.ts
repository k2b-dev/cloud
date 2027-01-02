import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Locator, Page } from "playwright";
import { launchBrowser, launchHookMs, missedByFinger, pageErrors, settled } from "../../test/browser";
import { demoBundle, openDemo, serverMarkup } from "../../test/v2-behavior/harness";
import type { PendingState } from "../../test/v2-pending.demo";
import { measureV2Layout } from "./testing";

// A tile of `Pending` with a small choice after its label (`PendingItem choice`), such as the account behind a figure.
// The first tile of the demo is a link, the second one a button.

const css =
  (await Bun.file(new URL("v2.css", import.meta.url)).text()) +
  "html,body{margin:0}#root{display:flex;height:100dvh}.ti{display:inline-block;width:1em;height:1em}";
let browser: Browser;
let bundle: string;
let markup: string;
beforeAll(async () => {
  [browser, bundle, markup] = await Promise.all([launchBrowser(), demoBundle("../v2-pending"), serverMarkup("../v2-pending")]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const demo = async (
  width: number,
  steps: (page: Page) => Promise<void>,
  options: { theme?: "dark"; lang?: "en"; touch?: boolean; state?: Partial<PendingState> } = {},
) => {
  const { state, ...open } = options;
  const page = await openDemo(browser, bundle, css, { markup, width, head: ['document.documentElement.classList.add("k2-ui")'], ...open });
  const errors = pageErrors(page);
  try {
    await change(page, { count: 3, choice: "own", ...state });
    await steps(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};
const change = async (page: Page, next: Partial<PendingState>) => {
  await page.evaluate((state) => window.__pending(state), next);
  await settled(page);
};
const tile = (page: Page, place: number) => page.locator(".k2-pending-tile").nth(place);
const choice = (page: Page, place: number) => tile(page, place).getByRole("combobox", { name: "Konto", exact: true });
const log = (page: Page) => page.evaluate(() => window.__pendingLog);
const box = async (locator: Locator) => (await locator.boundingBox())!;
const openList = async (page: Page) => {
  const list = page.getByRole("listbox");
  await list.waitFor();
  await settled(page);
  return list;
};

for (const width of [1440, 390])
  for (const [place, heard] of [
    [0, "navigate:Angebote freigeben"],
    [1, "open:Erinnerungen senden"],
  ] as const)
    test(`${width} px: a press on the choice of "${heard}" opens only its list, a press beside it opens the tile`, () =>
      demo(width, async (page) => {
        await choice(page, place).click();
        const list = await openList(page);
        expect(await log(page)).toEqual([]);
        await list.getByRole("option", { name: "Rücklagen", exact: true }).click();
        await list.waitFor({ state: "hidden" });
        await settled(page);
        expect(await log(page)).toEqual(["choose:save"]);
        expect(await choice(page, place).innerText()).toBe("Rücklagen");
        // right before the choice, on the second line under it and at both ends of the tile
        const at = await box(choice(page, place));
        const whole = await box(tile(page, place));
        const presses = [
          { x: at.x - 24, y: at.y + at.height / 2 },
          { x: at.x + at.width / 2, y: whole.y + whole.height - 4 },
          { x: whole.x + 4, y: whole.y + whole.height / 2 },
          { x: whole.x + whole.width - 4, y: whole.y + whole.height / 2 },
        ];
        for (const { x, y } of presses) {
          await page.mouse.click(x, y);
          await settled(page);
        }
        expect(await log(page)).toEqual(["choose:save", ...presses.map(() => heard)]);
        expect(await page.getByRole("listbox").count()).toBe(0);
      }));

test("the keyboard reaches the tile and then its choice, and each does its own", () =>
  demo(1440, async (page) => {
    await page.evaluate(() => document.querySelector<HTMLElement>('.k2-pending [data-k2-slot="open"]')!.focus());
    await page.keyboard.press("Tab");
    await choice(page, 0).and(page.locator(":focus-visible")).waitFor();
    await page.keyboard.press("Enter");
    await openList(page);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.getByRole("listbox").waitFor({ state: "hidden" });
    await settled(page);
    expect(await log(page)).toEqual(["choose:save"]);
    // the open list and its options were drawn anew with the new account: the focus is back on the choice, not on the tile
    await choice(page, 0).and(page.locator(":focus")).waitFor();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await log(page)).toEqual(["choose:save", "navigate:Angebote freigeben"]);
  }));

test("no control stands inside another one, and both say what they are", () =>
  demo(1440, async (page) => {
    expect(await page.locator(".k2-pending :is(a, button) :is(a, button, input, [role=combobox])").count()).toBe(0);
    const said = () => page.getByRole("region", { name: "Anstehend" }).ariaSnapshot();
    const words = await said();
    expect(words).toContain('link "3 Angebote freigeben, Girokonto, Dezember, 2.040,00 €"');
    expect(words).toContain('button "12 Erinnerungen senden, Girokonto, Dezember, 8.315,50 €"');
    expect(words.match(/combobox "Konto".*/g)).toEqual(['combobox "Konto": Girokonto', 'combobox "Konto": Girokonto']);
    // the words that the name of the tile says are not said a second time
    expect(words).not.toMatch(/text:.*(Angebote|Dezember|2\.040)/);
    await change(page, { set: "Angebote freigeben" });
    expect(await said()).toContain('link "3 Angebote freigeben, Girokonto, Dezember, 2.040,00 €. Filter aufheben"');
    // a tile that opens nothing is plain text with a choice
    await change(page, { set: undefined, choice: "plain" });
    const plain = await said();
    expect(plain).toMatch(/Angebote freigeben/);
    expect(plain).not.toMatch(/link "3 Angebote/);
    await choice(page, 0).click();
    await openList(page);
  }));

for (const theme of ["light", "dark"] as const)
  for (const width of [1440, 390])
    test(`${theme}, ${width} px: the choice has the type of the label, and a long option is cut and moves no figure`, () =>
      demo(
        width,
        async (page) => {
          const look = () =>
            tile(page, 0).evaluate((tile) => {
              const at = (selector: string) => tile.querySelector(selector)!.getBoundingClientRect();
              const type = (selector: string) => {
                const { fontFamily, fontSize, fontWeight, lineHeight, color } = getComputedStyle(tile.querySelector(selector)!);
                return [fontFamily, fontSize, fontWeight, lineHeight, color].join(" ");
              };
              const value = tile.querySelector(".k2-pending-choice .k2-input-value")!;
              const figure = at(".k2-pending-amount");
              return {
                height: tile.getBoundingClientRect().height,
                label: type(".k2-pending-label"),
                value: type(".k2-pending-choice .k2-input-value"),
                lines: Math.abs(at(".k2-pending-label").top - value.getBoundingClientRect().top),
                after: Math.round(at('[data-k2-part="Select"]').left - at(".k2-pending-label").right),
                figure: [figure.left, figure.top, figure.width],
                free: figure.left - at('[data-k2-part="Select"]').right,
                cut: value.scrollWidth > value.clientWidth && getComputedStyle(value).textOverflow,
              };
            });
          const short = await look();
          expect(short.value).toBe(short.label);
          expect(short.height).toBe(56);
          // on the phone a short option may be cut too, depending on the width of the letters
          if (width === 1440) expect(short.cut).toBe(false);
          expect(short.lines).toBeLessThanOrEqual(0.5);
          expect(short.after).toBeLessThanOrEqual(24);
          await change(page, { choice: "long" });
          const long = await look();
          expect(long).toEqual({ ...short, free: long.free, cut: "ellipsis" });
          expect(long.free).toBeGreaterThanOrEqual(11);
          expect((await measureV2Layout(page)).problems).toEqual([]);
        },
        theme === "dark" ? { theme } : {},
      ));

test("a finger has 44 px on the choice", () =>
  demo(
    390,
    async (page) => {
      expect(await missedByFinger(page.locator(".k2-pending").getByRole("combobox"))).toEqual([]);
      const at = await box(choice(page, 0));
      await page.touchscreen.tap(at.x + at.width / 2, at.y + at.height + 10);
      await openList(page);
      expect(await log(page)).toEqual([]);
    },
    { touch: true },
  ));

test("a tile whose figure loads, is missing or failed stays where it is, with its choice and the focus on it", () =>
  demo(1440, async (page) => {
    await choice(page, 0).focus();
    const places = () =>
      page
        .locator(".k2-pending-tile, .k2-pending-choice [data-k2-part='Select']")
        .evaluateAll((parts) => parts.map((part) => JSON.stringify(part.getBoundingClientRect())));
    await settled(page);
    const before = await places();
    for (const amount of ["loading", "empty", "failed", "there"] as const) {
      await change(page, { amount });
      expect(await places()).toEqual(before);
      await choice(page, 0).and(page.locator(":focus")).waitFor();
    }
  }));
