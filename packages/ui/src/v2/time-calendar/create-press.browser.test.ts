import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs } from "../../../test/browser";
import { openingEvents, shopEvents } from "../../../test/time-calendar-events";
import {
  type At,
  atRest,
  atTime,
  boxes,
  finger,
  inDay,
  leftovers,
  marked,
  newWindow,
  nextFrames,
  runClock,
  soon,
  standing,
} from "../../../test/time-calendar-hand";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";

/** What a press, a click and a key mean: the day below the pointer, the window in front, and nothing after they ended. */

declare global {
  interface Window {
    pressedDay?: string;
  }
}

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
const freePlace = (page: Page, step: "month" | "week") => (step === "month" ? inDay(page, "2027-03-23") : atTime(page, "2027-03-10", 12.2));

/** Notes with every press which day lies below it, as the document has it at that moment. */
const notePresses = (page: Page) =>
  page.evaluate(() => {
    const cells = ".k2-tcal-hour-day, .k2-tcal-whole-day, .k2-tcal-week [data-day]";
    const dayAt = (x: number, y: number) => {
      const below = document.elementsFromPoint(x, y);
      const cell = below.map((element) => element.closest<HTMLElement>(cells)).find((cell) => cell);
      if (cell) return cell.dataset.day;
      // the line between two weeks is the upper edge of the one below it, and lies above the cells of its days
      const days = below.find((element) => element.matches(".k2-tcal-week"))?.querySelectorAll<HTMLElement>("[data-day]") ?? [];
      return [...days].find((day) => x >= day.getBoundingClientRect().left && x < day.getBoundingClientRect().right)?.dataset.day;
    };
    for (const type of ["mousedown", "contextmenu", "pointerdown"] as const)
      window.addEventListener(type, ({ clientX, clientY }) => (window.pressedDay = dayAt(clientX, clientY)), true);
    const plusClicked = ({ target }: MouseEvent) => {
      if (!(target instanceof Element) || !target.matches(".k2-tcal-plus")) return;
      // the test clicks it wherever it stands, also where its day has rolled out up to it; in the heads it stands above the days
      const { left, top } = target.getBoundingClientRect();
      const head = target.closest(".k2-tcal-heads");
      const own = [...(head ?? document).querySelectorAll<HTMLElement>(cells)].find((cell) => {
        const box = cell.getBoundingClientRect();
        return left + 11 > box.left && left + 11 < box.right && (head || (top + 11 > box.top && top + 11 < box.bottom));
      });
      window.pressedDay = own?.dataset.day;
    };
    window.addEventListener("click", plusClicked, true);
  });
/** How the window begins to name a day. */
const named = (key: string | undefined) => {
  if (!key) return "no day";
  const day = new Date(`${key}T12:00Z`);
  return `${new Intl.DateTimeFormat("de", { weekday: "short", timeZone: "UTC" }).format(day)}, ${day.getUTCDate()}.`;
};

/** Lets time run: at once where the test holds the clock, and else as long as it takes. */
const pass = (page: Page, ms: number) =>
  page.evaluate((ms) => {
    const { clock } = window.calendarPage;
    return clock ? clock.run(ms) : new Promise<void>((done) => setTimeout(done, ms));
  }, ms);
const touch = (page: Page, type: "touchstart" | "touchend", at: At) =>
  page.evaluate(
    ({ type, at }) => {
      const target = document.elementFromPoint(at.x, at.y)!;
      const touches = type === "touchstart" ? [{ target, clientX: at.x, clientY: at.y }] : [];
      target.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches }));
    },
    { type, at },
  );
/** The ways to create at a point. */
const ways: Record<string, (page: Page, at: At) => Promise<void>> = {
  "double click": (page, { x, y }) => page.mouse.dblclick(x, y),
  async menu(page, { x, y }) {
    await page.mouse.click(x, y, { button: "right" });
    await page.getByRole("menuitem", { name: "Neuer Termin" }).evaluate((entry: HTMLElement) => entry.click());
  },
  async "+"(page, { x, y }) {
    await page.mouse.move(x, y);
    await pass(page, 17);
    await page.locator(".k2-tcal-plus").evaluate((plus: HTMLElement) => plus.click());
  },
  async "held finger"(page, at) {
    await finger(page, "pointerdown", at);
    // the browser says so as well, and then the glide stops
    await touch(page, "touchstart", at);
    await pass(page, 450);
    await finger(page, "pointerup", at);
    await touch(page, "touchend", at);
    await pass(page, 20);
  },
};

