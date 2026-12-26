import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../test/browser";
import { shopEvents } from "../../../test/time-calendar-events";
import {
  type At,
  atRest,
  atTime,
  boxes,
  changes,
  finger,
  inDay,
  inside,
  leftovers,
  marked,
  newWindow,
  nextFrames,
  pieces,
  toast,
} from "../../../test/time-calendar-hand";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";

/** Creating, at the moments in which something else happens as well: new data, an answer, another view, no calendar. */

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
  edits: "wait",
  ...rest,
});
type Step = "month" | "week";
const DAY = { month: "2027-03-23", week: "2027-03-10" } as const;
const WHEN = { month: "Di, 23. März", week: "Mi, 10. März, 12:00–13:00" } as const;
const freePlace = (page: Page, step: Step) => (step === "month" ? inDay(page, DAY.month) : atTime(page, DAY.week, 12.2));
const answer = (page: Page, at: number, value?: boolean) =>
  page.evaluate(({ at, value }) => window.calendarPage.changes[at]!.answer(value), { at, value });
const refuse = (page: Page, at: number, reason: string) =>
  page.evaluate(({ at, reason }) => window.calendarPage.changes[at]!.refuse(reason), { at, reason });
const creates = (page: Page, allowed: boolean) => page.evaluate((allowed) => window.calendarPage.setCreates(allowed), allowed);
const pageCreates = (page: Page) => page.evaluate(() => window.calendarPage.controller!.create());
const count = (page: Page, title: string) => page.locator(".k2-tcal-area .k2-tcal-entry:not([data-drawn])", { hasText: title }).count();
/** The middle of the "+" once it stands at the free place. */
const plusAt = async (page: Page, at: At): Promise<At> => {
  await page.mouse.move(at.x, at.y);
  await page.locator(".k2-tcal-plus").waitFor();
  const [box] = await boxes(page, ".k2-tcal-plus");
  return { x: box!.left + box!.width / 2, y: box!.top + box!.height / 2 };
};
const open = async (page: Page, step: Step, title: string) => {
  const { x, y } = await freePlace(page, step);
  await page.mouse.dblclick(x, y);
  await page.keyboard.type(title);
};

/**
 * Everything the page can send while a button is held down: entries that come to lie below the pointer, whole days that
 * make the heads of the week higher, and all others again as new objects.
 */
const newEvents = (page: Page, day: string) =>
  page.evaluate((day) => {
    const { calendar, setEvents } = window.calendarPage;
    const fresh = Array.from({ length: 9 }, (_, nr) => ({
      id: `fresh ${nr}`,
      title: `Frisch ${nr}`,
      ...(nr % 3 ? { start: day } : { start: `${day}T11:00`, end: `${day}T14:00` }),
    }));
    setEvents([...fresh, ...calendar!.props.events.map((event) => ({ ...event }))]);
  }, day);
/** The picture goes on to the next weeks or the next week. */
const nextPage = (page: Page) => page.evaluate(() => window.calendarPage.calendar!.turn(1));

