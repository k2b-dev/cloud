import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type axeCore from "axe-core";
import type { Page } from "playwright";
import { browserName, launchHookMs } from "../../../test/browser";
import { shopEvents } from "../../../test/time-calendar-events";
import {
  atRest,
  atTime,
  boxes,
  changes,
  drag,
  finger,
  inDay,
  leftovers,
  marked,
  newWindow,
  nextFrames,
  pageOfPicture,
  pieces,
  pinchAt,
  pull,
  toast,
} from "../../../test/time-calendar-hand";
import { type CalendarPages, calendarPages, swing } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";

declare global {
  interface Window {
    axe?: typeof axeCore;
  }
}

const axeSource = readFileSync(Bun.resolveSync("axe-core/axe.min.js", import.meta.dir), "utf8");

/** Creating an entry, in every way there is, and that nothing typed gets lost. */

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
const plus = (page: Page) => page.locator(".k2-tcal-plus");
const focused = (page: Page) =>
  page.evaluate(() => {
    const { day, entry, hour } = (document.activeElement as HTMLElement).dataset;
    return entry ?? [day, hour].filter(Boolean).join(" ");
  });
const typed = async (page: Page) => (await newWindow(page))?.text;

test("the + of the day below the pointer opens the window, and Enter creates it once", async () => {
  await pages.open(scene({ edits: "wait" }), WIDE, async (page) => {
    const at = await inDay(page, "2027-03-23");
    await page.mouse.click(at.x, at.y);
    await page.waitForTimeout(350);
    expect([await changes(page), await newWindow(page), await leftovers(page)]).toEqual([[], undefined, []]);
    await page.mouse.move(at.x + 4, at.y);
    await plus(page).waitFor();
    const [cell] = await boxes(page, '[data-day="2027-03-23"]');
    const [sign] = await boxes(page, ".k2-tcal-plus");
    expect([cell!.right - sign!.right, sign!.top - cell!.top, sign!.width]).toEqual([4, 3, 22]);
    await plus(page).click();
    expect(await newWindow(page)).toEqual({ text: "", when: "Di, 23. März", ready: false, typing: true });
    expect([await marked(page), await plus(page).count()]).toEqual([["2027-03-23"], 0]);
    await page.keyboard.press("Enter");
    expect([await typed(page), await changes(page)]).toEqual(["", []]);
    await page.keyboard.type("Regale liefern");
    await page.keyboard.press("Enter");
    // it stands there at once, and the window waits for the answer
    expect(await page.locator(".k2-tcal-area .k2-tcal-entry", { hasText: "Regale liefern" }).count()).toBe(1);
    expect(await typed(page)).toBe("Regale liefern");
    await page.keyboard.press("Enter");
    expect(await changes(page)).toEqual(["create Regale liefern 2027-03-22T23:00 2027-03-23T23:00 all day"]);
    await page.evaluate(() => window.calendarPage.changes[0]!.answer());
    await nextFrames(page);
    expect([await newWindow(page), await leftovers(page), await focused(page)]).toEqual([undefined, [], "2027-03-23"]);
    expect(await page.locator(".k2-tcal-area .k2-tcal-entry", { hasText: "Regale liefern" }).count()).toBe(1);
  });
}, 30_000);

test("a double click opens it too, Escape throws it away, and a click beside it never does", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    const at = await inDay(page, "2027-03-25");
    const beside = await inDay(page, "2027-03-02");
    await page.mouse.dblclick(at.x, at.y);
    expect([(await newWindow(page))?.when, await marked(page)]).toEqual(["Do, 25. März", ["2027-03-25"]]);
    await page.keyboard.type("Wieder weg");
    await page.keyboard.press("Escape");
    expect([await newWindow(page), await changes(page), await leftovers(page)]).toEqual([undefined, [], []]);
    await page.mouse.dblclick(at.x, at.y);
    await page.keyboard.type("Halb getippt");
    // on a day, on an entry and on a button of the head: it does nothing but bring the focus back
    const tour = (await pieces(page, "tour"))[0]!;
    const [arrow] = await boxes(page, ".k2-tcal-arrow");
    for (const { x, y } of [beside, { x: tour.left + 20, y: tour.top + 8 }, { x: arrow!.left + 10, y: arrow!.top + 10 }]) {
      await page.mouse.click(x, y);
      await nextFrames(page);
      expect(await newWindow(page)).toEqual({ text: "Halb getippt", when: "Do, 25. März", ready: true, typing: true });
    }
    expect(await page.locator(".k2-tcal-window").count()).toBe(1);
    await page.locator(".k2-tcal-new-title").fill("");
    await page.mouse.click(beside.x, beside.y);
    expect([await newWindow(page), await leftovers(page)]).toEqual([undefined, []]);
    // An empty one closes, and the click counts for what lies below it.
    await page.mouse.dblclick(at.x, at.y);
    await page.mouse.click(tour.left + 20, tour.top + 8);
    expect(await page.locator(".k2-tcal-window h4").innerText()).toBe("Rundgang durch das Lager");
  });
}, 30_000);

