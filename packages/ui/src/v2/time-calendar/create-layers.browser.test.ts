import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs } from "../../../test/browser";
import { openingEvents } from "../../../test/time-calendar-events";
import {
  type At,
  atRest,
  atTime,
  boxes,
  finger,
  inDay,
  leftovers,
  marked,
  nextFrames,
  runClock,
  soon,
  standing,
} from "../../../test/time-calendar-hand";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";

/** What of the calendar stands over each other: who gets Escape, where the focus goes, and what goes along with the picture. */

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const WIDE = { width: 1126, height: 820 };
const layered = (rest: CalendarScene = {}): CalendarScene => ({
  views: "real",
  step: "month",
  date: "2027-03-10",
  events: openingEvents(),
  edits: "wait",
  opens: true,
  ...rest,
});
const LINK = ".k2-tcal-area [data-entry='link 23']";
const MORE = ".k2-tcal-area [data-more='2027-03-16']";
/** A place of a day where nothing lies, also when it is full. */
const freeIn = (page: Page, key: string): Promise<At> =>
  page.locator(`.k2-tcal-week [data-day="${key}"]`).evaluate((cell) => {
    const { left, top, width, height } = cell.getBoundingClientRect();
    const x = left + width / 2;
    for (let y = top + height - 2; y > top; y--) if (!document.elementFromPoint(x, y)?.closest("a, button, [data-entry]")) return { x, y };
    throw new Error("no free place");
  });
/** Goes there with the keyboard alone, which reaches the entries of the chosen day. */
const tabTo = async (page: Page, selector: string) => {
  for (let steps = 0; steps < 150; steps++) {
    if (await page.evaluate((selector) => document.activeElement!.matches(selector), selector)) return;
    await page.keyboard.press("Shift+Tab");
  }
  throw new Error(`no way to ${selector}`);
};
test("of the layers of the calendar that stand over each other, Escape closes the front one alone, and the text stays", async () => {
  const keys = (selector: string) => async (page: Page) => {
    await tabTo(page, selector);
    await page.keyboard.press("Enter");
  };
  const click = (selector: string) => (page: Page) => page.locator(selector).first().click();
  const ask = (page: Page) => page.evaluate(() => window.calendarPage.ask("v2"));
  const inList = ".k2-tcal-window[data-kind='day'] [data-entry]";
  type Front = { name: string; day: string; steps: ((page: Page) => Promise<unknown>)[]; shown: string[][] };
  const fronts: Front[] = [
    { name: "card", day: "2027-03-23", steps: [keys(LINK)], shown: [["card", "new"]] },
    { name: "list", day: "2027-03-16", steps: [keys(MORE)], shown: [["day", "new"]] },
    // An entry without an address is no link, so the calendar has to hear the key.
    { name: "card from the list, keys", day: "2027-03-16", steps: [keys(MORE), keys(inList)], shown: [["card", "new"]] },
    { name: "card from the list, mouse", day: "2027-03-16", steps: [keys(MORE), click(inList)], shown: [["card", "new"]] },
    {
      name: "question over the card",
      day: "2027-03-23",
      steps: [keys(LINK), ask],
      shown: [
        ["card", "new", "question"],
        ["card", "new"],
      ],
    },
  ];
  const opens: Record<string, (page: Page, day: string) => Promise<unknown>> = {
    async mouse(page, day) {
      const { x, y } = await freeIn(page, day);
      await page.mouse.dblclick(x, y);
    },
    async keyboard(page, day) {
      await page.locator('.k2-tcal-week [data-day][tabindex="0"]').focus();
      for (let now = ""; now !== day; ) {
        now = await page.evaluate(() => (document.activeElement as HTMLElement).dataset.day!);
        if (now !== day) await page.keyboard.press(now < day ? "ArrowRight" : "ArrowLeft");
      }
      await page.keyboard.press("n");
    },
  };
  await Promise.all(
    Object.entries(opens).map(([way, open]) =>
      pages.open(layered(), WIDE, async (page) => {
        for (const { name, day, steps, shown } of fronts) {
          await open(page, day);
          await page.keyboard.type("Lange Beschreibung");
          for (const step of steps) {
            await step(page);
            await nextFrames(page);
          }
          for (const now of shown) {
            expect([way, name, await soon(async () => (await standing(page)).shown, now)]).toEqual([way, name, now]);
            // a question takes no key while it still opens
            await page.waitForTimeout(100);
            await page.keyboard.press("Escape");
          }
          const left = { shown: ["new"], text: "Lange Beschreibung", typing: true };
          expect([way, name, await soon(() => standing(page), left)]).toEqual([way, name, left]);
          await page.keyboard.press("Escape");
          expect([way, name, await standing(page), await leftovers(page)]).toEqual([way, name, { shown: [] }, []] as never);
        }
        // what stands in front works with the mouse as well, and a press beside both closes only that
        await open(page, "2027-03-16");
        await page.keyboard.type("Regale");
        await keys(MORE)(page);
        await click(inList)(page);
        await page.locator(".k2-tcal-window[data-kind='card']").getByRole("button").click();
        expect(await page.evaluate(() => window.calendarPage.opened)).toHaveLength(1);
        expect([way, await standing(page)]).toEqual([way, { shown: ["new"], text: "Regale", typing: true }]);
        await keys(MORE)(page);
        const { x, y } = await inDay(page, "2027-03-02");
        await page.mouse.click(x, y);
        expect([way, await standing(page)]).toEqual([way, { shown: ["new"], text: "Regale", typing: true }]);
      }),
    ),
  );
  // A finger that holds is such a layer as well. No key opens anything over it, but the page can still ask something.
  await pages.open(layered(), { ...WIDE, touch: true }, async (page) => {
    for (const [from, key] of [
      [LINK, "Enter"],
      [MORE, "Enter"],
      ['.k2-tcal-week [data-day="2027-03-25"]', "n"],
    ] as const) {
      const at = await inDay(page, "2027-03-03");
      await page.locator(from).first().focus();
      await finger(page, "pointerdown", at);
      await page.waitForTimeout(450);
      await page.keyboard.press(key);
      await nextFrames(page);
      expect([from, (await standing(page)).shown, await marked(page)]).toEqual([from, [], ["2027-03-03"]]);
      await ask(page);
      expect([from, await soon(async () => (await standing(page)).shown, ["question"])]).toEqual([from, ["question"]]);
      // as above
      await page.waitForTimeout(100);
      await page.keyboard.press("Escape");
      expect([from, await soon(async () => (await standing(page)).shown, []), await marked(page)]).toEqual([from, [], ["2027-03-03"]]);
      await page.keyboard.press("Escape");
      expect([from, await marked(page)]).toEqual([from, []]);
      await finger(page, "pointerup", at);
    }
  });
}, 60_000);

