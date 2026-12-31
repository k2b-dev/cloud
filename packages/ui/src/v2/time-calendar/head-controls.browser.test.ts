import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { hoverInPlace, launchHookMs, settled, touchTargetMin } from "../../../test/browser";
import { axeFaultsInBothThemes, type CalendarPages, calendarPages } from "../../../test/time-calendar-page";

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const scene = { views: "real", step: "week", chooser: ["Laden", "Lager"] } as const;
const wide = { width: 1280 };
const chooser = (page: Page) => page.getByRole("button", { name: /^Kalender wählen/ });
const entry = (page: Page, name: string) => page.getByRole("menuitemcheckbox", { name });
const state = (page: Page) =>
  page.evaluate(() => ({
    step: document.querySelector<HTMLElement>(".k2-tcal")!.dataset.step,
    name: document.querySelector(".k2-tcal-controls > button")!.getAttribute("aria-label"),
    marked: getComputedStyle(document.querySelector(".k2-tcal-controls > button")!, "::before").content !== "none",
    menu: document.querySelector("[role=menu]")?.checkVisibility() ?? false,
    focus: document.activeElement?.closest("[role=menu]") ? "menu" : document.activeElement?.textContent?.trim(),
    days: document.querySelector(".k2-tcal-area")!.checkVisibility({ visibilityProperty: true }),
    instead: document.querySelector(".k2-tcal-instead")?.textContent ?? "",
  }));
/** Every button in the head that shows, with its box. */
const buttons = () =>
  [...document.querySelectorAll<HTMLElement>(".k2-tcal-head button:not(.k2-tcal-step, [role=menu] *)")]
    .filter((button) => button.checkVisibility())
    .map((button) => {
      const { left, top, right, bottom, width, height } = button.getBoundingClientRect();
      return { name: button.className, left, top, right, bottom, width, height };
    });

test("a calendar without controls of its page has the head it always had", async () => {
  await pages.open({ views: "real", step: "week" }, wide, async (page) => {
    expect(await page.locator(".k2-tcal-head > *").evaluateAll((parts) => parts.map((part) => part.className))).toEqual([
      "k2-tcal-heading",
      "k2-tcal-nav",
      "k2-tcal-slider",
      "k2-tcal-list-button",
    ]);
    expect(await page.locator(".k2-tcal-instead, .k2-tcal[data-instead]").count()).toBe(0);
  });
}, 20_000);

test("the control stands before Today and looks and answers like the button for the list", async () => {
  await pages.open(scene, wide, async (page) => {
    const list = page.locator(".k2-tcal-list-button");
    const look = (element: Element) => {
      const { backgroundColor, borderRadius, borderTopWidth, boxShadow, color, cursor, opacity, outline, outlineOffset } =
        getComputedStyle(element);
      const { width, height } = element.getBoundingClientRect();
      const icon = getComputedStyle(element.querySelector(".k2-icon")!).fontSize;
      return {
        backgroundColor,
        borderRadius,
        borderTopWidth,
        boxShadow,
        color,
        cursor,
        opacity,
        outline,
        outlineOffset,
        width,
        height,
        icon,
      };
    };
    const both = async () => {
      await settled(page);
      return [await chooser(page).evaluate(look), await list.evaluate(look)] as const;
    };
    const [rest, listRest] = await both();
    expect(rest).toEqual(listRest);
    expect([rest.width, rest.height, rest.borderTopWidth, rest.backgroundColor]).toEqual([30, 30, "0px", "rgba(0, 0, 0, 0)"]);
    expect(await chooser(page).innerText()).toBe("");

    await hoverInPlace(chooser(page));
    await settled(page);
    const hovered = await chooser(page).evaluate(look);
    await hoverInPlace(list);
    await settled(page);
    expect(hovered).toEqual(await list.evaluate(look));
    expect(hovered.backgroundColor).not.toBe(rest.backgroundColor);

    await page.mouse.move(0, 0);
    await page.keyboard.press("Tab");
    await chooser(page).focus();
    await settled(page);
    const focused = await chooser(page).evaluate(look);
    await list.focus();
    await settled(page);
    expect(focused).toEqual(await list.evaluate(look));
    expect(focused.outline).toContain("2px");

    // Open, it looks like the pressed button for the list.
    await chooser(page).focus();
    await page.keyboard.press("Enter");
    await entry(page, "Laden").waitFor();
    await settled(page);
    const open = await chooser(page).evaluate(look);
    await page.keyboard.press("Escape");
    await list.click();
    await page.mouse.move(0, 0);
    await settled(page);
    const pressed = await list.evaluate(look);
    expect([open.backgroundColor, open.color]).toEqual([pressed.backgroundColor, pressed.color]);
  });
}, 30_000);