test("the hours offer a time with a double click, with the + and on their heads", async () => {
  await pages.open(week(), WIDE, async (page) => {
    const at = await atTime(page, "2027-03-08", 11.7);
    await page.mouse.click(at.x, at.y);
    await page.waitForTimeout(350);
    expect([await newWindow(page), await changes(page)]).toEqual([undefined, []]);
    await page.mouse.dblclick(at.x, at.y);
    expect([(await newWindow(page))?.when, await marked(page)]).toEqual(["Mo, 8. März, 11:30–12:30", ["11:30–12:30"]]);
    // next to the block, not on it
    const [block] = await boxes(page, ".k2-tcal-entry[data-drawn]");
    const [form] = await boxes(page, ".k2-tcal-window");
    expect(form!.top >= block!.bottom + 5 || form!.bottom <= block!.top - 5).toBe(true);
    await page.keyboard.type("Probe");
    await page.keyboard.press("Enter");
    await nextFrames(page);
    expect(await changes(page)).toEqual(["create Probe 2027-03-08T10:30 2027-03-08T11:30"]);
    const lower = await atTime(page, "2027-03-08", 13.2);
    await page.mouse.move(lower.x, lower.y);
    await plus(page).click();
    expect((await newWindow(page))?.when).toBe("Mo, 8. März, 13:00–14:00");
    await page.keyboard.press("Escape");
    const [head] = await boxes(page, '.k2-tcal-heads[data-front] [data-day="2027-03-08"]');
    await page.mouse.move(head!.left + 60, head!.top + 14);
    await plus(page).click();
    expect((await newWindow(page))?.when).toBe("Mo, 8. März");
    await page.keyboard.type("Ganzer Tag");
    await page.keyboard.press("Enter");
    await nextFrames(page);
    expect((await changes(page)).at(-1)).toBe("create Ganzer Tag 2027-03-07T23:00 2027-03-08T23:00 all day");
    expect(await leftovers(page)).toEqual([]);
  });
}, 30_000);

test("what was typed survives rolling, zooming, new events, another width and another view", async () => {
  await pages.open(week(), WIDE, async (page) => {
    const at = await atTime(page, "2027-03-11", 17.2);
    await page.mouse.dblclick(at.x, at.y);
    await page.keyboard.type("Halb");
    const state = () =>
      page.evaluate(() => {
        const { calendar } = window.calendarPage;
        return [document.querySelector<HTMLInputElement>(".k2-tcal-new-title")?.value, calendar!.step(), calendar!.from()];
      });
    const start = await state();
    const same = async (what: string) => expect([what, ...(await state())]).toEqual([what, ...start]);
    const free = { x: at.x - 250, y: at.y - 250 };
    await pinchAt(page, free, 1 / 30);
    await page.waitForTimeout(400);
    await same("pinched together");
    await pinchAt(page, free, 30);
    await page.waitForTimeout(400);
    await same("pinched apart");
    await page.mouse.move(free.x, free.y);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, 120);
    await page.keyboard.up("Control");
    await page.waitForTimeout(350);
    await same("a notch with Ctrl");
    const steps = await boxes(page, ".k2-tcal-step");
    await drag(page, { x: steps[1]!.left + 12, y: steps[1]!.top + 10 }, { x: steps.at(-1)!.left + 12, y: steps[1]!.top + 10 });
    await same("the slider");
    await page.locator(".k2-tcal-today").click();
    await same("today");
    // Fingers over the window mean the calendar below it: a page on, with the text, and nothing scrolls up or down there.
    const [form] = await boxes(page, ".k2-tcal-window");
    const scrolled = () => page.locator(".k2-tcal-hours-scroll").evaluate((hours) => hours.scrollTop);
    const before = await scrolled();
    await page.mouse.move(form!.left + 30, form!.top + 6);
    await page.mouse.wheel(0, 90);
    await page.waitForTimeout(200);
    expect(await scrolled()).toBe(before);
    const pagesOn = await swing(page, 320);
    await atRest(page);
    expect(await state()).toEqual([start[0]!, start[1]!, (start[2] as number) + 7 * pagesOn]);
    // back again, by as many swipes as that takes
    for (let on = pagesOn; on !== 0; ) {
      on += await swing(page, on > 0 ? -320 : 320);
      await atRest(page);
      expect(await state()).toEqual([start[0]!, start[1]!, (start[2] as number) + 7 * on]);
    }
    await same("swiped back");
    // new events, a narrow place, and a view that the page opens itself
    await page.evaluate(() => window.calendarPage.setEvents([]));
    await nextFrames(page);
    await same("new events");
    await page.setViewportSize({ width: 520, height: 820 });
    await page.waitForFunction(() => {
      const { left, right } = document.querySelector(".k2-tcal-window")!.getBoundingClientRect();
      return window.innerWidth === 520 && left >= 8 && right <= 512;
    });
    expect((await state())[0]).toBe("Halb");
    const [narrow] = await boxes(page, ".k2-tcal-window");
    expect(narrow!.left >= 8 && narrow!.right <= 512).toBe(true);
    await page.setViewportSize(WIDE);
    await atRest(page);
    await page.evaluate(() => window.calendarPage.setPlace({ step: "month", date: "2027-03-10" }));
    await atRest(page);
    expect((await state()).slice(0, 2)).toEqual(["Halb", "month"]);
    await page.locator(".k2-tcal-new-title").press("Enter");
    await nextFrames(page);
    expect(await changes(page)).toEqual(["create Halb 2027-03-11T16:00 2027-03-11T17:00"]);
    expect([await newWindow(page), await leftovers(page)]).toEqual([undefined, []]);
  });
}, 40_000);