test("the window with a text goes on with its times after a card in front of it has closed", async () => {
  const lefts: number[][] = [];
  for (const card of [false, true]) {
    await pages.open(layered({ step: "week", manual: true }), WIDE, async (page) => {
      const { x, y } = await atTime(page, "2027-03-10", 12.2);
      await page.mouse.dblclick(x, y);
      await page.keyboard.type("Regale");
      if (card) {
        await page.locator(".k2-tcal-area [data-front] [data-entry='link 12']").first().focus();
        await page.keyboard.press("Enter");
        expect((await standing(page)).shown).toEqual(["card", "new"]);
        await page.keyboard.press("Escape");
        expect((await standing(page)).shown).toEqual(["new"]);
      }
      // settled: the time of the calendar only runs when the test says so
      const places = [(await boxes(page, ".k2-tcal-window"))[0]!.left];
      await page.evaluate(() => window.calendarPage.calendar!.turn(1));
      for (let frame = 0; frame < 4; frame++) {
        await runClock(page, 16);
        // settled: as above
        places.push((await boxes(page, ".k2-tcal-window"))[0]!.left);
      }
      lefts.push(places);
    });
  }
  expect(new Set(lefts[0]).size).toBeGreaterThan(2);
  expect(lefts[1]).toEqual(lefts[0]!);
}, 20_000);

/** Opens a small window from the keyboard, in the calendar inside of `within`. */
const openers: Record<"new" | "card" | "day", (page: Page, within?: string) => Promise<void>> = {
  async new(page, within = "") {
    await page.locator(`${within} .k2-tcal-week [data-day][tabindex="0"]`).focus();
    await page.keyboard.press("n");
    await page.keyboard.type("Text");
  },
  async card(page, within = "") {
    await page.locator(`${within} ${LINK}`).first().focus();
    await page.keyboard.press("Enter");
  },
  async day(page, within = "") {
    await page.locator(`${within} ${MORE}`).first().focus();
    await page.keyboard.press("Enter");
  },
};

type Step = "month" | "week";
type Close = (page: Page) => Promise<unknown>;
const place =
  (step: Step, date: string): Close =>
  (page) =>
    page.evaluate((next) => window.calendarPage.setPlace(next), { step, date });
