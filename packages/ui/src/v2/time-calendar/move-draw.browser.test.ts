import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type axeCore from "axe-core";
import { launchHookMs } from "../../../test/browser";
import { shopEvents } from "../../../test/time-calendar-events";
import {
  type At,
  atTime,
  boxes,
  changes,
  drag,
  finger,
  inDay,
  inside,
  leftovers,
  marked,
  newWindow,
  nextFrames,
  pageOfHours,
  pull,
  runClock,
  soon,
} from "../../../test/time-calendar-hand";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";

declare global {
  interface Window {
    axe?: typeof axeCore;
  }
}

const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", import.meta.dir), "utf8");

/** Drawing something new over days and hours, with the mouse and with a finger. */

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const WIDE = { width: 1126, height: 820 };
const scene = (rest: CalendarScene = {}): CalendarScene => ({
  views: "real",
  step: "month",
  date: "2027-03-10",
  events: shopEvents(),
  edits: "apply",
  ...rest,
});
const week = (rest: CalendarScene = {}) => scene({ step: "week", ...rest });

test("days are drawn in both directions and over the edge of a week", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    const [friday, tuesday] = [await inDay(page, "2027-03-19"), await inDay(page, "2027-03-23")];
    await pull(page, friday, tuesday);
    expect(await marked(page)).toEqual(["2027-03-19 – 2027-03-21", "2027-03-22 – 2027-03-23"]);
    expect(await page.locator(".k2-tcal-note").innerText()).toBe("5 Tage");
    await page.mouse.up();
    await page.locator(".k2-tcal-window").waitFor();
    // the browser's own click after letting go must not close it
    await page.waitForTimeout(100);
    expect((await newWindow(page))?.when).toBe("19.–23. März · 5 Tage");
    await page.keyboard.type("Umzug");
    await page.locator(".k2-tcal-window button[type='submit']").click();
    await nextFrames(page);
    expect(await changes(page)).toEqual(["create Umzug 2027-03-18T23:00 2027-03-23T23:00 all day"]);
    await drag(page, await inDay(page, "2027-03-31"), await inDay(page, "2027-03-29"));
    await page.locator(".k2-tcal-window").waitFor();
    await page.keyboard.type("Rückwärts");
    await page.keyboard.press("Enter");
    // the clocks change in the night before
    expect((await changes(page)).at(-1)).toBe("create Rückwärts 2027-03-28T22:00 2027-03-31T22:00 all day");
    await pull(page, friday, tuesday);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await page.waitForTimeout(80);
    expect(await soon(() => leftovers(page), [])).toEqual([]);
    expect([await newWindow(page), (await changes(page)).length]).toEqual([undefined, 2]);
  });
}, 30_000);

test("drawing over the hours opens the window beside the marked time, in both directions and never past midnight", async () => {
  await pages.open(week(), WIDE, async (page) => {
    await pull(page, await atTime(page, "2027-03-13", 14.55), await atTime(page, "2027-03-13", 17.05));
    expect(await marked(page)).toEqual(["14:30–17:00"]);
    await page.mouse.up();
    await page.locator(".k2-tcal-window").waitFor();
    expect((await newWindow(page))?.when).toBe("Sa, 13. März, 14:30–17:00");
    // next to the block, not on it
    const [block] = await boxes(page, ".k2-tcal-entry[data-drawn]");
    const [form] = await boxes(page, ".k2-tcal-window");
    expect(form!.top >= block!.bottom + 5 || form!.bottom <= block!.top - 5).toBe(true);
    await page.keyboard.type("Probe");
    await page.keyboard.press("Enter");
    await nextFrames(page);
    expect(await changes(page)).toEqual(["create Probe 2027-03-13T13:30 2027-03-13T16:00"]);
    // From where it began the time goes on to the other side, and a day ends at midnight.
    await drag(page, await atTime(page, "2027-03-08", 15.1), await atTime(page, "2027-03-08", 13.4));
    await page.locator(".k2-tcal-window").waitFor();
    expect((await newWindow(page))?.when).toBe("Mo, 8. März, 13:15–15:15");
    await page.keyboard.press("Escape");
    await pull(page, await atTime(page, "2027-03-08", 16), { x: (await atTime(page, "2027-03-08", 16)).x, y: WIDE.height - 2 });
    await page.waitForFunction(() => document.querySelector(".k2-tcal-entry[data-drawn]")?.textContent?.includes("16:00–00:00"));
    await page.mouse.up();
    await page.locator(".k2-tcal-window").waitFor();
    expect((await newWindow(page))?.when).toBe("Mo, 8. März, 16:00–00:00");
    await page.keyboard.press("Escape");
    expect(await leftovers(page)).toEqual([]);
  });
}, 30_000);

