import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../test/browser";
import { openingEvents } from "../../../test/time-calendar-events";
import {
  type At,
  atRest,
  changes,
  finger,
  inDay,
  leftovers,
  newWindow,
  nextFrames,
  pull,
  soon,
  standing,
} from "../../../test/time-calendar-hand";
import { type CalendarPages, calendarPages } from "../../../test/time-calendar-page";
import type { CalendarScene } from "../../../test/v2-time-calendar.fixture";

/** What ends the small windows and the menu of the calendar, what does not, and what happens to a press and to a typed text. */

let pages: CalendarPages;
beforeAll(async () => {
  pages = await calendarPages();
}, launchHookMs);
afterAll(() => pages?.close());

const WIDE = { width: 1126, height: 820 };
const TASK = { id: "todo", title: "Rechnung prüfen", start: "2027-03-16", kind: "task" as const };
const scene = (rest: CalendarScene = {}): CalendarScene => ({
  views: "real",
  step: "month",
  date: "2027-03-10",
  events: [...openingEvents(), TASK],
  edits: "wait",
  opens: true,
  checks: true,
  ...rest,
});
const LINK = ".k2-tcal-area [data-entry='link 23']";
const MORE = ".k2-tcal-area [data-more='2027-03-16']";
const onDay = (page: Page) => page.locator('.k2-tcal-week [data-day][tabindex="0"]').focus();

/** Everything small that can be open, how it opens, and what it is called in `shownAbove`. */
const windows: Record<"new" | "card" | "day" | "menu", (page: Page) => Promise<void>> = {
  async new(page) {
    await onDay(page);
    await page.keyboard.press("n");
    await page.keyboard.type("Regale");
  },
  card: (page) => page.locator(LINK).first().click(),
  day: (page) => page.locator(MORE).click(),
  async menu(page) {
    await onDay(page);
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menu").waitFor();
    await settled(page);
  },
};
const names = Object.keys(windows) as (keyof typeof windows)[];
/** The page asks something, in front of everything else. */
const question = async (page: Page) => {
  await page.evaluate(() => window.calendarPage.ask("v2"));
  await page.getByRole("alertdialog").waitFor();
  await settled(page);
};
/** What is open, and whether someone sees it: whether it lies on top in its own middle. */
const shownAbove = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".k2-tcal-window, [role='menu']")].map((part) => {
      const { left, top, width, height } = part.getBoundingClientRect();
      const seen = part.contains(document.elementFromPoint(left + width / 2, top + height / 2));
      return `${part.dataset.kind ?? "menu"} ${seen ? "in front" : "behind"}`;
    }),
  );

test("while the window of a new event is open, Alt and the arrows move nothing and never reach the browser", async () => {
  /** Notes which keys the browser gets, asked behind everything on the page. */
  const listen = (page: Page) =>
    page.evaluate(() => {
      const left: string[] = [];
      Reflect.set(window, "leftKeys", left);
      window.addEventListener("keydown", (event) => event.altKey && !event.defaultPrevented && left.push(event.key));
    });
  const left = (page: Page) => page.evaluate(() => (Reflect.get(window, "leftKeys") as string[]).splice(0).filter((key) => key !== "Alt"));
  const ARROWS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
  const scenes: Record<string, [CalendarScene, { width: number; height: number }]> = {
    month: [{ step: "month" }, WIDE],
    week: [{ step: "week" }, WIDE],
    day: [{ step: "day" }, WIDE],
    phone: [{ step: "month" }, { width: 390, height: 844 }],
  };
  await Promise.all(
    Object.entries(scenes).map(([name, [rest, size]]) =>
      pages.open(scene({ ...rest, edits: "apply" }), size, async (page) => {
        await listen(page);
        for (const text of ["", "Regale"]) {
          await page.evaluate(() => window.calendarPage.controller!.create());
          await page.keyboard.type(text);
          const before = await page.evaluate(() => window.calendarPage.calendar!.from());
          for (const place of ["title", "event", "page"]) {
            // without scrolling to it, which would move the picture by itself
            if (place === "event")
              await page.evaluate(() => document.querySelector<HTMLElement>(".k2-tcal-area [data-entry]")!.focus({ preventScroll: true }));
            if (place === "page") await page.evaluate(() => (document.activeElement as HTMLElement).blur());
            for (const arrow of ARROWS) await page.keyboard.press(`Alt+${arrow}`);
            // up and down mean nothing to a browser, and what the page does with them is its own
            const mayPass = place === "page" ? ["ArrowUp", "ArrowDown"] : [];
            expect([name, text, place, await left(page)]).toEqual([name, text, place, mayPass]);
          }
          expect([name, await changes(page), (await newWindow(page))?.text]).toEqual([name, [], text]);
          expect(await page.evaluate(() => window.calendarPage.calendar!.from())).toBe(before);
          await page.locator(".k2-tcal-new-title").focus();
          await page.keyboard.press("Escape");
          expect(await newWindow(page)).toBeUndefined();
        }
        // and without that window the keys are the browser's again
        await page.keyboard.press("Alt+ArrowLeft");
        expect([name, await left(page)]).toEqual([name, ["ArrowLeft"]]);
      }),
    ),
  );
}, 30_000);