/** The picture on its way to other days: from where, and which button of the head. */
const moves = [
  { name: "today, near", start: { day: "2027-03-11", week: "2027-03-24", month: "2027-04-14" }, button: ".k2-tcal-today" },
  { name: "today, far", start: { day: "2027-03-31", week: "2027-04-21", month: "2027-07-14" }, button: ".k2-tcal-today" },
  { name: "back", start: { day: "2027-03-17", week: "2027-03-17", month: "2027-05-12" }, button: ".k2-tcal-arrow >> nth=0" },
  { name: "on", start: { day: "2027-03-17", week: "2027-03-17", month: "2027-05-12" }, button: ".k2-tcal-arrow >> nth=1" },
];
for (const step of ["day", "week", "month"] as const) {
  test(`a new event goes to the day below the pointer, also while the ${step} glides to other days`, async () => {
    // the browser itself rolls the month, so its time cannot be held
    const manual = step !== "month";
    let left = 0;
    const glides = async (page: Page, { name, start, button }: (typeof moves)[number]) => {
      await notePresses(page);
      const area = (await boxes(page, ".k2-tcal-area"))[0]!;
      const x = area.left + area.width * 0.6;
      const places = { inside: { x, y: area.top + area.height * 0.6 }, ...(manual && { head: { x, y: area.top + 50 } }) };
      for (const ms of [0, 30, 60, 90, 120]) {
        for (const [place, at] of Object.entries(places)) {
          for (const [way, creates] of Object.entries(ways)) {
            // the pointer waits elsewhere, and the calendar rests at the start
            await page.mouse.move(2, 2);
            await page.evaluate((date) => window.calendarPage.calendar!.goTo(Date.parse(date) / 86_400_000), start[step]);
            await pass(page, manual ? 2000 : 60);
            await page.locator(button).evaluate((element: HTMLElement) => element.click());
            await pass(page, ms);
            await creates(page, at);
            const when = (await newWindow(page))?.when ?? "no window";
            const { day, shown } = await page.evaluate(() => {
              const { from, to } = window.calendarPage.calendar!.visible();
              const at = Date.parse(window.pressedDay ?? "") / 86_400_000;
              return { day: window.pressedDay, shown: at >= from && at < to };
            });
            const what = [step, name, `${ms} ms`, place, way].join(", ");
            expect(`${what}: ${when}`).toStartWith(`${what}: ${named(day)}`);
            if (!shown) left++;
            await page.keyboard.press("Escape");
            if (manual) await pass(page, 2000);
            expect([what, await newWindow(page), await leftovers(page)]).toEqual([what, undefined, []]);
          }
        }
      }
    };
    await Promise.all(moves.map((move) => pages.open(scene({ step, events: [], manual }), WIDE, (page) => glides(page, move))));
    // some of them meant a day that was on its way out; how many in the month depends on the machine
    if (manual) expect(left).toBeGreaterThan(5);
  }, 60_000);
}

test("a double click in the very moment in which the month begins to roll means the day that still lies there", async () => {
  await Promise.all(
    moves
      .filter(({ name }) => name !== "today, far")
      .map(({ name, start, button }) =>
        pages.open(scene({ date: start.month, events: [] }), WIDE, async (page) => {
          await notePresses(page);
          const area = (await boxes(page, ".k2-tcal-area"))[0]!;
          const at = { x: area.left + area.width * 0.6, y: area.top + area.height * 0.6 };
          const shown = await page.locator(button).evaluate((element: HTMLElement, { x, y }) => {
            const target = document.elementFromPoint(x, y)!;
            element.click();
            for (const [type, detail] of [
              ["mousedown", 1],
              ["mousedown", 2],
              ["dblclick", 2],
            ] as const)
              target.dispatchEvent(new MouseEvent(type, { detail, clientX: x, clientY: y, bubbles: true, cancelable: true }));
            const { from, to } = window.calendarPage.calendar!.visible();
            const day = Date.parse(window.pressedDay!) / 86_400_000;
            return day >= from && day < to;
          }, at);
          const day = await page.evaluate(() => window.pressedDay);
          expect([name, shown, (await newWindow(page))?.when]).toEqual([name, false, expect.stringContaining(named(day))]);
        }),
      ),
  );
}, 20_000);

