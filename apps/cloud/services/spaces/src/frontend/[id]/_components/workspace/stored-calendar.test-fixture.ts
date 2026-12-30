import { expect } from "bun:test";
import type { Page } from "playwright";
import { settled } from "../../../../../../../../../packages/ui/test/browser";
import { at, DAYS, TOAST } from "./stored-space.test-fixture";

/** What a person does in the calendar of a stored Space, and what it shows. */

export type Shown = { title: string; day: number; hour: number };
export const words = (events: Shown[]) => events.map(({ title, day, hour }) => `${title} ${DAYS[day]} ${hour}`).sort();
export const stored = (events: Shown[]) => events.map(({ title, day, hour }) => `${title} ${at(day, hour)}`).sort();

/** Always the same row of numbers from 0 to 1. */
export const numbers = (seed: number) => () => {
  seed = (seed * 48_271) % 2_147_483_647;
  return seed / 2_147_483_647;
};
export const gate = () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  return { held: promise, release: resolve };
};

/** What the week shows, as "title day hour": every entry once for each place it stands at. */
export const shownEvents = (tab: Page) =>
  tab.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-front] > [data-day]")]
      .flatMap((day) => {
        const { y, height } = day.getBoundingClientRect();
        return [...day.querySelectorAll<HTMLElement>("[data-entry]")].map((entry) => {
          const quarter = Math.round(((entry.getBoundingClientRect().y - y) / height) * 96);
          const title = entry.querySelector(".k2-tcal-title")?.textContent ?? entry.textContent;
          return `${title} ${day.dataset.day} ${quarter / 4}`;
        });
      })
      .sort(),
  );

/**
 * A place on the event where nothing lies above it and no edge is pulled, and the size of a day and an hour. As far from
 * the sides of the day as it goes: something held at the side of the calendar turns the page.
 */
export const grip = async (tab: Page, { title, day, hour }: Shown) => {
  await settled(tab);
  const found = await tab.evaluate(
    ({ title, key, hour }) => {
      const column = document.querySelector<HTMLElement>(`[data-front] > [data-day="${key}"]`);
      if (!column) return undefined;
      const box = column.getBoundingClientRect();
      for (const entry of column.querySelectorAll<HTMLElement>("[data-entry]")) {
        const { x, y, width, height } = entry.getBoundingClientRect();
        if (entry.querySelector(".k2-tcal-title")?.textContent !== title) continue;
        if (Math.abs(((y - box.y) / box.height) * 24 - hour) > 0.1) continue;
        let best: { x: number; y: number; side: number } | undefined;
        for (let down = 8; down < height - 8; down += 6)
          for (let across = 3; across < width - 3; across += 6) {
            const at = { x: x + across, y: y + down };
            const under = document.elementFromPoint(at.x, at.y);
            const side = Math.min(at.x - box.x, box.right - at.x);
            if (under && !under.closest("[data-grip]") && under.closest("[data-entry]") === entry && side > (best?.side ?? 0))
              best = { ...at, side };
          }
        if (best) return { ...best, day: box.width, hour: box.height / 24, bottom: y + height };
      }
    },
    { title, key: DAYS[day]!, hour },
  );
  if (!found) throw new Error(`${title} is not free to take on ${DAYS[day]} at ${hour}: ${(await shownEvents(tab)).join(", ")}`);
  return found;
};
export const drop = async (tab: Page, from: Shown, to: Omit<Shown, "title">) => {
  const { x, y, day, hour } = await grip(tab, from);
  await tab.mouse.move(x, y);
  await tab.mouse.down();
  await tab.mouse.move(x + (to.day - from.day) * day, y + (to.hour - from.hour) * hour, { steps: 5 });
  await tab.mouse.up();
  await settled(tab);
};
export const answer = async (tab: Page, question: string, choice: RegExp) => {
  const dialog = tab.getByRole("dialog", { name: question });
  await dialog.getByRole("button", { name: choice }).click();
  await dialog.waitFor({ state: "hidden" });
  await settled(tab);
};
/** An event of a series. "This and future" cuts the series, and the later part goes on as one of its own. */
export type InSeries = Shown & { part: number };
export const movedInSeries = (events: InSeries[], index: number, by: number, choice: RegExp, days = 0) => {
  const { part } = events[index]!;
  const later = 1 + Math.max(...events.map((event) => event.part));
  for (const [other, event] of events.entries()) {
    if (event.part !== part) continue;
    if (other === index || choice === ALL || (choice === FOLLOWING && other > index)) {
      event.hour += by;
      event.day += days;
    }
    if (choice === FOLLOWING && other >= index) event.part = later;
  }
};
export const MOVE = "Edit recurring event";
export const DELETE = "Delete recurring event";
export const ONE = /This occurrence/;
export const FOLLOWING = /This and future/;
export const ALL = /Entire series/;