const wheel =
  (x: number, y: number): Close =>
  async (page) => {
    await page.mouse.move(800, 740);
    await page.mouse.wheel(x, y);
  };
const clickAt =
  (at: (page: Page) => Promise<At>): Close =>
  async (page) => {
    const { x, y } = await at(page);
    await page.mouse.click(x, y);
  };
const press =
  (key: string): Close =>
  (page) =>
    page.keyboard.press(key);
const both = (close: Close) => ({ month: close, week: close });
const FRONTS = { card: ".k2-tcal-area [data-entry='link 15']", list: MORE };
/**
 * What closes a card or a list. `text`: only in front of a window with a text, because a click that means nothing else leaves
 * the focus nowhere, with or without a card.
 */
const closers: Record<string, { close: Partial<Record<Step, Close>>; only?: "card"; text?: true }> = {
  Escape: { close: both(press("Escape")) },
  Open: { close: both(press("Enter")), only: "card" },
  "a click beside it": {
    close: { month: clickAt((page) => inDay(page, "2027-03-02")), week: clickAt((page) => atTime(page, "2027-03-15", 12.2)) },
    text: true,
  },
  "a click on the window behind it": { close: both((page) => page.locator(".k2-tcal-window-foot > span").last().click()), text: true },
  "a click on the page around the calendar": { close: both((page) => page.locator("#ground").click()), text: true },
  rolling: { close: both(wheel(0, 240)) },
  "a swipe": { close: { week: wheel(300, 0) } },
  "the next page": { close: { week: (page) => page.evaluate(() => window.calendarPage.calendar!.turn(1)) } },
  "another place from the page": { close: { month: place("month", "2027-05-12"), week: place("week", "2027-05-12") } },
  "a place far away from the page": { close: { month: place("month", "2029-05-12"), week: place("week", "2029-05-16") } },
  "another step from the page": { close: { month: place("week", "2027-03-17"), week: place("month", "2027-03-17") } },
  "an event that goes away": {
    close: both(async (page) => {
      // the calendar compares with what stood there before, which needs one change
      await page.evaluate((events) => window.calendarPage.setEvents(events), openingEvents());
      await page.evaluate(() => window.calendarPage.setEvents([]));
    }),
    only: "card",
  },
  "another program in front": { close: both((page) => page.evaluate(() => void window.dispatchEvent(new Event("blur")))) },
};
for (const [name, { close: closes, only, text: needsText }] of Object.entries(closers)) {
  test(`${name} closes a card or a list, and the next letters belong to the text behind it, or else the keys still work`, async () => {
    const row = (step: Step, front: keyof typeof FRONTS, close: Close, text: boolean) =>
      pages.open(layered({ step, date: "2027-03-17" }), WIDE, async (page) => {
        const what = [step, front, text ? "in front of a text" : "alone"].join(", ");
        await page.evaluate(() => {
          const ground = document.createElement("p");
          ground.id = "ground";
          ground.textContent = "Seite";
          ground.style.cssText = "position: fixed; bottom: 0; left: 0; margin: 0";
          document.body.append(ground);
        });
        if (text) {
          const { x, y } = step === "month" ? await inDay(page, "2027-03-23") : await atTime(page, "2027-03-17", 12.2);
          await page.mouse.dblclick(x, y);
          await page.keyboard.type("Text");
          // the next letters go to where the caret was
          await page.keyboard.press("ArrowLeft");
          await page.keyboard.press("ArrowLeft");
        }
        await page.locator(FRONTS[front]).first().focus();
        await page.keyboard.press("Enter");
        await nextFrames(page);
        expect([what, (await standing(page)).shown]).toEqual([what, [front === "card" ? "card" : "day", ...(text ? ["new"] : [])]]);
        // a new movement closes it, and not the end of the last one
        await page.waitForTimeout(400);
        await close(page);
        if (text) {
          const left = { shown: ["new"], text: "Text", typing: true };
          expect([what, await soon(() => standing(page), left)]).toEqual([what, left]);
          await page.keyboard.type("yz");
          expect([what, (await standing(page)).text]).toEqual([what, "Teyzxt"]);
          return;
        }
        expect([what, await soon(async () => (await standing(page)).shown, [])]).toEqual([what, []]);
        await atRest(page);
        expect([what, await page.evaluate(() => !!document.activeElement?.closest(".k2-tcal"))]).toEqual([what, true]);
      });
    await Promise.all(
      (["month", "week"] as const).flatMap((step) => {
        const close = closes[step];
        if (!close) return [];
        return (only ? [only] : (["card", "list"] as const)).map(async (front) => {
          await row(step, front, close, true);
          if (!needsText) await row(step, front, close, false);
        });
      }),
    );
  }, 30_000);
}