test("the + means the day that it stands in, also when the month has rolled on since the browser told of it", async () => {
  await pages.open(scene({ events: [], manual: true }), WIDE, async (page) => {
    await notePresses(page);
    await runClock(page, 1000);
    const area = (await boxes(page, ".k2-tcal-area"))[0]!;
    await page.mouse.move(area.left + area.width * 0.6, area.top + area.height * 0.6);
    await runClock(page, 20);
    await page.locator(".k2-tcal-plus").waitFor();
    // Chromium moves a glide on between the event and the picture of one frame. Here it is a whole week.
    await page.evaluate(async () => {
      const band = document.querySelector<HTMLElement>(".k2-tcal-band")!;
      const week = Number.parseFloat(band.style.gridAutoRows);
      const told = new Promise((done) => band.addEventListener("scroll", done, { once: true }));
      band.scrollTop += week;
      await told;
      band.scrollTop += week;
      window.calendarPage.clock!.run(17);
      document.querySelector<HTMLElement>(".k2-tcal-plus")!.click();
    });
    const day = await page.evaluate(() => window.pressedDay);
    expect(day).toBe("2027-04-09");
    expect((await newWindow(page))?.when).toStartWith(named(day));
  });
}, 20_000);

test("the line between two weeks belongs to the week below it, in every way to create", async () => {
  await pages.open(scene({ events: [] }), WIDE, async (page) => {
    await notePresses(page);
    const [cell] = await boxes(page, '.k2-tcal-week [data-day="2027-03-17"]');
    const [week] = await boxes(page, '.k2-tcal-week[data-week="2027-03-15"]');
    expect(cell!.top - week!.top).toBe(1);
    for (const [way, creates] of Object.entries(ways)) {
      for (const [y, day] of [
        [week!.top - 1, "2027-03-10"],
        [week!.top, "2027-03-17"],
        [week!.top + 1, "2027-03-17"],
      ] as const) {
        await page.mouse.move(2, 2);
        await creates(page, { x: cell!.left + 40, y });
        const pressed = await page.evaluate(() => window.pressedDay);
        expect([way, y, pressed, (await newWindow(page))?.when]).toEqual([way, y, day, expect.stringContaining(named(day))]);
        await page.keyboard.press("Escape");
      }
    }
  });
}, 20_000);

test("the window for a day of the page that glides away stands beside its mark, and both go with it", async () => {
  await pages.open(scene({ step: "week", date: "2027-03-17", events: [], manual: true }), WIDE, async (page) => {
    await notePresses(page);
    await runClock(page, 1000);
    await page.locator(".k2-tcal-arrow").nth(1).click();
    await runClock(page, 48);
    const { x, y } = await atTime(page, "2027-03-24", 12.2).then(({ y }) => ({ x: 400, y }));
    await page.mouse.dblclick(x, y);
    expect((await page.evaluate(() => window.pressedDay))! < "2027-03-22").toBe(true);
    // settled: the time of the calendar only runs when the test says so
    const [mark] = await boxes(page, "[data-drawn]");
    // settled: as above
    const [own] = await boxes(page, ".k2-tcal-window");
    expect(mark!.left).toBeLessThanOrEqual(x);
    expect(mark!.right).toBeGreaterThanOrEqual(x);
    expect(Math.min(Math.abs(own!.left - mark!.right), Math.abs(mark!.left - own!.right), Math.abs(own!.left - mark!.left))).toBeLessThan(
      20,
    );
    await page.keyboard.type("Regale");
    await runClock(page, 1000);
    expect([await page.locator("[data-drawn]").count(), (await newWindow(page))?.text]).toEqual([0, "Regale"]);
    // back at its page the mark is there again
    await page.evaluate(() => window.calendarPage.calendar!.turn(-1));
    await runClock(page, 1000);
    expect((await boxes(page, "[data-drawn]")).length).toBe(1);
  });
}, 20_000);