test("on a Mac Alt and an arrow go on moving through the words of the title", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    await page.evaluate(() => Object.defineProperty(navigator, "platform", { value: "MacIntel" }));
    await windows.new(page);
    const isHeld = (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((element) => {
          const event = new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true, cancelable: true });
          element.dispatchEvent(event);
          return event.defaultPrevented;
        });
    expect([await isHeld(".k2-tcal-new-title"), await isHeld(LINK)]).toEqual([false, true]);
  });
}, 20_000);

test("a reload asks before it takes a typed text away, and only then", async () => {
  /** What a reload asks: the browser sends this event for every way that loads another page. */
  const asks = (page: Page) => page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  await pages.open(scene(), WIDE, async (page) => {
    expect(await asks(page)).toBe(false);
    await onDay(page);
    await page.keyboard.press("n");
    expect(await asks(page)).toBe(false);
    await page.keyboard.type("Regale");
    expect(await asks(page)).toBe(true);
    await page.keyboard.press("Escape");
    expect(await asks(page)).toBe(false);
  });
}, 20_000);

test("what stood in a dialog stands in front again when the dialog opens again, and only the menu closes", async () => {
  const reopen = (page: Page, pause: number) =>
    page.evaluate(async (pause) => {
      const dialog = document.querySelector("dialog")!;
      dialog.close();
      if (pause) await new Promise((done) => setTimeout(done, pause));
      dialog.showModal();
    }, pause);
  await Promise.all(
    names.map(async (name) => {
      for (const pause of [0, 200]) {
        await pages.open(scene({ inside: "native" }), WIDE, async (page) => {
          await atRest(page);
          await windows[name](page);
          await nextFrames(page);
          await reopen(page, pause);
          await nextFrames(page);
          await nextFrames(page);
          // a page that was hidden for a while closes everything but a text
          const stays = name === "new" || (name !== "menu" && !pause);
          expect([name, pause, await soon(() => shownAbove(page), stays ? [`${name} in front`] : [])]).toEqual([
            name,
            pause,
            stays ? [`${name} in front`] : [],
          ]);
          if (name !== "new") return;
          await page.keyboard.type(" kaufen");
          expect((await newWindow(page))?.text).toBe("Regale kaufen");
          // the card in front of the window keeps its place there
          await page.locator(LINK).first().focus();
          await page.keyboard.press("Enter");
          await reopen(page, 0);
          await nextFrames(page);
          // settled: the window shows, and only what lies in front counts
          expect((await shownAbove(page)).includes("card in front")).toBe(true);
          await page.keyboard.press("Escape");
          await page.keyboard.type("!");
          // settled: the window shows, and only what lies in front counts
          expect([await shownAbove(page), (await newWindow(page))?.text]).toEqual([["new in front"], "Regale kaufen!"]);
        });
      }
    }),
  );
}, 60_000);