test("in the band the window goes along while it rolls, and nothing zooms", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    const at = await inDay(page, "2027-03-17");
    await page.mouse.dblclick(at.x, at.y);
    await page.keyboard.type("Halb");
    const gap = async () => {
      const [mark] = await boxes(page, ".k2-tcal-mark");
      const [form] = await boxes(page, ".k2-tcal-window");
      return Math.round(form!.top - mark!.bottom);
    };
    // the window comes in for a moment
    await atRest(page);
    const before = [await gap(), (await boxes(page, ".k2-tcal-mark"))[0]!.top] as const;
    await page.mouse.move(at.x, at.y - 200);
    await page.mouse.wheel(0, 90);
    await page.waitForFunction((top) => document.querySelector(".k2-tcal-mark")!.getBoundingClientRect().top < top - 40, before[1]);
    await atRest(page);
    const [mark] = await boxes(page, ".k2-tcal-mark");
    expect(mark!.top).toBeLessThan(before[1] - 40);
    expect([await gap(), await marked(page), await typed(page)]).toEqual([before[0], ["2027-03-17"], "Halb"]);
    await pinchAt(page, { x: at.x, y: at.y - 200 }, 3);
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => window.calendarPage.calendar!.step())).toBe("month");
  });
}, 20_000);

test("the window stays with what was typed when the application refuses it", async () => {
  await pages.open(scene({ edits: "wait" }), WIDE, async (page) => {
    const at = await inDay(page, "2027-03-23");
    await page.mouse.dblclick(at.x, at.y);
    await page.keyboard.type("Regale");
    await page.keyboard.press("Enter");
    await page.evaluate(() => window.calendarPage.changes[0]!.refuse("Der Tag ist gesperrt."));
    await nextFrames(page);
    expect(await page.locator(".k2-tcal-window [role='alert']").innerText()).toBe("Der Tag ist gesperrt.");
    expect([await newWindow(page), await marked(page)]).toEqual([
      { text: "Regale", when: "Di, 23. März", ready: true, typing: true },
      ["2027-03-23"],
    ]);
    expect(await page.locator(".k2-tcal-area .k2-tcal-entry", { hasText: "Regale" }).count()).toBe(0);
    await page.keyboard.press("Enter");
    // Someone who changed their mind sees no message.
    await page.evaluate(() => window.calendarPage.changes[1]!.answer(false));
    await nextFrames(page);
    expect([await typed(page), await page.locator(".k2-tcal-window [role='alert']").count()]).toEqual(["Regale", 0]);
    await page.keyboard.press("Enter");
    await page.evaluate(() => window.calendarPage.changes[2]!.answer());
    await nextFrames(page);
    expect([await newWindow(page), await leftovers(page)]).toEqual([undefined, []]);
  });
}, 20_000);