test("a double click on the + or on the entry of the menu opens the window and leaves it open", async () => {
  for (const step of ["month", "week"] as const) {
    await pages.open(scene({ step }), WIDE, async (page) => {
      const free = await freePlace(page, step);
      const twice = async ({ x, y }: At, ms: number) => {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.up();
        await page.waitForTimeout(ms);
        await page.mouse.down({ clickCount: 2 });
        await page.mouse.up({ clickCount: 2 });
        await nextFrames(page);
      };
      const when = step === "month" ? "Di, 23. März" : "Mi, 10. März, 12:00–13:00";
      for (const ms of [0, 60, 150]) {
        await page.mouse.move(free.x, free.y);
        await page.locator(".k2-tcal-plus").waitFor();
        const [plus] = await boxes(page, ".k2-tcal-plus");
        await twice({ x: plus!.left + 11, y: plus!.top + 11 }, ms);
        expect([step, ms, "+", await newWindow(page)]).toEqual([step, ms, "+", { text: "", when, ready: false, typing: true }]);
        await page.keyboard.press("Escape");
        await page.mouse.click(free.x, free.y, { button: "right" });
        await page.getByRole("menuitem", { name: "Neuer Termin" }).waitFor();
        // a menu takes no press in its first moment
        await page.waitForTimeout(400);
        const [entry] = await boxes(page, "[role='menuitem'] >> nth=0");
        await twice({ x: entry!.left + 12, y: entry!.top + entry!.height / 2 }, ms);
        expect([step, ms, "menu", await newWindow(page)]).toEqual([step, ms, "menu", { text: "", when, ready: false, typing: true }]);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(500);
      }
      // a press of its own at the same place still closes an empty window
      await page.mouse.dblclick(free.x, free.y);
      await page.waitForTimeout(600);
      await page.mouse.click(free.x, free.y);
      expect([step, await newWindow(page)]).toEqual([step, undefined]);
    });
  }
}, 40_000);

test("a click beside the window with a text holds back nothing but itself", async () => {
  for (const step of ["month", "week"] as const) {
    await pages.open(scene({ step }), WIDE, async (page) => {
      await page.evaluate(() => {
        const button = document.createElement("button");
        button.id = "counter";
        button.textContent = "0";
        button.style.cssText = "position: fixed; bottom: 0; left: 0";
        button.onclick = () => {
          button.textContent = String(Number(button.textContent) + 1);
        };
        document.body.append(button);
      });
      const count = () => page.locator("#counter").innerText();
      const { x, y } = await freePlace(page, step);
      const day = () => page.evaluate(() => window.calendarPage.calendar!.day());
      await page.mouse.dblclick(x, y);
      await page.keyboard.type("Regale");
      await page.locator("#counter").press("Enter");
      expect(await count()).toBe("1");
      const before = await day();
      const other = step === "month" ? await inDay(page, "2027-03-02") : await atTime(page, "2027-03-08", 19.2);
      for (const button of ["left", "right"] as const) {
        await page.mouse.click(other.x, other.y, { button });
        expect([step, button, await newWindow(page), await day()]).toEqual([
          step,
          button,
          expect.objectContaining({ text: "Regale", typing: true }),
          before,
        ]);
        expect(await page.getByRole("menu").count()).toBe(0);
        const had = Number(await count());
        await page.locator("#counter").press("Enter");
        await page.locator("#counter").press("Space");
        await page.locator("#counter").evaluate((button: HTMLElement) => button.click());
        await page.locator("#counter").click();
        expect([step, button, await count()]).toEqual([step, button, String(had + 4)]);
      }
      // the calendar's own buttons hear the keyboard as well
      await page.mouse.click(other.x, other.y);
      const from = await page.evaluate(() => window.calendarPage.calendar!.from());
      await page.locator(".k2-tcal-arrow").nth(1).press("Enter");
      await atRest(page);
      const after = await page.evaluate(() => window.calendarPage.calendar!.from());
      expect([step, after > from, (await newWindow(page))?.text]).toEqual([step, step === "week", "Regale"]);
    });
  }
}, 40_000);