test("every button keeps its size and none lies on another, from a wide page to a phone at 200 %", async () => {
  for (const { width, touch, least } of [
    { width: 1440, touch: false, least: 30 },
    { width: 640, touch: false, least: 30 },
    { width: 1024, touch: true, least: touchTargetMin },
    { width: 640, touch: true, least: touchTargetMin },
    { width: 390, touch: true, least: 34 },
    { width: 320, touch: true, least: 34 },
  ]) {
    await pages.open({ ...scene, step: "month", date: "2027-09-15", locale: "en" }, { width, touch }, async (page) => {
      const found = await page.evaluate(buttons);
      expect(found[0]!.name).toContain("k2-btn");
      for (const [at, one] of found.entries()) {
        expect({ width, name: one.name, large: Math.min(one.width, one.height) >= least }).toEqual({ width, name: one.name, large: true });
        for (const other of found.slice(at + 1)) {
          const apart = one.right <= other.left || other.right <= one.left || one.bottom <= other.top || other.bottom <= one.top;
          expect({ width, pair: `${one.name} ${other.name}`, apart }).toEqual({ width, pair: `${one.name} ${other.name}`, apart: true });
        }
      }
      // The title gives way before a button does.
      expect(await page.evaluate(() => document.querySelector(".k2-tcal-heading")!.getBoundingClientRect().right)).toBeLessThanOrEqual(
        found[0]!.left,
      );
      expect(Math.max(...found.map(({ right }) => right))).toBeLessThanOrEqual(width);
    });
  }
}, 60_000);

test("the choice goes on in the open menu when nothing is left to show, with the mouse, the keys and a finger", async () => {
  const none = {
    step: "week",
    name: "Kalender wählen: 0 gewählt",
    marked: true,
    menu: true,
    focus: "menu",
    days: false,
    instead: "Übliche Kalender",
  };
  const one = { ...none, name: "Kalender wählen: 1 gewählt", days: true, instead: "" };
  await pages.open(scene, wide, async (page) => {
    await page.evaluate(() => {
      Reflect.set(window, "chooserButton", document.querySelector(".k2-tcal-controls > button"));
    });
    await chooser(page).click();
    await entry(page, "Laden").click();
    await entry(page, "Lager").click();
    await settled(page);
    expect(await state(page)).toEqual(none);
    await entry(page, "Werkstatt").click();
    await settled(page);
    expect(await state(page)).toEqual(one);
    // The same button all the time, and a second press closes its menu once.
    expect(await page.evaluate(() => Reflect.get(window, "chooserButton") === document.querySelector(".k2-tcal-controls > button"))).toBe(
      true,
    );
    await page.keyboard.press("Escape");
    await settled(page);
    expect((await state(page)).menu).toBe(false);
  });
  await pages.open(scene, wide, async (page) => {
    await chooser(page).focus();
    await page.keyboard.press("Enter");
    await entry(page, "Laden").waitFor();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press(" ");
    await settled(page);
    expect(await state(page)).toEqual(none);
    // Keys of the calendar mean nothing in the menu.
    for (const key of ["j", "3", "+"]) await page.keyboard.press(key);
    await settled(page);
    expect(await state(page)).toEqual(none);
    expect(await page.evaluate(() => window.calendarPage.places.length)).toBe(0);
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await settled(page);
    expect(await state(page)).toEqual(one);
    await page.keyboard.press("Escape");
    await settled(page);
    expect(await page.evaluate(() => document.activeElement === document.querySelector(".k2-tcal-controls > button"))).toBe(true);
    // Back on the button they work as on every other button of the head.
    await page.keyboard.press("3");
    await settled(page);
    expect((await state(page)).step).toBe("month");
  });
  await pages.open({ ...scene, step: "month" }, { width: 390, touch: true }, async (page) => {
    await chooser(page).tap();
    await entry(page, "Laden").tap();
    await entry(page, "Lager").tap();
    await settled(page);
    expect(await state(page)).toEqual({ ...none, step: "month" });
    expect(await page.locator("[role=menu]").getAttribute("data-presentation")).toBe("sheet");
    await entry(page, "Werkstatt").tap();
    await settled(page);
    expect(await state(page)).toEqual({ ...one, step: "month" });
  });
}, 60_000);

test("what stands instead of the days leaves the head at work, and its focus goes on to the days", async () => {
  await pages.open({ ...scene, chooser: [] }, wide, async (page) => {
    const usual = page.getByRole("button", { name: "Übliche Kalender" });
    const place = () =>
      page.evaluate(() => {
        const [head, area, instead] = [".k2-tcal-head", ".k2-tcal-area", ".k2-tcal-instead"].map((part) => {
          const { left, top, width, height } = document.querySelector(part)?.getBoundingClientRect() ?? new DOMRect();
          return [left, top, width, height].join(" ");
        });
        return { head, area, instead };
      });
    const before = await place();
    expect(before.instead).toBe(before.area);
    // Nobody reaches the days below it, neither with a pointer nor with the keyboard.
    expect(await page.evaluate(() => document.elementFromPoint(400, 400)!.closest(".k2-tcal-area"))).toBeNull();
    await page.locator(".k2-tcal-list-button").focus();
    await page.keyboard.press("Tab");
    expect(await usual.evaluate((button) => button === document.activeElement)).toBe(true);
    const title = await page.locator(".k2-tcal-heading").innerText();
    await page.getByRole("button", { name: "Nächste Woche" }).click();
    await settled(page);
    expect(await page.locator(".k2-tcal-heading").innerText()).not.toBe(title);
    expect(await axeFaultsInBothThemes(page)).toEqual([]);
    await usual.focus();
    await page.keyboard.press("Enter");
    await settled(page);
    const after = await place();
    expect([after.head, after.area]).toEqual([before.head, before.area]);
    expect(await page.evaluate(() => document.activeElement!.closest(".k2-tcal-area") !== null)).toBe(true);
  });
}, 30_000);