test("an application adds tasks and more details, and its page can open the window", async () => {
  await pages.open(week({ createKinds: ["event", "task"], more: true }), WIDE, async (page) => {
    const at = await atTime(page, "2027-03-11", 17.2);
    await page.mouse.dblclick(at.x, at.y);
    await page.keyboard.type("Anrufen");
    await page.getByRole("radio", { name: "Aufgabe" }).click();
    expect((await newWindow(page))?.when).toBe("fällig Do, 11. März, 17:00");
    await page.locator(".k2-tcal-new-title").press("Enter");
    await nextFrames(page);
    expect(await changes(page)).toEqual(["create Anrufen 2027-03-11T16:00 2027-03-11T16:00"]);
    await page.mouse.dblclick(at.x, at.y + 60);
    await page.keyboard.type("Lang");
    await page.getByRole("button", { name: "Mehr Angaben" }).click();
    expect(await page.evaluate(() => window.calendarPage.heard)).toEqual(["more Lang event 2027-03-11T17:00:00.000Z"]);
    expect([await newWindow(page), await leftovers(page)]).toEqual([undefined, []]);
    await page.evaluate(() => window.calendarPage.controller!.create("task"));
    expect(await page.locator(".k2-tcal-new-title").getAttribute("placeholder")).toBe("Neue Aufgabe");
    // the choice is there on a phone as well
    await page.setViewportSize({ width: 390, height: 780 });
    await nextFrames(page);
    expect(await page.locator(".k2-tcal-window").getByRole("radio").allInnerTexts()).toEqual(["Termin", "Aufgabe"]);
    await page.keyboard.press("Escape");
  });
  await pages.open(week({ createKinds: ["event"] }), WIDE, async (page) => {
    // nothing was touched yet: today at the next full hour, or the day itself where there are no hours
    await page.evaluate(() => window.calendarPage.controller!.create());
    expect((await newWindow(page))?.when).toBe("Mi, 10. März, 11:00–12:00");
    const next = await page.evaluate(() => window.calendarPage.controller!.createTimes().start.toISOString());
    expect(next).toBe("2027-03-10T10:00:00.000Z");
  });
}, 30_000);

test("the keyboard creates on the chosen day and hour, and gets the focus back", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    await page.locator('[data-day="2027-03-17"]').focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("n");
    expect(await newWindow(page)).toEqual({ text: "", when: "Do, 18. März", ready: false, typing: true });
    await page.keyboard.press("Escape");
    expect(await focused(page)).toBe("2027-03-18");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Mit Tasten 1h");
    await page.keyboard.press("Enter");
    await nextFrames(page);
    expect(await changes(page)).toEqual(["create Mit Tasten 1h 2027-03-17T23:00 2027-03-18T23:00 all day"]);
    expect(await focused(page)).toBe("2027-03-18");
  });
  await pages.open(week(), WIDE, async (page) => {
    await page.locator("[data-hour]").focus();
    const [day, hour] = (await focused(page)).split(" ");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Früh");
    await page.keyboard.press("Enter");
    await nextFrames(page);
    const start = new Date(`${day}T${String(Number(hour) + 1).padStart(2, "0")}:00+01:00`).toISOString().slice(0, 16);
    expect((await changes(page))[0]).toStartWith(`create Früh ${start}`);
    expect(await focused(page)).toBe(`${day} ${Number(hour) + 1}`);
  });
}, 30_000);

test("pulling on free time does nothing yet, with the mouse", async () => {
  for (const step of ["month", "week"] as const) {
    await pages.open(scene({ step }), WIDE, async (page) => {
      const before = await pageOfPicture(page);
      const [from, near, far] =
        step === "month"
          ? [await inDay(page, "2027-03-17"), await inDay(page, "2027-03-18"), await inDay(page, "2027-03-23")]
          : [await atTime(page, "2027-03-10", 12.1), await atTime(page, "2027-03-10", 14), await atTime(page, "2027-03-13", 17)];
      const edges = [
        { x: 4, y: from.y },
        { x: WIDE.width - 4, y: from.y },
        { x: from.x, y: WIDE.height - 4 },
      ];
      for (const to of [{ x: from.x + 3, y: from.y }, { x: from.x + 14, y: from.y + 3 }, near, far, ...edges]) {
        await pull(page, from, to, 12);
        // long enough for a browser that scrolls towards the pointer by itself
        await page.waitForTimeout(250);
        expect({ step, to, left: await leftovers(page) }).toEqual({ step, to, left: [] });
        await page.mouse.up();
        // longer than two presses that count as a double click
        await page.waitForTimeout(550);
        expect({ step, to, open: await page.locator(".k2-tcal-window").count(), at: await pageOfPicture(page) }).toEqual({
          step,
          to,
          open: 0,
          at: before,
        });
      }
      expect([await changes(page), await leftovers(page), await toast(page).count()]).toEqual([[], [], 0]);
    });
  }
}, 40_000);