test("Escape closes what is in front of a small window, and only the next one closes the window", async () => {
  const fronts: Record<string, { open: (page: Page) => Promise<unknown>; shown: string }> = {
    "native dialog": {
      open: (page) =>
        page.evaluate(() => {
          const dialog = document.createElement("dialog");
          dialog.innerHTML = "<button>Ja</button>";
          document.body.append(dialog);
          dialog.showModal();
        }),
      shown: "dialog[open]",
    },
    "question of v1": { open: (page) => page.evaluate(() => window.calendarPage.ask("v1")), shown: "dialog[open]" },
    "question of v2": { open: (page) => page.evaluate(() => window.calendarPage.ask("v2")), shown: "[role='alertdialog']" },
    menu: {
      open: (page) => page.getByRole("button", { name: "Menü der Seite" }).evaluate((button: HTMLElement) => button.click()),
      shown: "[role='menu']",
    },
    select: { open: (page) => page.getByRole("combobox", { name: "Raum" }).press("Enter"), shown: "[role='listbox']" },
  };
  const windows: Record<string, (page: Page) => Promise<void>> = {
    async "new event"(page) {
      const { x, y } = await inDay(page, "2027-03-23");
      await page.mouse.dblclick(x, y);
      await page.keyboard.type("Regale");
    },
    // as in an application that asks before it creates
    async "event on its way"(page) {
      await windows["new event"]!(page);
      await page.keyboard.press("Enter");
    },
    card: (page) => page.locator(".k2-tcal-area [data-entry='tour']").first().click(),
    list: (page) => page.locator(".k2-tcal-area [data-more]").first().click(),
  };
  const events = [
    ...shopEvents(),
    ...Array.from({ length: 9 }, (_, nr) => ({ id: `full ${nr}`, title: `Voll ${nr}`, start: "2027-03-16" })),
  ];
  for (const [name, open] of Object.entries(windows)) {
    await pages.open(scene({ around: true, events }), WIDE, async (page) => {
      for (const [front, { open: ask, shown }] of Object.entries(fronts)) {
        await open(page);
        await page.locator(".k2-tcal-window").waitFor();
        await ask(page);
        const visible = () => page.locator(shown).filter({ visible: true }).count();
        await page.locator(shown).filter({ visible: true }).first().waitFor();
        await page.waitForTimeout(100);
        await page.keyboard.press("Escape");
        await page.locator(shown).filter({ visible: true }).first().waitFor({ state: "detached" });
        const stands = await page.locator(".k2-tcal-window").count();
        const text = name === "card" || name === "list" ? undefined : (await newWindow(page))?.text;
        expect([name, front, await visible(), stands, text]).toEqual([name, front, 0, 1, text === undefined ? undefined : "Regale"]);
        await page.keyboard.press("Escape");
        await page.locator(".k2-tcal-window").waitFor({ state: "detached" });
      }
    });
  }
  // the same while a finger holds
  await pages.open(scene(), { ...WIDE, touch: true }, async (page) => {
    const at = await inDay(page, "2027-03-23");
    await finger(page, "pointerdown", at);
    await page.waitForTimeout(450);
    await page.evaluate(() => window.calendarPage.ask("v1"));
    await page.locator("dialog[open]").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("dialog[open]").waitFor({ state: "detached" });
    expect(await marked(page)).toEqual(["2027-03-23"]);
    await page.keyboard.press("Escape");
    expect(await marked(page)).toEqual([]);
  });
}, 60_000);

const layered = (rest: CalendarScene = {}) => scene({ opens: true, events: openingEvents(), ...rest });
const MORE = ".k2-tcal-area [data-more='2027-03-16']";

/** Playwright has only a mouse. The browser sends the click of a pen or a finger later, when the page has drawn again. */
const other = (page: Page, pointerType: string, { x, y }: At, down: boolean) =>
  page.evaluate(
    async ({ pointerType, x, y, down }) => {
      const init = { clientX: x, clientY: y, bubbles: true, cancelable: true, button: 0 };
      const target = document.elementFromPoint(x, y)!;
      const pointer = { ...init, pointerType, pointerId: 7, isPrimary: true, buttons: down ? 1 : 0 };
      target.dispatchEvent(new PointerEvent(down ? "pointerdown" : "pointerup", pointer));
      if (down) return;
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      for (const type of ["mousedown", "mouseup", "click"]) target.dispatchEvent(new MouseEvent(type, { ...init, detail: 1 }));
    },
    { pointerType, ...{ x, y }, down },
  );
const press = async (page: Page, pointer: string, at: At, meanwhile: () => Promise<unknown>, clickCount = 1) => {
  if (pointer !== "mouse") {
    await other(page, pointer, at, true);
    await meanwhile();
    return other(page, pointer, at, false);
  }
  await page.mouse.move(at.x, at.y);
  await page.mouse.down({ clickCount });
  await meanwhile();
  await page.mouse.up({ clickCount });
};