test("what comes to the front around the calendar, a popover or a full screen, leaves the window with a text in front", async () => {
  const ways: Record<string, (root: HTMLElement) => void | Promise<void>> = {
    popover(root) {
      root.hidePopover();
      root.showPopover();
    },
    "full screen": (root) => root.requestFullscreen(),
  };
  for (const [name, comes] of Object.entries(ways)) {
    await pages.open(scene(), WIDE, async (page) => {
      await page.evaluate((isPopover) => {
        const root = document.getElementById("root")!;
        root.style.cssText = "inset: 0; margin: 0; padding: 0; border: 0; width: 1100px; height: 800px";
        if (!isPopover) return;
        root.popover = "manual";
        root.showPopover();
      }, name === "popover");
      await atRest(page);
      await windows.new(page);
      await page.locator("#root").evaluate(comes);
      expect([name, await soon(() => shownAbove(page), ["new in front"])]).toEqual([name, ["new in front"]]);
      await page.keyboard.type("!");
      expect([name, (await newWindow(page))?.text]).toEqual([name, "Regale!"]);
    });
  }
}, 60_000);

test("the menu, the card and the list of a day close however the page hides the calendar, and a typed text stays", async () => {
  /** The calendar itself, what stands right around it, and the whole page. */
  const parts = { calendar: ".k2-tcal", "its parent": "#root", "the page": "body" };
  const ways = [
    ["visibility", "hidden"],
    ["display", "none"],
    ["content-visibility", "hidden"],
  ] as const;
  await Promise.all(
    names.map((name) =>
      pages.open(scene(), WIDE, async (page) => {
        for (const [part, selector] of Object.entries(parts)) {
          for (const [property, value] of ways) {
            // the calendar itself has a style of its own for being shown
            if (part === "calendar" && property !== "visibility") continue;
            await windows[name](page);
            await nextFrames(page);
            expect([name, part, property, await shownAbove(page)]).toEqual([name, part, property, [`${name} in front`]]);
            await page
              .locator(selector)
              .evaluate((element: HTMLElement, [property, value]) => element.style.setProperty(property!, value!), [property, value]);
            const open = () => page.locator(".k2-tcal-window, [role='menu']").count();
            const stays = name === "new" ? 1 : 0;
            expect([name, part, property, await soon(open, stays)]).toEqual([name, part, property, stays]);
            await page.locator(selector).evaluate((element: HTMLElement, property) => element.style.removeProperty(property), property);
            await atRest(page);
            expect([name, part, property, await open(), (await newWindow(page))?.text]).toEqual([
              name,
              part,
              property,
              stays,
              stays ? "Regale" : undefined,
            ]);
            if (stays) await page.keyboard.press("Escape");
          }
        }
        // one that nobody has typed into is worth nothing
        if (name !== "new") return;
        await onDay(page);
        await page.keyboard.press("n");
        await page.evaluate(() => document.body.style.setProperty("visibility", "hidden"));
        expect(await soon(() => page.locator(".k2-tcal-window").count(), 0)).toBe(0);
      }),
    ),
  );
}, 60_000);

test("a style sheet that hides the calendar closes the menu as well, and a question of the page closes nothing", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    await windows.menu(page);
    await page.addStyleTag({ content: "@media (min-width: 1000px) { body.away #root { visibility: hidden } }" });
    await page.evaluate(() => document.body.classList.add("away"));
    await page.getByRole("menu").waitFor({ state: "detached" });
    await page.evaluate(() => document.body.classList.remove("away"));
    await windows.card(page);
    await page.evaluate(() => window.calendarPage.ask("v2"));
    await page.getByRole("alertdialog").waitFor();
    await settled(page);
    expect((await standing(page)).shown).toEqual(["card", "question"]);
  });
}, 20_000);