test("a finger that holds still marks a day or a time and creates there, and one that moves on creates nothing", async () => {
  for (const step of ["month", "week"] as const) {
    await pages.open(scene({ step }), { ...WIDE, touch: true }, async (page) => {
      const [from, to] =
        step === "month"
          ? [await inDay(page, "2027-03-23"), await inDay(page, "2027-03-24")]
          : [await atTime(page, "2027-03-10", 12.3), await atTime(page, "2027-03-10", 14)];
      const nothing = async (what: string) =>
        expect({ step, what, open: await newWindow(page), left: await leftovers(page), changes: await changes(page) }).toEqual({
          step,
          what,
          open: undefined,
          left: [],
          changes: [],
        });
      await finger(page, "pointerdown", from);
      await finger(page, "pointermove", { x: from.x + 12, y: from.y });
      await page.waitForTimeout(450);
      await finger(page, "pointerup", from);
      await nextFrames(page);
      await nothing("it rolled");
      await finger(page, "pointerdown", from);
      await page.waitForTimeout(450);
      const times = step === "month" ? "2027-03-23" : "12:15–12:30";
      expect([await marked(page), await newWindow(page)]).toEqual([[times], undefined]);
      await finger(page, "pointermove", to);
      await nextFrames(page);
      await nothing("it was pulled away");
      await finger(page, "pointerup", to);
      await nextFrames(page);
      await nothing("it was let go somewhere else");
      await finger(page, "pointerdown", from);
      await page.waitForTimeout(450);
      await finger(page, "pointercancel", from);
      await nextFrames(page);
      await nothing("the browser took it");
      await finger(page, "pointerdown", from);
      await page.waitForTimeout(450);
      await finger(page, "pointermove", { x: from.x + 5, y: from.y + 5 });
      await finger(page, "pointerup", { x: from.x + 5, y: from.y + 5 });
      await page.locator(".k2-tcal-window").waitFor();
      const when = step === "month" ? "Di, 23. März" : "Mi, 10. März, 12:15–12:30";
      expect([await newWindow(page), await marked(page)]).toEqual([{ text: "", when, ready: false, typing: true }, [times]]);
      await page.keyboard.type("Gehalten");
      await page.keyboard.press("Enter");
      await nextFrames(page);
      const saved = step === "month" ? "2027-03-22T23:00 2027-03-23T23:00 all day" : "2027-03-10T11:15 2027-03-10T11:30";
      expect([await changes(page), await leftovers(page)]).toEqual([[`create Gehalten ${saved}`], []]);
    });
  }
}, 40_000);

test.skipIf(browserName === "webkit")(
  "a held finger leaves the focus in the window, also when the browser takes it for a tap",
  async () => {
    await pages.open(scene(), { ...WIDE, touch: true }, async (page) => {
      const { x, y } = await inDay(page, "2027-03-23");
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      await page.locator(".k2-tcal-mark").waitFor();
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.locator(".k2-tcal-window").waitFor();
      await page.waitForTimeout(400);
      expect(await newWindow(page)).toEqual({ text: "", when: "Di, 23. März", ready: false, typing: true });
    });
  },
  20_000,
);

test("the page creates on the day someone tapped, also when no click of the browser follows the tap", async () => {
  await pages.open(scene(), { ...WIDE, touch: true }, async (page) => {
    const at = await inDay(page, "2027-03-23");
    await finger(page, "pointerdown", at);
    await finger(page, "pointerup", at);
    await page.locator('[data-day="2027-03-23"][aria-selected="true"]').waitFor();
    await page.evaluate(() => window.calendarPage.controller!.create());
    expect((await newWindow(page))?.when).toBe("Di, 23. März");
  });
}, 20_000);

test("the window for something new and the menu pass axe, light and dark", async () => {
  await pages.open(week({ createKinds: ["event", "task"] }), WIDE, async (page) => {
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
        // A short event is as low as its time.
        const meant = ".k2-tcal-hours .k2-tcal-entry";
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
      const free = await atTime(page, "2027-03-12", 9);
      await page.mouse.dblclick(free.x, free.y);
      expect(await typed(page)).toBe("");
      await check(`${theme}, window`);
      await page.keyboard.press("Escape");
      await page.mouse.click(free.x, free.y, { button: "right" });
      await page.getByRole("menu").waitFor();
      await check(`${theme}, menu`);
      await page.keyboard.press("Escape");
    }
  });
}, 60_000);