test("a press that another way to create has overtaken does nothing when it lets go, and the window keeps its day and its text", async () => {
  type Hold = { pointers: ("mouse" | "pen" | "touch")[]; at: (page: Page) => Promise<At>; twice?: boolean };
  const middle = (selector: string) => async (page: Page) => {
    // settled: nothing of the calendar moves meanwhile
    const box = (await page.locator(selector).first().boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + Math.min(box.height / 2, 8) };
  };
  const plusOf = (at: (page: Page) => Promise<At>) => async (page: Page) => {
    const { x, y } = await at(page);
    await page.mouse.move(x, y);
    await page.locator(".k2-tcal-plus").waitFor();
    return middle(".k2-tcal-plus")(page);
  };
  const free = { month: (page: Page) => inDay(page, "2027-03-03"), week: (page: Page) => atTime(page, "2027-03-09", 19.2) };
  const holds: Record<"month" | "week", Record<string, Hold>> = {
    month: {
      "a held finger": { pointers: ["touch"], at: free.month },
      "a day": { pointers: ["mouse", "pen"], at: free.month },
      "the second press of a double click": { pointers: ["mouse"], at: free.month, twice: true },
      "the +": { pointers: ["mouse", "pen"], at: plusOf(free.month) },
      "an event": { pointers: ["mouse", "pen", "touch"], at: middle(".k2-tcal-area [data-entry='link 15']") },
      "+n more": { pointers: ["mouse", "pen", "touch"], at: middle(MORE) },
    },
    week: {
      "a held finger": { pointers: ["touch"], at: free.week },
      "the second press of a double click": { pointers: ["mouse"], at: free.week, twice: true },
      "the +": { pointers: ["mouse"], at: plusOf(free.week) },
      "an event": { pointers: ["mouse", "touch"], at: middle(".k2-tcal-area [data-front] [data-entry='link 12']") },
    },
  };
  const opens: Record<string, (page: Page) => Promise<unknown>> = {
    async n(page) {
      // another day or hour than the one that is pressed
      await page.locator('.k2-tcal-week [data-day="2027-03-25"], .k2-tcal-area [data-hour]').first().focus();
      await page.keyboard.press("n");
    },
    "a button of the page": (page) => page.evaluate(() => window.calendarPage.controller!.create()),
  };
  await Promise.all(
    (["month", "week"] as const).map((step) =>
      pages.open(layered({ step }), WIDE, async (page) => {
        for (const [name, { pointers, at: placeOf, twice }] of Object.entries(holds[step])) {
          for (const pointer of pointers) {
            for (const [way, open] of Object.entries(opens)) {
              // As long as a finger holds free time or an event, no key opens anything.
              if (pointer === "touch" && name !== "+n more" && way === "n") continue;
              const what = [step, name, pointer, way].join(", ");
              const at = await placeOf(page);
              if (twice) await page.mouse.click(at.x, at.y);
              let when: string | null | undefined;
              // settled: as above
              await press(
                page,
                pointer,
                at,
                async () => {
                  // as long as a finger has to hold
                  if (pointer === "touch") await page.waitForTimeout(450);
                  await open(page);
                  await page.keyboard.type("Text");
                  when = (await newWindow(page))?.when;
                },
                twice ? 2 : 1,
              );
              await nextFrames(page);
              await page.keyboard.type("yz");
              expect([what, (await standing(page)).shown, await newWindow(page)]).toEqual([
                what,
                ["new"],
                { text: "Textyz", when: when!, ready: true, typing: true },
              ]);
              await page.keyboard.press("Escape");
              // An event that the finger held glides back to its place.
              expect([what, (await standing(page)).shown, await soon(() => leftovers(page), [])]).toEqual([what, [], []]);
              // the next press is none of its second ones
              await page.mouse.move(2, 2);
              await page.waitForTimeout(500);
            }
          }
        }
      }),
    ),
  );
  // a question of the page is in front as well
  await pages.open(layered(), { ...WIDE, touch: true }, async (page) => {
    const at = await inDay(page, "2027-03-03");
    await finger(page, "pointerdown", at);
    await page.waitForTimeout(450);
    await page.evaluate(() => window.calendarPage.ask("v2"));
    expect(await soon(async () => (await standing(page)).shown, ["question"])).toEqual(["question"]);
    // The calendar has caught the pointer, so it hears of this and not the question.
    await page.evaluate(({ x, y }) => {
      const init = { pointerId: 7, pointerType: "touch", isPrimary: true, clientX: x, clientY: y, bubbles: true };
      document.querySelector(".k2-tcal")!.dispatchEvent(new PointerEvent("pointerup", init));
    }, at);
    await nextFrames(page);
    expect([(await standing(page)).shown, await leftovers(page)]).toEqual([["question"], []]);
  });
}, 60_000);