test("a card that closes takes the focus from nobody who works elsewhere", async () => {
  await pages.open(layered(), WIDE, async (page) => {
    await page.evaluate(() => {
      const field = document.createElement("input");
      field.id = "elsewhere";
      field.style.cssText = "position: fixed; bottom: 0; left: 0";
      document.body.append(field);
    });
    for (const text of [true, false]) {
      if (text) await openers.new(page);
      await openers.card(page);
      await page.locator("#elsewhere").focus();
      await page.waitForTimeout(400);
      // the page itself, because a text holds the month where it is
      await place("month", "2027-05-12")(page);
      await soon(async () => (await standing(page)).shown, text ? ["new"] : []);
      await page.keyboard.type("Notiz");
      expect([text, (await standing(page)).shown, await page.locator("#elsewhere").inputValue()]).toEqual([
        text,
        text ? ["new"] : [],
        "Notiz",
      ]);
      await page.locator("#elsewhere").fill("");
      await place("month", "2027-03-10")(page);
      await atRest(page);
      if (text) await page.keyboard.press("Escape");
    }
  });
}, 20_000);

test("what the page hides takes no Escape from what it shows", async () => {
  const show = (page: Page, which: "one" | "two") =>
    page.evaluate((which) => {
      for (const id of ["one", "two"]) document.getElementById(id)!.style.display = id === which ? "" : "none";
      return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    }, which);
  const windows = (page: Page, which: "one" | "two") =>
    page
      .locator(`#${which} .k2-tcal-window`)
      .evaluateAll((all) => all.map((element) => (element as HTMLElement).dataset.kind))
      .then((kinds) => kinds.sort());
  const kinds = ["new", "card", "day"] as const;
  await Promise.all(
    kinds.map((shown) =>
      pages.open(layered({ twice: true }), WIDE, async (page) => {
        for (const hidden of kinds) {
          await openers[shown](page, "#one");
          await show(page, "two");
          await openers[hidden](page, "#two");
          await show(page, "one");
          // only a typed text waits in a calendar that the page hides
          const [left, waits]: [string[], string[]] = [shown === "new" ? [shown] : [], hidden === "new" ? [hidden] : []];
          expect([shown, hidden, await windows(page, "one"), await windows(page, "two")]).toEqual([shown, hidden, left, waits]);
          if (shown !== "new") await openers[shown](page, "#one");
          await page.keyboard.press("Escape");
          expect([shown, hidden, await windows(page, "one"), await windows(page, "two")]).toEqual([shown, hidden, [], waits]);
          await show(page, "two");
          await page.keyboard.press("Escape");
          expect([shown, hidden, await windows(page, "two")]).toEqual([shown, hidden, []]);
          await show(page, "one");
        }
      }),
    ),
  );
  // the other ways in which a page hides something, and the text is there when it shows again
  const hiding: Record<string, (part: HTMLElement) => void> = {
    "display: none": (part) => part.style.setProperty("display", "none"),
    hidden: (part) => part.toggleAttribute("hidden", true),
    "visibility: hidden": (part) => part.style.setProperty("visibility", "hidden"),
    inert: (part) => part.toggleAttribute("inert", true),
    "closed details": (part) => part.closest("details")!.toggleAttribute("open", false),
  };
  await pages.open(layered({ twice: true }), WIDE, async (page) => {
    await page.evaluate(() => {
      const [details, two] = [document.createElement("details"), document.getElementById("two")!];
      details.open = true;
      two.before(details);
      details.append(document.createElement("summary"), two);
      // the page gives its height to the calendar, and `details` has none of its own
      two.style.height = "760px";
    });
    for (const [name, hide] of Object.entries(hiding)) {
      await openers.new(page, "#one");
      await show(page, "two");
      await openers.new(page, "#two");
      await page.evaluate(`{
        const [one, two] = ["one", "two"].map((id) => document.getElementById(id));
        one.style.display = "";
        (${hide})(two);
      }`);
      await nextFrames(page);
      await page.keyboard.press("Escape");
      expect([name, await windows(page, "one"), await windows(page, "two")]).toEqual([name, [], ["new"]]);
      await page.evaluate(() => {
        const two = document.getElementById("two")!;
        two.closest("details")!.open = true;
        two.style.cssText = "height: 100%";
        two.removeAttribute("hidden");
        two.removeAttribute("inert");
      });
      await nextFrames(page);
      expect([name, (await standing(page)).text]).toEqual([name, "Text"]);
      await page.keyboard.press("Escape");
      expect([name, await windows(page, "two")]).toEqual([name, []]);
      await show(page, "one");
    }
    // the menu stands outside of its calendar and goes with it
    await openers.new(page, "#one");
    await show(page, "two");
    await page.locator('#two .k2-tcal-week [data-day][tabindex="0"]').focus();
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menu").waitFor();
    await show(page, "one");
    await page.getByRole("menu").waitFor({ state: "detached" });
    await page.keyboard.press("Escape");
    expect(await windows(page, "one")).toEqual([]);
  });
  // a finger still holds in the calendar that the page hides
  await pages.open(layered({ twice: true }), { ...WIDE, touch: true }, async (page) => {
    await show(page, "two");
    await openers.new(page, "#two");
    await show(page, "one");
    const box = await page.locator('#one .k2-tcal-week [data-day="2027-03-03"]').boundingBox();
    await finger(page, "pointerdown", { x: box!.x + box!.width / 2, y: box!.y + box!.height * 0.9 });
    await page.waitForTimeout(450);
    expect(await page.locator("#one .k2-tcal-mark").count()).toBe(1);
    await show(page, "two");
    await page.keyboard.press("Escape");
    expect(await windows(page, "two")).toEqual([]);
  });
}, 60_000);