/** Waits until the calendar shows exactly these events. */
export const shows = async (tab: Page, events: Shown[]) => {
  const wanted = words(events);
  const deadline = Date.now() + 8000;
  let now = await shownEvents(tab);
  while (JSON.stringify(now) !== JSON.stringify(wanted) && Date.now() < deadline) {
    await Bun.sleep(50); // real clock: the page reads again in its own time
    now = await shownEvents(tab);
  }
  expect(now).toEqual(wanted);
};
/** Waits until every change has its answer and the calendar has read again. */
export const saved = async (tab: Page, control: { busy: number }) => {
  for (let still = 0; still < 6; still++) {
    if (control.busy > 0 || (await tab.locator(".k2-tcal [data-carried]").count()) > 0) still = -1;
    await Bun.sleep(50); // real clock: the page sends the next request only after an answer
  }
  await settled(tab);
};
export const reload = async (tab: Page) => {
  await tab.reload();
  await tab.waitForSelector('body[data-ready="true"]');
  await settled(tab);
};

export const openDetails = async (tab: Page, event: Shown) => {
  const { x, y } = await grip(tab, event);
  await tab.mouse.click(x, y);
  await tab.locator('.k2-tcal-window[data-kind="card"]').getByRole("link", { name: "Open" }).click();
  await tab.waitForURL((url) => url.searchParams.has("item"));
  await tab.getByRole("button", { name: "More item actions" }).waitFor();
};
/** Undo has gone. */
export const gone = async (tab: Page, control: { busy: number }) => {
  await tab.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await saved(tab, control);
};

/** What the server has in this week, as the calendar should show it. */
export const thisWeek = (events: string[]): Shown[] =>
  events.flatMap((event) => {
    const [title, start] = event.split(" ") as [string, string];
    const hours = (Date.parse(start) - Date.parse(at(0, 0))) / 3_600_000;
    return hours >= 0 && hours < 168 ? [{ title, day: Math.floor(hours / 24), hour: hours % 24 }] : [];
  });
export const refusal = (tab: Page) =>
  tab
    .locator(TOAST)
    .getByText(/your change was not saved|nothing was changed/)
    .first()
    .waitFor();
/** Pulls the lower edge of an event. */
export const stretch = async (tab: Page, event: Shown, hours: number) => {
  const { x, hour, bottom } = await grip(tab, event);
  await tab.mouse.move(x, bottom - 2);
  await tab.mouse.down();
  await tab.mouse.move(x, bottom - 2 + hours * hour, { steps: 5 });
  await tab.mouse.up();
  await settled(tab);
};

export const tryAgain = (tab: Page) => tab.locator(TOAST).getByRole("button", { name: "Try again" }).last().click();
export const keyMenu = async (tab: Page, event: Shown) => {
  await focusEvent(tab, event);
  await tab.keyboard.press("Shift+F10");
  await tab.getByRole("menuitem", { name: "Duplicate" }).waitFor();
};
export const focusEvent = async (tab: Page, event: Shown) => {
  const { x, y } = await grip(tab, event);
  await tab.evaluate(({ x, y }) => document.elementFromPoint(x, y)!.closest<HTMLElement>("[data-entry]")!.focus(), { x, y });
};

/** Opens the small window at a time of the week and types a title. */
export const newAt = async (tab: Page, { day, hour }: { day: number; hour: number }, title: string) => {
  await settled(tab);
  const column = (await tab.locator(`[data-front] > [data-day="${DAYS[day]}"]`).boundingBox())!;
  await tab.mouse.dblclick(column.x + column.width / 2, column.y + (column.height / 24) * (hour + 0.1));
  const window = tab.locator('.k2-tcal-window[data-kind="new"]');
  await window.waitFor();
  await tab.keyboard.type(title);
  return window;
};

/** Waits until the server has answered everything, also while something is held. */
export const answered = async (tab: Page, control: { busy: number }) => {
  for (let still = 0; still < 6; still++) {
    if (control.busy > 0) still = -1;
    await Bun.sleep(50); // real clock: the page sends the next request only after an answer
  }
  await tab.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
};
/** Each way has a space and a page of its own and mostly waits for the calendar, so two of them run side by side. */
export const inPairs = async <Way>(ways: readonly Way[], run: (way: Way) => Promise<void>) => {
  for (let at = 0; at < ways.length; at += 2) await Promise.all(ways.slice(at, at + 2).map(run));
};
/** Waits until the focus is on this event at the place where the calendar shows it. A glide ends in its own time. */
export const focused = async (tab: Page, event: Shown) => {
  const wanted = words([event])[0]!;
  await tab.waitForFunction((wanted) => {
    const entry = document.activeElement?.closest<HTMLElement>("[data-entry]");
    const day = entry?.closest<HTMLElement>("[data-day]");
    if (!entry || !day) return false;
    const [box, own] = [day.getBoundingClientRect(), entry.getBoundingClientRect()];
    const hour = Math.round(((own.y - box.y) / box.height) * 96) / 4;
    return `${entry.querySelector(".k2-tcal-title")?.textContent} ${day.dataset.day} ${hour}` === wanted;
  }, wanted);
};