test("drawing over the edges of the hours stays in its week, and that week is what gets saved", async () => {
  // The pages only turn when the clock runs, so what goes sideways here is the browser's own scrolling of a selection.
  await pages.open(week({ manual: true }), WIDE, async (page) => {
    const before = await pageOfHours(page);
    const draw = async (from: At, to: At, when: string, title: string) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 12 });
      await runClock(page, 50);
      await page.waitForTimeout(400);
      await runClock(page, 50);
      expect({ title, ...(await pageOfHours(page)) }).toEqual({ title, ...before });
      await page.mouse.up();
      await runClock(page, 50);
      expect((await newWindow(page))?.when).toBe(when);
      await page.keyboard.type(title);
      await page.keyboard.press("Enter");
      await nextFrames(page);
      expect({ title, ...(await pageOfHours(page)) }).toEqual({ title, ...before });
    };
    const free = await atTime(page, "2027-03-10", 12.1);
    const times = await atTime(page, "2027-03-10", 14.05);
    await draw(free, { x: 40, y: times.y }, "Mi, 10. März, 12:00–14:00", "Über die Leiste");
    const [head] = await boxes(page, '.k2-tcal-heads[data-front] [data-day="2027-03-08"]');
    const y = head!.bottom - 8;
    await draw({ x: head!.left + 60, y }, { x: WIDE.width + 60, y }, "8.–14. März · 7 Tage", "Über den Rand");
    expect(await changes(page)).toEqual([
      "create Über die Leiste 2027-03-10T11:00 2027-03-10T13:00",
      "create Über den Rand 2027-03-07T23:00 2027-03-14T23:00 all day",
    ]);
  });
}, 30_000);

test("a finger creates by holding, and rolls when it moves on before", async () => {
  await pages.open(scene(), { ...WIDE, touch: true }, async (page) => {
    const [from, to] = [await inDay(page, "2027-03-23"), await inDay(page, "2027-03-24")];
    await finger(page, "pointerdown", from);
    await finger(page, "pointermove", { x: from.x + 12, y: from.y });
    await page.waitForTimeout(450);
    expect(await leftovers(page)).toEqual([]);
    await finger(page, "pointerup", from);
    await finger(page, "pointerdown", from);
    await page.waitForTimeout(450);
    expect(await marked(page)).toEqual(["2027-03-23"]);
    await finger(page, "pointermove", to);
    await nextFrames(page);
    expect(await marked(page)).toEqual(["2027-03-23 – 2027-03-24"]);
    await finger(page, "pointerup", to);
    await page.locator(".k2-tcal-window").waitFor();
    expect((await newWindow(page))?.when).toBe("23.–24. März · 2 Tage");
  });
}, 20_000);

test("a finger that only trembles while it holds changes neither what it marks nor the event below it", async () => {
  await pages.open(week(), { ...WIDE, touch: true }, async (page) => {
    // px before the next quarter of an hour, where the smallest way would already count
    const from = await atTime(page, "2027-03-11", 17.22);
    const near = { x: from.x + 3, y: from.y + 8 };
    await finger(page, "pointerdown", from);
    await page.waitForTimeout(450);
    await finger(page, "pointermove", near);
    await nextFrames(page);
    // so short that it only names its beginning
    expect(await marked(page)).toEqual(["17:00"]);
    await finger(page, "pointerup", near);
    await page.locator(".k2-tcal-window").waitFor();
    expect((await newWindow(page))?.when).toBe("Do, 11. März, 17:00–17:15");
    await page.keyboard.press("Escape");
    const event = await inside(page, "costs", 30);
    await finger(page, "pointerdown", event);
    await page.waitForTimeout(450);
    await finger(page, "pointermove", { x: event.x, y: event.y + 8 });
    await nextFrames(page);
    expect(await page.locator(".k2-tcal-ghost").innerText()).toContain("09:30–11:00");
    await finger(page, "pointerup", { x: event.x, y: event.y + 8 });
    await nextFrames(page);
    expect([await changes(page), await soon(() => leftovers(page), [])]).toEqual([[], []]);
  });
}, 20_000);

test("the calendar passes axe while something moves, light and dark", async () => {
  await pages.open(week(), WIDE, async (page) => {
    await page.addScriptTag({ content: axeSource });
    const check = async (state: string) => {
      await nextFrames(page);
      await page.waitForFunction(() =>
        document.getAnimations().every((animation) => animation.timeline !== document.timeline || animation.playState !== "running"),
      );
      const found = await page.evaluate(async () => {
        const result = await window.axe!.run(document.body, {
          elementRef: true,
          rules: { "label-content-name-mismatch": { enabled: false } },
          resultTypes: ["violations"],
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
        });
        // The entry in the hand stands back on purpose, and a short event is as low as its time.
        const meant = "[data-carried], .k2-tcal-hours .k2-tcal-entry";
        return result.violations.flatMap(({ id, nodes }) =>
          nodes
            .filter(({ element }) => !element?.closest(meant))
            .map(({ html, failureSummary }) => `${id}: ${html.slice(0, 160)} ${failureSummary}`),
        );
      });
      expect({ state, found }).toEqual({ state, found: [] });
    };
    for (const theme of ["light", "dark"]) {
      await page.evaluate((name) => {
        document.body.setAttribute("data-theme", name);
        document.body.style.background = "var(--k2-surface)";
      }, theme);
      await pull(page, await inside(page, "costs"), await atTime(page, "2027-03-12", 14));
      await check(`${theme}, moving`);
      await page.keyboard.press("Escape");
      await page.mouse.up();
    }
  });
}, 30_000);