test("every way to create counts for what lay there when it was pressed, also when new events or another week come before letting go", async () => {
  for (const step of ["month", "week"] as const) {
    for (const [what, happens] of [
      ["new events", (page: Page) => newEvents(page, DAY[step])],
      ["the next page", nextPage],
    ] as const) {
      const opens = async (page: Page, way: string) => {
        await nextFrames(page);
        await page.locator(".k2-tcal-window[data-kind='new']").waitFor();
        expect({ step, what, way, when: (await newWindow(page))?.when }).toEqual({ step, what, way, when: WHEN[step] });
      };
      await pages.open(scene({ step }), WIDE, async (page) => {
        const { x, y } = await freePlace(page, step);
        await page.mouse.click(x, y);
        await page.mouse.down({ clickCount: 2 });
        await happens(page);
        await nextFrames(page);
        await nextFrames(page);
        await page.mouse.up({ clickCount: 2 });
        await opens(page, "double click");
      });
      await pages.open(scene({ step }), WIDE, async (page) => {
        const { x, y } = await plusAt(page, await freePlace(page, step));
        await page.mouse.move(x, y);
        await page.mouse.down();
        await happens(page);
        await nextFrames(page);
        await nextFrames(page);
        await page.mouse.up();
        await opens(page, "+");
      });
      await pages.open(scene({ step }), { ...WIDE, touch: true }, async (page) => {
        const at = await freePlace(page, step);
        await finger(page, "pointerdown", at);
        await page.waitForTimeout(450);
        await happens(page);
        await nextFrames(page);
        await finger(page, "pointerup", at);
        await nextFrames(page);
        // a finger marks the quarter of an hour that it holds
        const when = step === "week" ? "Mi, 10. März, 12:00–12:15" : WHEN.month;
        expect({ step, what, when: (await newWindow(page))?.when }).toEqual({ step, what, when });
      });
    }
    await pages.open(scene({ step }), WIDE, async (page) => {
      const { x, y } = await freePlace(page, step);
      await page.mouse.click(x, y, { button: "right" });
      await page.getByRole("menuitem").first().waitFor();
      await settled(page);
      const box = (await page.getByRole("menuitem").first().boundingBox())!;
      await page.mouse.move(box.x + 20, box.y + box.height / 2);
      // a menu takes no press in its first moment, so that the click that opened it chooses nothing
      await page.waitForTimeout(400);
      await page.mouse.down();
      await newEvents(page, DAY[step]);
      await nextFrames(page);
      await page.mouse.up();
      await page.locator(".k2-tcal-window").waitFor();
      expect({ step, when: (await newWindow(page))?.when }).toEqual({ step, when: WHEN[step] });
    });
  }
}, 90_000);

test("a double press whose first one meant an event creates nothing, and one that pulls draws instead", async () => {
  await pages.open(scene({ step: "week" }), WIDE, async (page) => {
    const { x, y } = await inside(page, "tour");
    await page.mouse.click(x, y);
    await page.evaluate(() => window.calendarPage.setEvents([]));
    await nextFrames(page);
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await page.waitForTimeout(100);
    expect(await newWindow(page)).toBeUndefined();
    await page.waitForTimeout(600);
    const free = await atTime(page, DAY.week, 12.2);
    await page.mouse.click(free.x, free.y);
    await page.mouse.down({ clickCount: 2 });
    const later = await atTime(page, DAY.week, 13.5);
    await page.mouse.move(later.x, later.y, { steps: 4 });
    await page.mouse.up({ clickCount: 2 });
    await page.waitForTimeout(100);
    expect((await newWindow(page))?.when).toBe("Mi, 10. März, 12:00–13:30");
    await page.keyboard.press("Escape");
    // back where it was pressed it still means what is marked, and after Escape nothing
    for (const when of ["Mi, 10. März, 12:00–12:15", undefined]) {
      await page.waitForTimeout(600);
      await page.mouse.click(free.x, free.y);
      await page.mouse.down({ clickCount: 2 });
      await page.mouse.move(later.x, later.y, { steps: 4 });
      if (!when) await page.keyboard.press("Escape");
      await page.mouse.move(free.x, free.y, { steps: 4 });
      await page.mouse.up({ clickCount: 2 });
      await page.waitForTimeout(100);
      expect((await newWindow(page))?.when).toBe(when);
      await page.keyboard.press("Escape");
    }
    expect(await leftovers(page)).toEqual([]);
  });
}, 20_000);