test("Escape takes back a press on everything in a small window, and letting go does nothing", async () => {
  type Thing = { name: string; open: (page: Page) => Promise<void>; target: string };
  const things: Thing[] = [
    { name: "Open", open: windows.card, target: "[data-opens] :is(a, button)" },
    { name: "an event of the list", open: windows.day, target: ".k2-tcal-window [data-entry='full 1']" },
    { name: "the ring of a task", open: windows.day, target: ".k2-tcal-window [data-check='todo']" },
    { name: "Create", open: windows.new, target: ".k2-tcal-window button[type='submit']" },
    { name: "More details", open: windows.new, target: ".k2-tcal-window-foot button:not([type='submit'])" },
  ];
  const done = (page: Page) =>
    page.evaluate(() => {
      const { opened, checks, changes, heard, calendar } = window.calendarPage;
      return [opened.length, checks.length, changes.length, heard.length, calendar!.day(), calendar!.step()];
    });
  for (const touch of [false, true]) {
    await Promise.all(
      things.map(({ name, open, target }) =>
        pages.open(scene({ more: true }), { ...WIDE, touch }, async (page) => {
          await open(page);
          await atRest(page);
          const box = (await page.locator(target).first().boundingBox())!;
          const at: At = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
          const before = await done(page);
          if (touch) await finger(page, "pointerdown", at);
          else {
            await page.mouse.move(at.x, at.y);
            await page.mouse.down();
          }
          await page.keyboard.press("Escape");
          await nextFrames(page);
          expect([name, touch, (await standing(page)).shown]).toEqual([name, touch, []]);
          if (touch) await finger(page, "pointerup", at);
          else await page.mouse.up();
          await nextFrames(page);
          await nextFrames(page);
          expect([name, touch, await done(page), (await standing(page)).shown]).toEqual([name, touch, before, []]);
          // the next press counts again
          await open(page);
          await atRest(page);
          if (name === "Open") {
            await page.locator(target).first().click();
            expect(await page.evaluate(() => window.calendarPage.opened)).toEqual(["link 23"]);
          }
        }),
      ),
    );
  }
}, 60_000);

test("Escape for something in front of the card leaves a press on Open alone", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    await windows.card(page);
    await atRest(page);
    const box = (await page.locator("[data-opens] :is(a, button)").boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    // an input method takes the key for itself
    await page.evaluate(() =>
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true })),
    );
    await page.mouse.up();
    expect(await soon(() => page.evaluate(() => window.calendarPage.opened), ["link 23"])).toEqual(["link 23"]);
    // free places are still free
    await page.mouse.click(...(Object.values(await inDay(page, "2027-03-23")) as [number, number]));
    expect((await standing(page)).shown).toEqual([]);
  });
}, 20_000);

test("Escape for a question of the page leaves alone what was dragged out of the list of a day, and any other puts it back", async () => {
  for (const asks of [true, false]) {
    await pages.open(scene(), WIDE, async (page) => {
      await windows.day(page);
      await atRest(page);
      const box = (await page.locator(".k2-tcal-window [data-entry='full 2']").boundingBox())!;
      await pull(page, { x: box.x + 40, y: box.y + box.height / 2 }, await inDay(page, "2027-03-19", 0.5));
      expect([asks, (await standing(page)).shown]).toEqual([asks, []]);
      if (asks) await question(page);
      await page.keyboard.press("Escape");
      await page.getByRole("alertdialog").waitFor({ state: "detached" });
      await nextFrames(page);
      expect([asks, (await leftovers(page)).includes("carrying move")]).toEqual([asks, asks]);
      await page.mouse.up();
      await nextFrames(page);
      // midnight of 19 March in Berlin, as the page hears of it
      const moved = [expect.stringContaining("move full 2 2027-03-18T23:00")];
      // what is put back still glides to its old place
      expect([asks, await soon(() => leftovers(page), []), await changes(page)]).toEqual([asks, [], asks ? moved : []]);
    });
  }
}, 30_000);

test("Escape for a question of the page leaves a press on Open alone when the card had closed before", async () => {
  await pages.open(scene(), WIDE, async (page) => {
    await windows.card(page);
    await atRest(page);
    const box = (await page.locator("[data-opens] :is(a, button)").boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    // another program comes to the front for a moment
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    expect(await soon(async () => (await standing(page)).shown, [])).toEqual([]);
    await question(page);
    await page.keyboard.press("Escape");
    await page.getByRole("alertdialog").waitFor({ state: "detached" });
    await page.mouse.up();
    expect(await soon(() => page.evaluate(() => window.calendarPage.opened), ["link 23"])).toEqual(["link 23"]);
  });
}, 20_000);