test("in a dialog of the page, Escape closes what stands in the calendar and only then the dialog", async () => {
  const layers: Record<string, { open: (page: Page) => Promise<unknown>; count: number }> = {
    "a finger that holds": {
      async open(page) {
        await finger(page, "pointerdown", await inDay(page, "2027-03-03"));
        await page.waitForTimeout(450);
      },
      count: 1,
    },
    "the window with a text": { open: openers.new, count: 1 },
    card: { open: openers.card, count: 1 },
    list: { open: openers.day, count: 1 },
    "a card over the window": {
      async open(page) {
        await openers.new(page);
        await openers.card(page);
      },
      count: 2,
    },
  };
  /** The dialog is open as long as the calendar in it shows. */
  const isOpen = (page: Page) => page.evaluate(() => (document.querySelector<HTMLElement>(".k2-tcal")?.offsetWidth ?? 0) > 0);
  const count = async (page: Page) => (await standing(page)).shown.length + (await marked(page)).length;
  await Promise.all(
    (["native", "v2"] as const).map(async (inside) => {
      for (const [name, { open, count: layersOpen }] of Object.entries(layers)) {
        await pages.open(layered({ inside }), { ...WIDE, touch: true }, async (page) => {
          expect(await soon(() => isOpen(page), true)).toBe(true);
          await page.waitForTimeout(300);
          await open(page);
          await nextFrames(page);
          // the day of a window is marked as well
          expect([inside, name, (await count(page)) > 0]).toEqual([inside, name, true]);
          for (let left = layersOpen; left > 0; left--) {
            await page.keyboard.press("Escape");
            await nextFrames(page);
            expect([inside, name, left, await isOpen(page), (await count(page)) > 0]).toEqual([inside, name, left, true, left > 1]);
          }
          await page.keyboard.press("Escape");
          expect([inside, name, await soon(() => isOpen(page), false)]).toEqual([inside, name, false]);
        });
      }
      // hidden in the dialog, the calendar leaves the key to the dialog
      for (const kind of ["new", "card", "day"] as const) {
        await pages.open(layered({ inside }), WIDE, async (page) => {
          expect(await soon(() => isOpen(page), true)).toBe(true);
          await page.waitForTimeout(300);
          await openers[kind](page);
          expect([inside, kind, (await standing(page)).shown]).toEqual([inside, kind, [kind]]);
          await page.evaluate(() => {
            const around = document.querySelector<HTMLElement>(".k2-tcal")!.parentElement!;
            const other = document.createElement("button");
            around.before(other);
            other.focus();
            around.style.display = "none";
          });
          await nextFrames(page);
          await page.keyboard.press("Escape");
          const dialogs = () => page.locator("dialog[open], .k2-dialog").filter({ visible: true }).count();
          expect([inside, kind, await soon(dialogs, 0)]).toEqual([inside, kind, 0]);
        });
      }
    }),
  );
}, 60_000);
