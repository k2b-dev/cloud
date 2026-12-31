import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs } from "../../../../../../../../../packages/ui/test/browser";
import { databaseSuite } from "../../../../../../../../../scripts/fixtures/test-infra";
import "../../../../../../../../../scripts/fixtures/authorization-preload";
import { spaceMessages } from "../../messages";
import { changedElsewhere } from "./space-calendar.browser-server";
import {
  answer,
  answered,
  DELETE,
  drop,
  FOLLOWING,
  gate,
  gone,
  grip,
  inPairs,
  MOVE,
  ONE,
  openDetails,
  type Shown,
  saved,
  shows,
  stored,
  thisWeek,
  tryAgain,
} from "./stored-calendar.test-fixture";
import { at, createStoredSpaces, TOAST } from "./stored-space.test-fixture";

// Two people change one series before the real API and its database, and one person changes it twice before an answer. What
// names an event by its time reaches the event the person saw or nothing, and nobody is refused because of their own change.
const suite = databaseSuite();
setDefaultTimeout(120_000);

suite("a series that several changes meet in", () => {
  const spaces = createStoredSpaces();
  beforeAll(spaces.start, launchHookMs);
  afterAll(spaces.stop);
  afterEach(spaces.clear);

  const DAILY = "FREQ=DAILY;COUNT=5";
  const words = (locale: string) => spaceMessages.resolve([locale]).t;
  const standup = (days = [0, 1, 2, 3, 4]): Shown[] => days.map((day) => ({ title: "Standup", day, hour: 9 }));
  const opened = async (locale = "en") => {
    const space = await spaces.createSpace();
    const id = await space.publicId(await space.add("Standup", at(0, 9), 1, DAILY));
    const kim = await space.person();
    const page = await (await space.person()).open(undefined, locale);
    await shows(page.tab, standup());
    const send = async (path: string, method: string, json?: object) => {
      const response = await kim.ask(`/${space.shortId}/items/${id}${path}`, { method, body: json && JSON.stringify(json) });
      expect(response.status).toBe(200);
    };
    return { ...page, space, id, send };
  };
  type Opened = Awaited<ReturnType<typeof opened>>;
  const choose = (locale: string, choice: RegExp) => {
    const { t } = spaceMessages.resolve([locale]);
    return choice === ONE ? new RegExp(t.thisOccurrence) : new RegExp(t.thisAndFuture);
  };
  const askToDelete = async (tab: Page, event: Shown, choice: RegExp, locale = "en") => {
    const { x, y } = await grip(tab, event);
    await tab.mouse.click(x, y, { button: "right" });
    await tab.getByRole("menuitem", { name: words(locale).delete, exact: true }).click();
    await answer(tab, words(locale).deleteRecurringEvent, choose(locale, choice));
  };
  const undoGone = (tab: Page) => tab.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  const moveTo = (choice: RegExp) => async (tab: Page, locale: string) => {
    await drop(tab, standup()[2]!, { day: 2, hour: 13 });
    await answer(tab, words(locale).editRecurringEvent, choose(locale, choice));
  };
  const remove = (choice: RegExp) => async (tab: Page, locale: string) => {
    await askToDelete(tab, standup()[2]!, choice, locale);
    await undoGone(tab);
  };

  const OTHERS: Record<string, ({ send }: Opened) => Promise<void>> = {
    "sets another rule": ({ send }) => send("", "PATCH", { recurrence: { rrule: "FREQ=DAILY;INTERVAL=2;COUNT=5", dtstart: at(0, 9) } }),
    "moves it by a day": ({ send }) => send("", "PATCH", { startsAt: at(1, 9), endsAt: at(1, 10) }),
    "moves it by an hour": ({ send }) => send("", "PATCH", { startsAt: at(0, 10), endsAt: at(0, 11) }),
    "moves it to another weekday": ({ send }) => send("", "PATCH", { startsAt: at(-3, 9), endsAt: at(-3, 10) }),
    "makes it shorter": ({ send }) => send("", "PATCH", { recurrence: { rrule: "FREQ=DAILY;COUNT=4", dtstart: at(0, 9) } }),
    "stops it": ({ send }) => send("", "PATCH", { recurrence: null }),
    "deletes it": ({ send }) => send("", "DELETE"),
  };
  for (const { way, act } of [
    { way: "moves only this one", act: moveTo(ONE) },
    { way: "moves this and the following ones", act: moveTo(FOLLOWING) },
    { way: "deletes only this one", act: remove(ONE) },
    { way: "deletes this and the following ones", act: remove(FOLLOWING) },
  ])
    test(`Robin ${way}, and Kim changes the series while that is on its way: nothing is saved, the event goes back, and the calendar says why`, async () => {
      const others = Object.keys(OTHERS);
      await inPairs(others, async (other) => {
        const locale = others.indexOf(other) % 2 ? "de" : "en";
        const page = await opened(locale);
        const { tab, context, errors, control, space } = page;
        try {
          const way = gate();
          control.hold = way.held;
          await act(tab, locale);
          while (control.writes.length === 0) await Bun.sleep(20); // real clock: the page reads the series before it writes
          await OTHERS[other]!(page);
          const [events, rows] = [await space.events(), await space.rows()];
          control.hold = undefined;
          way.release();
          const t = words(locale);
          await tab
            .locator(TOAST)
            .getByText(other === "deletes it" ? t.entryNotFound : t.repetitionChangedNotMoved, { exact: true })
            .first()
            .waitFor();
          await saved(tab, control);
          expect([other, await space.events(), await space.rows()]).toEqual([other, events, rows]);
          await shows(tab, thisWeek(events));
          expect([other, control.writes.length, control.refused.length]).toEqual([other, 1, 1]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      });
    });

  // The first answer takes 250 ms, so the second change comes before it, or after it at 500 ms.
  const PAIRS: { what: string; act: (tab: Page, wait: () => Promise<void>) => Promise<void>; left: Shown[] }[] = [
    {
      what: "moves only this one twice",
      act: async (tab, wait) => {
        await moveTo(ONE)(tab, "en");
        await wait();
        await drop(tab, { title: "Standup", day: 2, hour: 13 }, { day: 2, hour: 15 });
        await answer(tab, MOVE, ONE);
      },
      left: [...standup([0, 1, 3, 4]), { title: "Standup", day: 2, hour: 15 }],
    },
    {
      what: "moves two of the series, each with the following ones",
      act: async (tab, wait) => {
        await moveTo(FOLLOWING)(tab, "en");
        await wait();
        await drop(tab, standup()[1]!, { day: 1, hour: 11 });
        await answer(tab, MOVE, FOLLOWING);
      },
      left: [...standup([0]), { title: "Standup", day: 1, hour: 11 }, ...[2, 3, 4].map((day) => ({ title: "Standup", day, hour: 13 }))],
    },
    {
      what: "moves this and the following ones and deletes it",
      act: async (tab, wait) => {
        await moveTo(FOLLOWING)(tab, "en");
        await wait();
        await askToDelete(tab, { title: "Standup", day: 2, hour: 13 }, ONE);
        await undoGone(tab);
      },
      left: [...standup([0, 1]), ...[3, 4].map((day) => ({ title: "Standup", day, hour: 13 }))],
    },
    {
      what: "moves only this one and deletes another with the following ones",
      act: async (tab, wait) => {
        await moveTo(ONE)(tab, "en");
        await wait();
        await askToDelete(tab, standup()[3]!, FOLLOWING);
        await undoGone(tab);
      },
      left: [...standup([0, 1]), { title: "Standup", day: 2, hour: 13 }],
    },
    {
      what: "deletes this and the following ones and moves one before them",
      act: async (tab, wait) => {
        await remove(FOLLOWING)(tab, "en");
        await wait();
        await drop(tab, standup()[1]!, { day: 1, hour: 11 });
        await answer(tab, MOVE, FOLLOWING);
      },
      left: [...standup([0]), { title: "Standup", day: 1, hour: 11 }],
    },
    {
      what: "moves this and the following ones, deletes some of them and takes that back",
      act: async (tab, wait) => {
        await moveTo(FOLLOWING)(tab, "en");
        await wait();
        await askToDelete(tab, { title: "Standup", day: 3, hour: 13 }, FOLLOWING);
        await tab.locator(TOAST).getByRole("button", { name: "Undo" }).last().click();
      },
      left: [...standup([0, 1]), ...[2, 3, 4].map((day) => ({ title: "Standup", day, hour: 13 }))],
    },
  ];
  for (const { what, act, left } of PAIRS)
    test(`one person ${what}, at once and before or after the first answer: neither is refused`, async () => {
      await inPairs([0, 50, 500], async (delay) => {
        const { tab, context, errors, control, space } = await opened();
        try {
          control.hold = Bun.sleep(0);
          const slow = setInterval(() => {
            control.hold = Bun.sleep(250); // real clock: an answer that takes its time
          }, 5);
          await act(tab, () => Bun.sleep(delay)); // real clock: how fast the person is
          await answered(tab, control);
          clearInterval(slow);
          await saved(tab, control);
          expect([delay, control.refused, await space.events()]).toEqual([delay, [], stored(left)]);
          await shows(tab, left);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      });
    });

  test("a deletion that empties the series loses its answer: another try says nothing of it", async () => {
    await inPairs([ONE, FOLLOWING], async (choice) => {
      const { tab, context, errors, control, space, send } = await opened();
      try {
        await send("", "PATCH", { recurrence: { rrule: "FREQ=DAILY;COUNT=1", dtstart: at(0, 9) } });
        await changedElsewhere(tab);
        await shows(tab, standup([0]));
        await askToDelete(tab, standup()[0]!, choice);
        control.lost = true;
        await gone(tab, control);
        await tab.locator(TOAST).getByText("The connection was lost").waitFor();
        await tryAgain(tab);
        await gone(tab, control);
        await shows(tab, []);
        expect([control.writes.length, await space.rows()]).toEqual([2, []]);
        expect(await tab.locator(TOAST).getByText(words("en").entryNotFound).count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  });

  /* ---- The details beside the calendar ---- */
  const deleteInDetails = async (tab: Page, choice: RegExp) => {
    await tab.getByRole("button", { name: "More item actions" }).click();
    await tab.getByRole("menuitem", { name: /^Delete item/ }).click();
    await answer(tab, DELETE, choice);
  };
  const openForm = async (tab: Page) => {
    await tab.getByRole("button", { name: words("en").editItem, exact: true }).click();
    await tab.getByRole("menuitem", { name: words("en").onlyThisEvent }).click();
    const form = tab.getByRole("dialog");
    await form.getByLabel(/^Title/).fill("Retro");
    return form;
  };
  const save = (form: ReturnType<Page["getByRole"]>) => form.getByRole("button", { name: /^(Save|Retry)/ }).click();

  test("Kim moves the series by a day before the details delete one of its events or save it in the form: nothing is saved", async () => {
    await inPairs([ONE, FOLLOWING, "form"] as const, async (way) => {
      const page = await opened();
      const { tab, context, errors, control, space } = page;
      try {
        await openDetails(tab, standup()[2]!);
        const held = gate();
        control.hold = held.held;
        const form = way === "form" ? await openForm(tab) : undefined;
        await (form ? save(form) : deleteInDetails(tab, way as RegExp));
        while (control.writes.length === 0) await Bun.sleep(20); // real clock: the page sends it in its own time
        await OTHERS["moves it by a day"]!(page);
        const events = await space.events();
        control.hold = undefined;
        held.release();
        if (form) await form.getByText(words("en").repetitionChanged).waitFor();
        else await tab.locator(TOAST).getByText(words("en").repetitionChangedNotMoved, { exact: true }).waitFor();
        await answered(tab, control);
        expect([String(way), await space.events()]).toEqual([String(way), events]);
        expect(control.refused.map(({ status }) => status)).toEqual([409]);
        // What was typed is still there.
        if (form) expect(await form.getByLabel(/^Title/).inputValue()).toBe("Retro");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  });

  test("the details delete events or save one in the form and the answer is lost: another try is not refused", async () => {
    await inPairs([ONE, FOLLOWING, "form"] as const, async (way) => {
      const { tab, context, errors, control, space } = await opened();
      try {
        await openDetails(tab, standup()[2]!);
        control.lost = true;
        const form = way === "form" ? await openForm(tab) : undefined;
        await (form ? save(form) : deleteInDetails(tab, way as RegExp));
        await (form ?? tab.locator(TOAST)).getByText("The connection was lost").waitFor();
        await (form ? save(form) : tryAgain(tab));
        if (form) await form.waitFor({ state: "hidden" });
        await saved(tab, control);
        const left =
          way === "form" ? [...standup([0, 1, 3, 4]), { ...standup()[2]!, title: "Retro" }] : standup(way === ONE ? [0, 1, 3, 4] : [0, 1]);
        expect([String(way), await space.events(), control.refused]).toEqual([String(way), stored(left), []]);
        await shows(tab, left);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  });

  test("a deletion in the calendar still offers Undo, and the details change the same series: neither is refused", async () => {
    await inPairs([FOLLOWING, "form"] as const, async (way) => {
      const { tab, context, errors, control, space } = await opened();
      try {
        await openDetails(tab, standup()[1]!);
        await askToDelete(tab, standup()[3]!, FOLLOWING);
        if (way === "form") {
          const form = await openForm(tab);
          await save(form);
          await form.waitFor({ state: "hidden" });
        } else await deleteInDetails(tab, way);
        await saved(tab, control);
        await undoGone(tab);
        await saved(tab, control);
        const left = way === "form" ? [...standup([0, 2]), { ...standup()[1]!, title: "Retro" }] : standup([0]);
        expect([String(way), await space.events(), control.refused]).toEqual([String(way), stored(left), []]);
        await shows(tab, left);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  });
});