test("while a new event is being saved nothing makes it a second time, and what the page asks for meanwhile comes after it", async () => {
  await pages.open(scene({ createKinds: ["event", "task"], more: true }), WIDE, async (page) => {
    await open(page, "month", "Regale");
    await page.keyboard.press("Enter");
    const locked = await page
      .locator(".k2-tcal-window :is(button:not([role='radio']), input)")
      .evaluateAll((all) =>
        all.map((one) => (one as HTMLButtonElement).disabled || (one as HTMLInputElement).readOnly || one.ariaBusy === "true"),
      );
    expect(locked).not.toContain(false);
    await page.getByRole("radio", { name: "Aufgabe" }).click({ force: true });
    expect(await page.getByRole("radio", { name: "Termin" }).getAttribute("aria-checked")).toBe("true");
    await pageCreates(page);
    await nextFrames(page);
    // refused: the text comes first, and the page can ask again
    expect((await newWindow(page))?.text).toBe("Regale");
    await refuse(page, 0, "Der Tag ist gesperrt.");
    await nextFrames(page);
    expect([(await newWindow(page))?.text, await page.locator(".k2-tcal-window [role='alert']").innerText()]).toEqual([
      "Regale",
      "Der Tag ist gesperrt.",
    ]);
    await page.locator(".k2-tcal-new-title").press("Enter");
    await pageCreates(page);
    await answer(page, 1);
    await nextFrames(page);
    expect(await newWindow(page)).toMatchObject({ text: "", ready: false, typing: true });
    await page.keyboard.type("Leitern");
    await page.keyboard.press("Enter");
    await answer(page, 2);
    await nextFrames(page);
    expect([await newWindow(page), await leftovers(page), await count(page, "Regale"), await count(page, "Leitern")]).toEqual([
      undefined,
      [],
      1,
      1,
    ]);
    expect([(await changes(page)).length, await page.evaluate(() => window.calendarPage.heard)]).toEqual([3, []]);
  });
}, 30_000);

test("a second event while the first one is still being saved: both stand once, and a refusal names the one it means", async () => {
  await pages.open(scene({ step: "week" }), WIDE, async (page) => {
    for (const [title, hour] of [
      ["Erster", 12.2],
      ["Zweiter", 17.2],
      ["Dritter", 19.2],
    ] as const) {
      const { x, y } = await atTime(page, DAY.week, hour);
      await page.mouse.dblclick(x, y);
      await page.keyboard.type(title);
      await page.keyboard.press("Enter");
      // the window goes, and the event is still on its way
      await page.keyboard.press("Escape");
    }
    const counts = async () => [await count(page, "Erster"), await count(page, "Zweiter"), await count(page, "Dritter")];
    expect([await counts(), await newWindow(page)]).toEqual([[1, 1, 1], undefined]);
    await answer(page, 2);
    await nextFrames(page);
    expect(await counts()).toEqual([1, 1, 1]);
    // someone writes the next one meanwhile
    const free = await atTime(page, "2027-03-12", 19.2);
    await page.mouse.dblclick(free.x, free.y);
    await page.keyboard.type("Halb");
    await refuse(page, 1, "Der Raum ist belegt.");
    await answer(page, 0);
    await nextFrames(page);
    expect([await counts(), (await newWindow(page))?.text]).toEqual([[1, 0, 1], "Halb"]);
    expect(await toast(page).innerText()).toContain("„Zweiter“ wurde nicht angelegt: Der Raum ist belegt.");
  });
}, 30_000);

test("an answer after the picture went on changes neither the picture nor the focus", async () => {
  await pages.open(scene({ step: "week" }), WIDE, async (page) => {
    await open(page, "week", "Inventur");
    await page.keyboard.press("Enter");
    await page.evaluate(() => {
      const field = document.createElement("input");
      field.id = "elsewhere";
      document.body.prepend(field);
      window.calendarPage.setPlace({ step: "month", date: "2027-06-16" });
      field.focus();
    });
    await atRest(page);
    const stand = () =>
      page.evaluate(() => {
        const { calendar } = window.calendarPage;
        return [calendar!.step(), calendar!.from(), calendar!.day(), document.activeElement!.id];
      });
    const before = await stand();
    await answer(page, 0);
    await nextFrames(page);
    expect([await stand(), await newWindow(page), await leftovers(page)]).toEqual([before, undefined, []]);
    await page.evaluate(() => window.calendarPage.setPlace({ step: "month", date: "2027-03-10" }));
    await atRest(page);
    expect(await count(page, "Inventur")).toBe(1);
  });
}, 30_000);