test("a press beside the window with a text is held back until its button lets go, whatever key comes meanwhile", async () => {
  const targets: Record<"month" | "week", Record<string, string | ((page: Page) => Promise<At>)>> = {
    month: {
      event: ".k2-tcal-area [data-entry='link 15']",
      more: MORE,
      "free day": (page) => inDay(page, "2027-03-02"),
      arrow: ".k2-tcal-arrow >> nth=1",
      outside: "#counter",
    },
    week: {
      event: ".k2-tcal-area [data-front] [data-entry='start-5']",
      "free hour": (page) => atTime(page, "2027-03-08", 19.2),
      arrow: ".k2-tcal-arrow >> nth=1",
      outside: "#counter",
    },
  };
  /** The key while the button is down, and what the title is once two more letters are typed. */
  const keys = { none: "Textyz", x: "Textxyz", Shift: "Textyz", Tab: "Textyz", Escape: undefined };
  const place = (page: Page) =>
    page.evaluate(() => {
      const { calendar, opened } = window.calendarPage;
      return {
        day: calendar!.day(),
        from: calendar!.from(),
        opened: opened.length,
        menus: document.querySelectorAll("[role='menu']").length,
      };
    });
  await Promise.all(
    (["month", "week"] as const).flatMap((step) =>
      ["mouse", "pen", "touch"].map((pointer) =>
        pages.open(layered({ step }), WIDE, async (page) => {
          await page.evaluate(() => {
            const button = document.createElement("button");
            button.id = "counter";
            button.textContent = "0";
            button.style.cssText = "position: fixed; bottom: 0; left: 0";
            button.onclick = () => {
              button.textContent = String(Number(button.textContent) + 1);
            };
            document.body.append(button);
          });
          const free = await freePlace(page, step);
          for (const [name, target] of Object.entries(targets[step])) {
            for (const [key, expected] of Object.entries(keys)) {
              const what = [step, pointer, name, key].join(", ");
              await page.mouse.dblclick(free.x, free.y);
              await page.keyboard.type("Text");
              // settled: nothing of the calendar moves when a window opens
              const box = typeof target === "string" ? await page.locator(target).first().boundingBox() : undefined;
              const at = box
                ? { x: box.x + box.width / 2, y: box.y + Math.min(box.height / 2, 8) }
                : await (target as (page: Page) => Promise<At>)(page);
              const before = await place(page);
              const count = Number(await page.locator("#counter").innerText());
              // settled: as above
              await press(page, pointer, at, async () => key !== "none" && (await page.keyboard.press(key)));
              await nextFrames(page);
              await page.keyboard.type("yz");
              const { shown, text } = await standing(page);
              expect([what, shown, await place(page)]).toEqual([what, expected === undefined ? [] : ["new"], before]);
              // a button of the page takes its click, and the focus with it
              if (name === "outside") expect([what, text?.slice(0, 4)]).toEqual([what, expected?.slice(0, 4)]);
              else expect([what, text]).toEqual([what, expected]);
              expect([what, Number(await page.locator("#counter").innerText())]).toEqual([what, count + (name === "outside" ? 1 : 0)]);
              // once it is over, a click means what it says again
              if (name === "more") {
                await page.locator(MORE).dispatchEvent("click", { detail: 1 });
                expect([what, (await standing(page)).shown]).toEqual([what, expected === undefined ? ["day"] : ["day", "new"]]);
                await page.keyboard.press("Escape");
              }
              if (expected !== undefined) await page.keyboard.press("Escape");
              expect([what, (await standing(page)).shown]).toEqual([what, []]);
            }
          }
        }),
      ),
    ),
  );
  // it ends with its click, and where that never comes, with the next key
  await pages.open(layered({ menus: true }), WIDE, async (page) => {
    const free = await freePlace(page, "month");
    const day = await inDay(page, "2027-03-02");
    await page.mouse.dblclick(free.x, free.y);
    await page.keyboard.type("Text");
    // settled: nothing of the calendar moves
    await press(page, "pen", day, async () => {});
    await nextFrames(page);
    await page.locator(MORE).dispatchEvent("click", { detail: 1 });
    expect((await standing(page)).shown).toEqual(["day", "new"]);
    await page.keyboard.press("Escape");
    await finger(page, "pointerdown", day);
    await finger(page, "pointerup", day);
    await page.keyboard.press("Escape");
    expect((await standing(page)).shown).toEqual([]);
    await page.locator(".k2-tcal-area [data-entry='link 15']").first().focus();
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menu").waitFor();
  });
  // a button that was let go outside of the browser, where nobody told the page
  await pages.open(layered(), WIDE, async (page) => {
    const free = await freePlace(page, "month");
    await page.mouse.dblclick(free.x, free.y);
    await page.keyboard.type("Text");
    await page.evaluate(() => {
      const init = { pointerId: 7, pointerType: "mouse", isPrimary: true, bubbles: true, cancelable: true };
      const day = document.querySelector('.k2-tcal-week [data-day="2027-03-02"]')!;
      day.dispatchEvent(new PointerEvent("pointerdown", { ...init, buttons: 1 }));
      day.dispatchEvent(new PointerEvent("pointermove", { ...init, buttons: 0 }));
    });
    await nextFrames(page);
    await page.locator(MORE).dispatchEvent("click", { detail: 1 });
    expect((await standing(page)).shown).toEqual(["day", "new"]);
  });
}, 60_000);

