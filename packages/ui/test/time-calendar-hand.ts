import type { Page } from "playwright";
import type { SceneChange } from "./v2-time-calendar.fixture";

/** What someone's hand does in a time calendar, and what stands there afterwards, for the browser tests of it. */

export type At = { x: number; y: number };
export type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number };

const boxOf = (element: Element) => {
  const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
  return { left, top, right, bottom, width, height };
};
/** The places of the pieces of an entry in the picture, from the first one on. */
export const pieces = (page: Page, id: string): Promise<Box[]> =>
  page.locator(`.k2-tcal-area [data-entry="${id}"]`).evaluateAll((all) =>
    all
      .filter((element) => element.closest("[aria-hidden='true']") === null && element.getBoundingClientRect().height > 0)
      .map((element) => {
        const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
        return { left, top, right, bottom, width, height };
      }),
  );
export const boxes = (page: Page, selector: string): Promise<Box[]> =>
  page.locator(selector).evaluateAll((all, run) => all.map(new Function(`return ${run}`)()), String(boxOf));
/** The middle of an entry, or `dx` px from its left edge. */
export const inside = async (page: Page, id: string, dx?: number): Promise<At> => {
  const [box] = await pieces(page, id);
  if (!box) throw new Error(`"${id}" is not in the picture`);
  return { x: dx === undefined ? box.left + box.width / 2 : box.left + dx, y: box.top + Math.min(box.height / 2, 30) };
};
/** A free place of a day in the band, below its entries. */
export const inDay = async (page: Page, key: string, share = 0.9): Promise<At> => {
  const box = await page.locator(`.k2-tcal-week [data-day="${key}"]`).boundingBox();
  if (!box) throw new Error(`${key} is not in the picture`);
  return { x: box.x + box.width / 2, y: box.y + box.height * share };
};
/** The place of a time in the hours, `across` px from the left edge of its day. */
export const atTime = (page: Page, key: string, hour: number, across?: number): Promise<At> =>
  page.locator(`[data-front] > .k2-tcal-hour-day[data-day="${key}"]`).evaluate(
    (column, { at, dx }) => {
      const { left, top, width, height } = column.getBoundingClientRect();
      return { x: left + (dx ?? width / 2), y: top + (at * height) / 24 };
    },
    { at: hour, dx: across },
  );

/** Presses at one place and goes to another in a few steps, without letting go. */
export const pull = async (page: Page, from: At, to: At, steps = 6) => {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps });
  await nextFrames(page);
};
export const drag = async (page: Page, from: At, to: At, steps = 6) => {
  await pull(page, from, to, steps);
  await page.mouse.up();
  await nextFrames(page);
};
export const nextFrames = (page: Page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(undefined)))));

/** The changes the page heard of: what, which one, from when and to when. */
export const changes = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    window.calendarPage.changes.map(({ what, name, start, end, allDay }: SceneChange) =>
      [what, name, start.slice(0, 16), end.slice(0, 16), ...(allDay ? ["all day"] : [])].join(" "),
    ),
  );
/** Everything that belongs to a movement and must be gone after it. */
export const leftovers = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const root = document.querySelector<HTMLElement>(".k2-tcal")!;
    const left = [...root.querySelectorAll(".k2-tcal-mark, .k2-tcal-ghost, .k2-tcal-note, [data-drawn], [data-carried]")].map(
      (element) => element.className + (element.hasAttribute("data-carried") ? ` ${element.getAttribute("data-carried")}` : ""),
    );
    if (root.dataset.carrying) left.push(`carrying ${root.dataset.carrying}`);
    if (window.calendarPage.calendar!.kept()) left.push("kept");
    return left;
  });
export const toast = (page: Page) => page.locator(".k2-toast");