test("while the page hides the calendar nothing typed gets lost, and an answer that comes then counts", async () => {
  await pages.open(scene({ step: "week" }), WIDE, async (page) => {
    const show = (display: string) =>
      page.evaluate((display) => {
        document.getElementById("root")!.style.display = display;
      }, display);
    await open(page, "week", "Umbau");
    await atRest(page);
    const [before] = await boxes(page, ".k2-tcal-window");
    await show("none");
    await nextFrames(page);
    // it means what shows instead
    await page.keyboard.press("Escape");
    await show("");
    await atRest(page);
    expect([(await newWindow(page))?.text, (await newWindow(page))?.when]).toEqual(["Umbau", WHEN.week]);
    expect((await boxes(page, ".k2-tcal-window"))[0]).toEqual(before!);
    await page.locator(".k2-tcal-new-title").press("Enter");
    await show("none");
    await nextFrames(page);
    await answer(page, 0);
    await nextFrames(page);
    await show("");
    await atRest(page);
    expect([await newWindow(page), await count(page, "Umbau"), await leftovers(page)]).toEqual([undefined, 1, []]);
    expect(await page.locator('.k2-tcal-area [data-entry="added 1"]').count()).toBe(1);
  });
}, 30_000);

test("a finger that holds while the page hides the calendar creates nothing, whoever hears that it let go", async () => {
  for (const heard of ["the calendar", "nobody"] as const) {
    await pages.open(scene(), { ...WIDE, touch: true }, async (page) => {
      const at = await freePlace(page, "month");
      await finger(page, "pointerdown", at);
      await page.waitForTimeout(450);
      expect(await marked(page)).toEqual([DAY.month]);
      const show = (display: string) =>
        page.evaluate((display) => {
          document.getElementById("root")!.style.display = display;
        }, display);
      await show("none");
      await nextFrames(page);
      if (heard === "the calendar") {
        await page.locator(`.k2-tcal-area [data-day="${DAY.month}"]`).evaluate((cell, { x, y }) => {
          const init = { pointerId: 7, pointerType: "touch", isPrimary: true, clientX: x, clientY: y, bubbles: true, cancelable: true };
          cell.dispatchEvent(new PointerEvent("pointerup", init));
        }, at);
      }
      await page.waitForTimeout(100);
      await show("");
      await atRest(page);
      expect([heard, await newWindow(page), await leftovers(page)]).toEqual([heard, undefined, []]);
    });
  }
}, 20_000);

test("a calendar that left the page takes its window along, and a refusal that comes later still says so", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    await open(page, "month", "Regale");
    await page.keyboard.press("Enter");
    await page.evaluate(() => window.calendarPage.leave());
    await nextFrames(page);
    expect(await page.locator(".k2-tcal, .k2-tcal-window").count()).toBe(0);
    await refuse(page, 0, "Der Tag ist gesperrt.");
    await toast(page).waitFor();
    expect(await toast(page).innerText()).toContain("„Regale“ wurde nicht angelegt: Der Tag ist gesperrt.");
  });
  await pages.open(scene(), { ...WIDE, touch: true }, async (page) => {
    const at = await freePlace(page, "month");
    await finger(page, "pointerdown", at);
    await page.waitForTimeout(450);
    await page.evaluate(() => window.calendarPage.leave());
    await finger(page, "pointerup", at);
    await page.waitForTimeout(100);
    expect(await page.locator(".k2-tcal-window").count()).toBe(0);
  });
}, 30_000);