test("a new event lasts one real hour also in the nights in which the clock changes, and the window names the times that it gets", async () => {
  const nights = [
    { timeZone: "Europe/Berlin", spring: "2027-03-28", autumn: "2027-10-31" },
    { timeZone: "America/New_York", spring: "2027-03-14", autumn: "2027-11-07" },
    { timeZone: "Pacific/Auckland", spring: "2027-09-26", autumn: "2027-04-04" },
  ];
  await Promise.all(
    nights.map(async ({ timeZone, spring, autumn }) => {
      const clock = new Intl.DateTimeFormat("de", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
      for (const night of [spring, autumn]) {
        await pages.open(scene({ step: "week", date: night, timeZone, events: [], manual: true }), WIDE, async (page) => {
          await page.evaluate((date) => {
            const { calendar, clock } = window.calendarPage;
            calendar!.goTo(Date.parse(date) / 86_400_000, { minute: 0 });
            clock!.run(2000);
          }, night);
          await nextFrames(page);
          for (const [way, creates] of Object.entries(ways)) {
            // a finger marks the quarter of an hour below it, the others an hour
            const [minutes, hours] = way === "held finger" ? [15, [1.8, 2.8]] : [60, [0.6, 1.6, 2.6, 3.1]];
            for (const [at, hour] of hours.entries()) {
              // the "+" stands at no time that the clock leaves out
              if (way === "+" && night === spring && hour === 2.6) continue;
              const point = await atTime(page, night, hour, 20);
              await creates(page, point);
              await page.keyboard.type("Nacht");
              const when = (await newWindow(page))?.when;
              await page.keyboard.press("Enter");
              const { start, end } = await page.evaluate(() => {
                const { start, end, answer } = window.calendarPage.changes.pop()!;
                answer(false);
                return { start, end };
              });
              const long = (Date.parse(end) - Date.parse(start)) / 60_000;
              const said = `${clock.format(new Date(start))}–${clock.format(new Date(end))}`;
              expect([timeZone, night, way, hour, long, when]).toEqual([
                timeZone,
                night,
                way,
                hour,
                minutes,
                expect.stringContaining(said),
              ]);
              if (night === spring && way !== "held finger" && at === 1) expect(said).toBe("01:30–03:30");
              await runClock(page, 100);
              await nextFrames(page);
              await page.keyboard.press("Escape");
              await runClock(page, 2000);
            }
          }
        });
      }
    }),
  );
}, 60_000);