test("when the application takes the right to create away, every sign of it goes at once, and typed text stays with the reason", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    const free = await freePlace(page, "month");
    await plusAt(page, free);
    await creates(page, false);
    await nextFrames(page);
    expect(await page.locator(".k2-tcal-plus").count()).toBe(0);
    await page.mouse.dblclick(free.x, free.y);
    await page.locator(`[data-day="${DAY.month}"]`).focus();
    await page.keyboard.press("n");
    await page.keyboard.press("Enter");
    await pageCreates(page);
    await nextFrames(page);
    expect([await newWindow(page), await leftovers(page)]).toEqual([undefined, []]);
    // an empty window and an open menu go, because nothing in them works any more
    await creates(page, true);
    await page.mouse.dblclick(free.x, free.y);
    expect((await newWindow(page))?.when).toBe(WHEN.month);
    await creates(page, false);
    await nextFrames(page);
    expect([await newWindow(page), await leftovers(page)]).toEqual([undefined, []]);
    await creates(page, true);
    await page.mouse.click(free.x, free.y, { button: "right" });
    await page.getByRole("menuitem", { name: "Neuer Termin" }).waitFor();
    await creates(page, false);
    await page.getByRole("menu").waitFor({ state: "detached" });
    // what was typed stays, and it can be sent once the right is back
    await creates(page, true);
    await open(page, "month", "Halb");
    await creates(page, false);
    await nextFrames(page);
    expect(await newWindow(page)).toMatchObject({ text: "Halb", ready: false });
    expect(await page.locator(".k2-tcal-window [role='alert']").innerText()).toBe("Hier kann nichts mehr angelegt werden.");
    await page.keyboard.press("Enter");
    expect(await changes(page)).toEqual([]);
    await creates(page, true);
    await nextFrames(page);
    expect([await newWindow(page), await page.locator(".k2-tcal-window [role='alert']").count()]).toEqual([
      { text: "Halb", when: WHEN.month, ready: true, typing: true },
      0,
    ]);
    // one that is on its way already is the application's to answer
    await page.keyboard.press("Enter");
    await creates(page, false);
    await answer(page, 0);
    await nextFrames(page);
    expect([await newWindow(page), await count(page, "Halb")]).toEqual([undefined, 1]);
  });
  // the page's own form creates too, so the way to it closes with the right
  await pages.open(scene({ more: true }), WIDE, async (page) => {
    await open(page, "month", "Halb");
    const more = page.getByRole("button", { name: "Mehr Angaben" });
    expect(await more.isEnabled()).toBe(true);
    await creates(page, false);
    await nextFrames(page);
    expect(await more.isEnabled()).toBe(false);
  });
  await pages.open(scene(), { ...WIDE, touch: true }, async (page) => {
    const at = await freePlace(page, "month");
    await finger(page, "pointerdown", at);
    await page.waitForTimeout(450);
    expect(await marked(page)).toEqual([DAY.month]);
    await creates(page, false);
    await finger(page, "pointerup", at);
    await page.waitForTimeout(100);
    expect([await newWindow(page), await leftovers(page)]).toEqual([undefined, []]);
  });
}, 40_000);

test("the application's own event goes on with the press, the card and the focus of the one it takes the place of", async () => {
  for (const step of ["month", "week"] as const) {
    await pages.open(scene({ step, opens: true }), WIDE, async (page) => {
      const made = async (title: string, nr: number) => {
        await open(page, step, title);
        await page.keyboard.press("Enter");
        await page.keyboard.press("Escape");
        await page.locator(`[data-entry="k2-tcal:new ${nr}"]`).first().waitFor();
        await nextFrames(page);
      };
      const card = () => page.locator(".k2-tcal-window").innerText();
      await made("Gedrückt", 1);
      const at = await inside(page, "k2-tcal:new 1");
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await answer(page, 0);
      await nextFrames(page);
      expect((await pieces(page, "k2-tcal:new 1")).length).toBe(0);
      await page.mouse.up();
      await page.locator(".k2-tcal-window h4").waitFor({ timeout: 2000 });
      expect([step, await card()]).toEqual([step, expect.stringContaining("Gedrückt")]);
      expect(await card()).not.toContain("wird noch gespeichert");
      await page.keyboard.press("Escape");
      expect(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.entry)).toBe("added 1");
      await page.evaluate(() => window.calendarPage.setEvents([]));
      // the card shows that it is being saved, and then that it can be opened
      await made("Geöffnet", 2);
      const second = await inside(page, "k2-tcal:new 2");
      await page.mouse.click(second.x, second.y);
      expect(await card()).toContain("wird noch gespeichert");
      await answer(page, 1);
      await nextFrames(page);
      expect(await card()).not.toContain("wird noch gespeichert");
      await page.locator(".k2-tcal-window").getByText("Öffnen").click();
      expect(await page.evaluate(() => window.calendarPage.opened)).toEqual(["added 2"]);
      await page.evaluate(() => window.calendarPage.setEvents([]));
      await made("Mit Tasten", 3);
      await page.locator('.k2-tcal-area [data-entry="k2-tcal:new 3"]').first().focus();
      await answer(page, 2);
      await nextFrames(page);
      expect(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.entry)).toBe("added 3");
    });
  }
}, 40_000);
