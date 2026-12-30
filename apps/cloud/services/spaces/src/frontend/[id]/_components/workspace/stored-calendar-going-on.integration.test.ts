import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../../../../../packages/ui/test/browser";
import { databaseSuite } from "../../../../../../../../../scripts/fixtures/test-infra";
import "../../../../../../../../../scripts/fixtures/authorization-preload";
import { create as createTemplate } from "@/service/item-templates";
import { changedElsewhere } from "./space-calendar.browser-server";
import {
  ALL,
  answer,
  DELETE,
  drop,
  FOLLOWING,
  focusEvent,
  gate,
  gone,
  grip,
  type InSeries,
  keyMenu,
  MOVE,
  movedInSeries,
  newAt,
  ONE,
  openDetails,
  refusal,
  type Shown,
  saved,
  shows,
  stored,
  thisWeek,
  words,
} from "./stored-calendar.test-fixture";
import { at, createStoredSpaces, DAYS, TOAST } from "./stored-space.test-fixture";

// One action of a person is one entry. What they hold, press or read goes on when its series moves, and after every window of
// the page the next key counts for the event where it stands now. All of it before the real API and its database.
const suite = databaseSuite();
setDefaultTimeout(120_000);

suite("what a person is in the middle of, before the real server", () => {
  const spaces = createStoredSpaces();
  beforeAll(spaces.start, launchHookMs);
  afterAll(spaces.stop);
  afterEach(spaces.clear);

  // One action of a person is one entry, however equal two of them are.
  for (const { way, copy, title, place } of [
    {
      way: "dropped with Alt",
      title: "Review",
      place: { day: 3, hour: 14 },
      copy: async (tab: Page, event: Shown) => {
        await tab.keyboard.down("Alt");
        await drop(tab, event, { day: 3, hour: 14 });
        await tab.keyboard.up("Alt");
      },
    },
    {
      way: "made with the menu",
      title: "Review",
      place: { day: 1, hour: 9 },
      copy: async (tab: Page, event: Shown) => {
        await keyMenu(tab, event);
        await tab.getByRole("menuitem", { name: "Duplicate" }).click();
      },
    },
    {
      way: "made in the details",
      title: "Review (Copy)",
      place: { day: 1, hour: 9 },
      copy: async (tab: Page) => {
        await tab.getByRole("button", { name: "More item actions" }).click();
        await tab.getByRole("menuitem", { name: "Duplicate item" }).click();
      },
    },
  ])
    for (const change of ["moved", "made longer"] as const)
      test(`the answer to a copy ${way} is lost and the copy is ${change}: the next copy is another one`, async () => {
        const space = await spaces.createSpace();
        await space.add("Review", at(1, 9), 1);
        const kim = await space.person();
        const { tab, context, errors, control } = await (await space.person()).open();
        try {
          const review = { title: "Review", day: 1, hour: 9 };
          await shows(tab, [review]);
          if (way.includes("details")) await openDetails(tab, review);
          control.lost = true;
          await copy(tab, review);
          await tab.locator(TOAST).getByText("The connection was lost").first().waitFor();
          await saved(tab, control);
          await shows(tab, [review, { title, ...place }]);
          const id = await space.newest();
          const times = change === "moved" ? { startsAt: at(4, 10), endsAt: at(4, 11) } : { endsAt: at(place.day, place.hour + 2) };
          const changed = await kim.ask(`/${space.shortId}/items/${id}`, {
            method: "PATCH",
            body: JSON.stringify({ ...times, expectedRecurrence: null }),
          });
          expect(changed.status).toBe(200);
          await changedElsewhere(tab);
          await saved(tab, control);
          await copy(tab, review);
          await saved(tab, control);
          const first = change === "moved" ? { title, day: 4, hour: 10 } : { title, ...place };
          expect(await space.events()).toEqual(stored([review, first, { title, ...place }]));
          // "Try again" of the first one is still about the first one.
          expect((await space.hours()).length).toBe(3);
          expect(control.refused).toEqual([]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      });

  test("two events that look the same are copied to one time before the first answer: there are four", async () => {
    const space = await spaces.createSpace();
    for (const day of [1, 2]) await space.add("Review", at(day, 9), 1);
    const { tab, context, errors, control } = await (await space.person()).open();
    try {
      const all = [1, 2].map((day) => ({ title: "Review", day, hour: 9 }));
      await shows(tab, all);
      const first = gate();
      control.hold = first.held;
      await tab.keyboard.down("Alt");
      for (const event of [...all]) {
        await drop(tab, event, { day: 4, hour: 14 });
        all.push({ title: "Review", day: 4, hour: 14 });
      }
      await tab.keyboard.up("Alt");
      control.hold = undefined;
      first.release();
      await saved(tab, control);
      expect(await space.events()).toEqual(stored(all));
      await shows(tab, all);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  for (const { where, address, start } of [
    { where: "the small window", address: undefined, start: (tab: Page) => newAt(tab, { day: 3, hour: 10 }, "Agian") },
    {
      where: "the calendar's form",
      address: undefined,
      start: async (tab: Page) => {
        await (await newAt(tab, { day: 3, hour: 10 }, "Agian")).getByRole("button", { name: "More details" }).click();
        return tab.getByRole("dialog");
      },
    },
    ...[
      { view: "table", button: "New task" },
      { view: "kanban", button: "New task in “Open”" },
    ].map(({ view, button }) => ({
      where: `the form of the ${view}`,
      address: `view=${view}`,
      start: async (tab: Page) => {
        const open = tab.locator("a, button").filter({ visible: true });
        await open
          .and(tab.getByRole("link", { name: button, exact: true }).or(tab.getByRole("button", { name: button, exact: true })))
          .first()
          .click();
        const form = tab.getByRole("dialog");
        await form.getByRole("textbox", { name: "Title" }).fill("Agian");
        return form;
      },
    })),
  ])
    test(`something is corrected after a lost answer in ${where}: the entry stays as it is, and the way to it is there`, async () => {
      const space = await spaces.createSpace();
      const kim = await space.person();
      const { tab, context, errors, control } = await (await space.person()).open(address);
      try {
        await settled(tab);
        const form = await start(tab);
        const send = () => form.getByRole("button", { name: /^(Create|Create Event|Create Task|Retry|Try again)$/ }).click();
        const title = form.getByRole("textbox", { name: "Title" });
        control.lost = true;
        await send();
        await form.getByText("The connection was lost").first().waitFor();
        const path = `/${space.shortId}/items/${await space.newest()}`;
        // Someone goes on with it meanwhile.
        const wrote = await kim.ask(path, { method: "PATCH", body: JSON.stringify({ location: "Hall 2", priority: "high" }) });
        expect(wrote.status).toBe(200);
        const there = await (await kim.ask(path)).json();
        await title.fill("Again");
        for (let attempt = 0; attempt < 2; attempt++) {
          await send();
          await form.getByText("“Agian” is already there from an earlier try. Open it to change it.").waitFor();
          await saved(tab, control);
          expect(await title.inputValue()).toBe("Again");
        }
        // What was typed stays here, and the entry opens beside it.
        await tab.evaluate(() => {
          window.open = (address) => {
            document.body.dataset.opened = String(address);
            return null;
          };
        });
        await tab.getByRole("button", { name: "Open in new tab" }).last().click();
        expect(await tab.locator("body").getAttribute("data-opened")).toBe(`/app/spaces/${space.shortId}?item=${there.id}`);
        expect(await title.inputValue()).toBe("Again");
        expect(await (await kim.ask(path)).json()).toEqual(there);
        expect((await space.rows()).length).toBe(1);
        expect(control.writes.filter(({ method }) => method !== "POST")).toEqual([]);
        // The first words again are the first try again, and once the entry is gone every try makes a new one.
        await title.fill("Agian");
        if (where !== "the small window") {
          await space.wipe();
          await title.fill("Again");
        }
        await send();
        await form.waitFor({ state: "detached" });
        await saved(tab, control);
        expect((await space.rows()).map((row) => row.split(":")[0])).toEqual([where === "the small window" ? "Agian" : "Again"]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });

  /** Waits until the server has answered everything, also while something is held. */
  const answered = async (tab: Page, control: { busy: number }) => {
    for (let still = 0; still < 6; still++) {
      if (control.busy > 0) still = -1;
      await Bun.sleep(50); // real clock: the page sends the next request only after an answer
    }
    await tab.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  };
  /** Each way has a space and a page of its own and mostly waits for the calendar, so two of them run side by side. */
  const inPairs = async <Way>(ways: readonly Way[], run: (way: Way) => Promise<void>) => {
    for (let at = 0; at < ways.length; at += 2) await Promise.all(ways.slice(at, at + 2).map(run));
  };
  /** What a person can be in the middle of, and how it goes on. */
  const hands: {
    what: string;
    begin: (tab: Page, event: Shown) => Promise<() => Promise<void>>;
    asks?: string;
    /** How it ends after someone else moved the series. */
    gone: (tab: Page) => Promise<void>;
  }[] = [
    {
      what: "is being carried",
      // It goes back by itself, and the calendar says why.
      gone: async (tab) => {
        await refusal(tab);
        expect(await tab.locator(".k2-tcal [data-carried]").count()).toBe(0);
        await tab.mouse.up();
      },
      asks: MOVE,
      begin: async (tab, event) => {
        const { x, y, hour } = await grip(tab, event);
        await tab.mouse.move(x, y);
        await tab.mouse.down();
        await tab.mouse.move(x, y + hour, { steps: 4 });
        return async () => {
          expect(await tab.locator(".k2-tcal [data-carried]").count()).toBeGreaterThan(0);
          await tab.mouse.move(x, y + 3 * hour, { steps: 4 });
          await tab.mouse.up();
        };
      },
    },
    {
      what: "is pressed",
      gone: (tab) => tab.mouse.up(),
      begin: async (tab, event) => {
        const { x, y } = await grip(tab, event);
        await tab.mouse.move(x, y);
        await tab.mouse.down();
        return async () => {
          await tab.mouse.up();
          await tab.locator('.k2-tcal-window[data-kind="card"]').waitFor();
        };
      },
    },
    {
      what: "has its card open",
      gone: (tab) => tab.locator('.k2-tcal-window[data-kind="card"]').waitFor({ state: "detached" }),
      begin: async (tab, event) => {
        const { x, y } = await grip(tab, event);
        await tab.mouse.click(x, y);
        const card = tab.locator('.k2-tcal-window[data-kind="card"]');
        await card.waitFor();
        await card.evaluate((element) => (element.dataset.kept = "true"));
        return async () => {
          expect(await card.getAttribute("data-kept")).toBe("true");
          await card.getByRole("link", { name: "Open" }).click();
          await tab.waitForURL((url) => url.searchParams.has("item"));
        };
      },
    },
    {
      what: "has its menu open",
      gone: async (tab) => {
        await tab.getByRole("menuitem", { name: "Delete" }).click();
        await answer(tab, DELETE, ONE);
        await refusal(tab);
      },
      asks: DELETE,
      begin: async (tab, event) => {
        const { x, y } = await grip(tab, event);
        await tab.mouse.click(x, y, { button: "right" });
        await tab.getByRole("menuitem", { name: "Delete" }).waitFor();
        return () => tab.getByRole("menuitem", { name: "Delete" }).click();
      },
    },
    {
      what: "is asked about",
      // They answer for what they saw when it opened. That is another series now, so one sentence says why.
      gone: async (tab) => {
        await answer(tab, MOVE, ONE);
        await refusal(tab);
      },
      asks: MOVE,
      begin: async (tab, event) => {
        await focusEvent(tab, event);
        await tab.keyboard.press("Alt+ArrowDown");
        await tab.getByRole("dialog", { name: MOVE }).waitFor();
        return async () => {};
      },
    },
    {
      what: "has the focus",
      gone: (tab) => tab.keyboard.press("Alt+ArrowDown"),
      asks: MOVE,
      begin: async (tab, event) => {
        await focusEvent(tab, event);
        return () => tab.keyboard.press("Alt+ArrowDown");
      },
    },
  ];
  for (const { what, begin, asks, gone: ends } of hands) {
    test(`an event ${what} while this person's own move of its series is saved, whole or from one event on: it goes on`, async () => {
      await inPairs(["entire", "following"] as const, async (by) => {
        const space = await spaces.createSpace();
        await space.add("Standup", at(0, 9), 1, "FREQ=DAILY;COUNT=4");
        const { tab, context, errors, control } = await (await space.person()).open();
        try {
          const standup: InSeries[] = [0, 1, 2, 3].map((day) => ({ title: "Standup", day, hour: 9, part: 0 }));
          await shows(tab, standup);
          const first = gate();
          control.hold = first.held;
          await drop(tab, standup[1]!, { day: 1, hour: 13 });
          await answer(tab, MOVE, by === "entire" ? ALL : FOLLOWING);
          const goOn = await begin(tab, standup[3]!);
          control.hold = undefined;
          first.release();
          await answered(tab, control);
          const before = await space.events();
          expect([by, before.length]).toEqual([by, 4]);
          await goOn();
          if (asks) {
            await tab.getByRole("dialog", { name: asks }).waitFor();
            await answer(tab, asks, ONE);
            if (asks === DELETE) await gone(tab, control);
            await saved(tab, control);
            const after = await space.events();
            // Exactly the one in the hand is another one now, or gone.
            expect([by, before.filter((event) => !after.includes(event)).length]).toEqual([by, 1]);
            expect(after.length).toBe(asks === DELETE ? 3 : 4);
            await shows(tab, thisWeek(after));
          }
          expect([by, control.refused]).toEqual([by, []]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      });
    });

    test(`an event ${what} while someone else moves its series, by exactly a day or from one event on: no other event is changed`, async () => {
      await inPairs(["by a day", "from one event on"] as const, async (way) => {
        const space = await spaces.createSpace();
        const path = `/${space.shortId}/items/${await space.publicId(await space.add("Standup", at(0, 9), 1, "FREQ=DAILY;COUNT=4"))}`;
        const kim = await space.person();
        const { tab, context, errors, control } = await (await space.person()).open();
        try {
          const standup = [0, 1, 2, 3].map((day) => ({ title: "Standup", day, hour: 9 }));
          await shows(tab, standup);
          await begin(tab, standup[2]!);
          const moved = await (way === "by a day"
            ? kim.ask(path, {
                method: "PATCH",
                body: JSON.stringify({
                  startsAt: at(1, 9),
                  endsAt: at(1, 10),
                  expectedRecurrence: { rrule: "FREQ=DAILY;COUNT=4", dtstart: at(0, 9) },
                }),
              })
            : kim.ask(`${path}/recurrence/split`, {
                method: "POST",
                body: JSON.stringify({ recurrenceId: at(1, 9), startsAt: at(2, 9), endsAt: at(2, 10), allDay: false }),
              }));
          expect(moved.ok).toBe(true);
          await changedElsewhere(tab);
          await answered(tab, control);
          const before = await space.events();
          await ends(tab);
          await saved(tab, control);
          expect([way, await space.events()]).toEqual([way, before]);
          expect(control.writes).toEqual([]);
          await shows(tab, thisWeek(before));
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      });
    });
  }

  test("someone else moves a series by a day before a deletion with Undo is sent: no other event is deleted", async () => {
    const space = await spaces.createSpace();
    const id = await space.add("Standup", at(0, 9), 1, "FREQ=DAILY;COUNT=3");
    // As a program saves it that leaves the start of the repetition out.
    await sql`UPDATE spaces.items SET recurrence_dtstart = NULL WHERE id = ${id}::uuid`;
    const path = `/${space.shortId}/items/${await space.publicId(id)}`;
    const kim = await space.person();
    const { tab, context, errors, control } = await (await space.person()).open();
    try {
      await shows(
        tab,
        [0, 1, 2].map((day) => ({ title: "Standup", day, hour: 9 })),
      );
      await keyMenu(tab, { title: "Standup", day: 1, hour: 9 });
      await tab.getByRole("menuitem", { name: "Delete" }).click();
      await answer(tab, DELETE, ONE);
      const times = { startsAt: at(1, 9), endsAt: at(1, 10), expectedRecurrence: { rrule: "FREQ=DAILY;COUNT=3", dtstart: at(0, 9) } };
      expect((await kim.ask(path, { method: "PATCH", body: JSON.stringify(times) })).status).toBe(200);
      await changedElsewhere(tab);
      await answered(tab, control);
      const before = await space.events();
      await gone(tab, control);
      await refusal(tab);
      expect(await space.events()).toEqual(before);
      await shows(tab, thisWeek(before));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("a move never reaches the server, and someone else moves the series to that very place from another day: the next key moves the event it was", async () => {
    const space = await spaces.createSpace();
    const path = `/${space.shortId}/items/${await space.publicId(await space.add("Standup", at(0, 9), 1, "FREQ=DAILY"))}`;
    const kim = await space.person();
    const { tab, context, errors, control } = await (await space.person()).open();
    try {
      await shows(tab, thisWeek(await space.events()));
      await tab.route(
        (url) => url.pathname.endsWith("/recurrence/split"),
        async (route) => {
          const body = JSON.stringify({ recurrenceId: at(4, 9), startsAt: at(3, 9), endsAt: at(3, 10), allDay: false });
          expect((await kim.ask(`${path}/recurrence/split`, { method: "POST", body })).ok).toBe(true);
          await route.fulfill({ status: 502, json: { message: "The connection was lost" } });
        },
        { times: 1 },
      );
      const wednesday = { title: "Standup", day: 2, hour: 9 };
      await focusEvent(tab, wednesday);
      await tab.keyboard.press("Alt+ArrowRight");
      await answer(tab, MOVE, FOLLOWING);
      await tab.locator(TOAST).getByText("The connection was lost").first().waitFor();
      await saved(tab, control);
      const before = await space.events();
      await shows(tab, thisWeek(before));
      await tab.keyboard.press("Alt+ArrowDown");
      await answer(tab, MOVE, ONE);
      await saved(tab, control);
      const after = await space.events();
      expect(before.filter((event) => !after.includes(event))).toEqual(stored([wednesday]));
      expect(after.filter((event) => !before.includes(event))).toEqual(stored([{ ...wednesday, hour: 9.25 }]));
      await shows(tab, thisWeek(after));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  /** Waits until the focus is on this event at the place where the calendar shows it. A glide ends in its own time. */
  const focused = async (tab: Page, event: Shown) => {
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
  test("after every answer to the question the focus is on the event where it stands, and the next key moves it on", async () => {
    await inPairs([ONE, FOLLOWING, ALL, undefined], async (choice) => {
      const space = await spaces.createSpace();
      await space.add("Standup", at(0, 9), 1, "FREQ=DAILY;COUNT=3");
      const { tab, context, errors, control } = await (await space.person()).open();
      try {
        const standup: InSeries[] = [0, 1, 2].map((day) => ({ title: "Standup", day, hour: 9, part: 0 }));
        await shows(tab, standup);
        await focusEvent(tab, standup[1]!);
        for (let press = 0; press < 2; press++) {
          await tab.keyboard.press("Alt+ArrowRight");
          const dialog = tab.getByRole("dialog", { name: MOVE });
          await dialog.waitFor();
          if (choice) {
            // With the keys, as someone who moved it with them.
            await dialog.getByRole("button", { name: choice }).focus();
            await tab.keyboard.press("Enter");
            // An event with an item of its own is still asked about, and only itself moves on.
            movedInSeries(standup, 1, 0, choice, 1);
          } else await tab.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          await focused(tab, standup[1]!);
          await saved(tab, control);
          await shows(tab, standup);
          await focused(tab, standup[1]!);
        }
        expect(await space.events()).toEqual(stored(standup));
        expect(control.refused).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  });

  /** Moves with "This and future" that the start of a series alone does not tell, and how the keys make them. */
  const cuts = [
    {
      what: "the first event left goes to the place of a deleted one",
      series: { start: at(0, 9), rrule: "FREQ=DAILY;COUNT=5", isFirstDeleted: true },
      ...{ day: 1, to: [0, 9], key: "Alt+ArrowLeft" },
    },
    {
      what: "the first event left goes to a later day",
      series: { start: at(0, 9), rrule: "FREQ=DAILY;COUNT=4", isFirstDeleted: true },
      ...{ day: 1, to: [2, 9], key: "Alt+ArrowRight" },
    },
    {
      what: "the only loaded event of every three months goes up",
      series: { start: "2026-07-14T07:00:00.000Z", rrule: "FREQ=MONTHLY;INTERVAL=3;COUNT=4" },
      ...{ day: 2, to: [2, 8.75], key: "Alt+ArrowUp" },
    },
    {
      what: "the only loaded event of every three months goes down",
      series: { start: "2026-07-14T07:00:00.000Z", rrule: "FREQ=MONTHLY;INTERVAL=3;COUNT=4" },
      ...{ day: 2, to: [2, 9.25], key: "Alt+ArrowDown" },
    },
    {
      what: "the only loaded event of every year goes up",
      series: { start: "2025-10-14T07:00:00.000Z", rrule: "FREQ=YEARLY;COUNT=4" },
      ...{ day: 2, to: [2, 8.75], key: "Alt+ArrowUp" },
    },
    {
      what: "an event of a series on weekdays goes to the day before",
      series: { start: at(0, 9), rrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR" },
      ...{ day: 2, to: [1, 9], key: "Alt+ArrowLeft" },
    },
  ] satisfies { what: string; series: { start: string; rrule: string; isFirstDeleted?: true }; day: number; to: number[]; key: string }[];
  for (const { what, series, day, to: place, key } of cuts)
    test(`${what} with the following ones: focus, hand and card stay with their events, also when a read comes before the answer`, async () => {
      const ways = (["keys", "hand", "card"] as const).flatMap((way) => [false, true].map((readsFirst) => ({ way, readsFirst })));
      const [from, to] = [
        { title: "Standup", day, hour: 9 },
        { title: "Standup", day: place[0]!, hour: place[1]! },
      ];
      await inPairs(ways, async ({ way, readsFirst }) => {
        const space = await spaces.createSpace();
        const path = `/${space.shortId}/items/${await space.publicId(await space.add("Standup", series.start, 1, series.rrule))}`;
        const kim = await space.person();
        if ("isFirstDeleted" in series) {
          const body = JSON.stringify({ recurrenceId: series.start, scope: "this" });
          expect((await kim.ask(`${path}/recurrence/remove`, { method: "POST", body })).status).toBe(200);
        }
        const { tab, context, errors, control } = await (await space.person()).open();
        try {
          const says = `${way}, ${readsFirst ? "a read" : "the answer"} first`;
          await shows(tab, thisWeek(await space.events()));
          if (readsFirst)
            control.meanwhile = async () => {
              await changedElsewhere(tab);
              // Only the change itself still waits then.
              for (let still = 0; still < 6; still++) {
                if (control.busy > 1) still = -1;
                await Bun.sleep(50); // real clock: the page asks in its own time
              }
            };
          const first = gate();
          if (way !== "keys") control.hold = first.held;
          await focusEvent(tab, from);
          await tab.keyboard.press(key);
          await answer(tab, MOVE, FOLLOWING);
          if (way === "keys") {
            await saved(tab, control);
            const before = await space.events();
            expect([says, before.includes(stored([to])[0]!)]).toEqual([says, true]);
            await shows(tab, thisWeek(before));
            await focused(tab, to);
            await tab.keyboard.press("Alt+ArrowDown");
            await answer(tab, MOVE, ONE);
            await saved(tab, control);
            // Another event can stand at the same time, from the part before.
            const wanted = before.toSpliced(before.indexOf(stored([to])[0]!), 1, ...stored([{ ...to, hour: to.hour + 0.25 }])).sort();
            expect([says, await space.events()]).toEqual([says, wanted]);
          } else {
            // The next event of the week that stands alone meanwhile, or the same one where no other is.
            const days = to.day - from.day;
            const next = thisWeek(await space.events()).find((event) => event.day > from.day && event.day !== to.day);
            const [taken, goes] = next ? [next, { ...next, day: next.day + days }] : [to, to];
            const hand = hands.find(({ what }) => what === (way === "hand" ? "is being carried" : "has its card open"))!;
            const goOn = await hand.begin(tab, taken);
            control.hold = undefined;
            first.release();
            await answered(tab, control);
            const before = await space.events();
            expect([says, before.includes(stored([goes])[0]!)]).toEqual([says, true]);
            if (way === "card") {
              const link = await tab.locator('.k2-tcal-window[data-kind="card"]').getByRole("link", { name: "Open" }).getAttribute("href");
              const opens = new URL(link!, "http://spaces.local").searchParams.get("occurrence")!;
              expect([says, new Date(opens).toISOString()]).toEqual([says, at(goes.day, goes.hour)]);
            }
            await goOn();
            if (way === "hand") {
              await answer(tab, MOVE, ONE);
              await saved(tab, control);
              const after = await space.events();
              // Exactly the one in the hand has left its place, for the one where it was let go.
              expect([says, before.filter((event) => !after.includes(event))]).toEqual([says, stored([goes])]);
              expect([says, after.length]).toEqual([says, before.length]);
              await shows(tab, thisWeek(after));
            }
          }
          expect(control.refused).toEqual([]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      });
    });

  /** The event of this day as the server has it. */
  const onDay = async (space: Awaited<ReturnType<typeof spaces.createSpace>>, day: number) =>
    thisWeek(await space.events()).find((event) => event.day === day)!;
  test("a series moves on and back to its old time, whole, from one event on or first one and then the other: the keys stay with the event", async () => {
    const ways = [
      [ALL, FOLLOWING],
      [FOLLOWING, FOLLOWING],
      [FOLLOWING, ALL],
      [ALL, ALL],
    ] as const;
    await inPairs(ways, async ([first, second]) => {
      const space = await spaces.createSpace();
      await space.add("Standup", at(0, 9), 1, "FREQ=DAILY;COUNT=5");
      const { tab, context, errors, control } = await (await space.person()).open();
      try {
        const before = await space.events();
        await shows(tab, thisWeek(before));
        await focusEvent(tab, await onDay(space, 2));
        for (const [key, choice] of [
          ["Alt+ArrowDown", first],
          ["Alt+ArrowUp", second],
        ] as const) {
          await tab.keyboard.press(key);
          await answer(tab, MOVE, choice);
          await saved(tab, control);
          await shows(tab, thisWeek(await space.events()));
          await focused(tab, await onDay(space, 2));
        }
        const back = await space.events();
        // What the way back left out stays where the way there put it.
        const left = first === ALL && second === FOLLOWING ? 2 : 0;
        expect(back.filter((event) => before.includes(event))).toEqual(before.slice(left));
        expect(back.length).toBe(5);
        await tab.keyboard.press("Alt+ArrowDown");
        await answer(tab, MOVE, ONE);
        await saved(tab, control);
        expect((await space.events()).filter((event) => !back.includes(event)).length).toBe(1);
        expect(control.refused).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  });

  test("the later part of a series goes back to its old time while one of its events is carried or has its card open: it goes on", async () => {
    const both = hands.filter(({ what }) => what === "is being carried" || what === "has its card open");
    await inPairs(both, async (hand) => {
      const space = await spaces.createSpace();
      await space.add("Standup", at(0, 9), 1, "FREQ=DAILY;COUNT=5");
      const { tab, context, errors, control } = await (await space.person()).open();
      try {
        const standup: InSeries[] = [0, 1, 2, 3, 4].map((day) => ({ title: "Standup", day, hour: 9, part: 0 }));
        await shows(tab, standup);
        await drop(tab, standup[0]!, { day: 0, hour: 12 });
        await answer(tab, MOVE, ALL);
        movedInSeries(standup, 0, 3, ALL);
        await saved(tab, control);
        await shows(tab, standup);
        const second = gate();
        control.hold = second.held;
        await drop(tab, standup[2]!, { day: 2, hour: 9 });
        await answer(tab, MOVE, FOLLOWING);
        const goOn = await hand.begin(tab, standup[3]!);
        control.hold = undefined;
        second.release();
        await answered(tab, control);
        const before = await space.events();
        movedInSeries(standup, 2, -3, FOLLOWING);
        expect(before).toEqual(stored(standup));
        await goOn();
        if (hand.asks) {
          await answer(tab, hand.asks, ONE);
          await saved(tab, control);
          const after = await space.events();
          expect([hand.what, before.filter((event) => !after.includes(event)).length, after.length]).toEqual([hand.what, 1, 5]);
          await shows(tab, thisWeek(after));
        }
        expect(control.refused).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  });

  test("every window that a menu of the calendar opens gives the focus back to where the menu was opened", async () => {
    const space = await spaces.createSpace();
    for (const [kind, name] of [
      ["event", "Weekly"],
      ["task", "Report"],
    ] as const) {
      const made = await createTemplate({
        spaceId: space.id,
        createdBy: null,
        data: { kind, name, title: name, assignCreator: false, allDay: false, dateRule: { type: "none" } },
      });
      if (!made.ok) throw new Error(made.error);
    }
    await space.add("Review", at(1, 9), 1);
    await space.add("Standup", at(0, 7), 1, "FREQ=DAILY;COUNT=3");
    const { tab, context, errors, control } = await (await space.person()).open();
    try {
      const events = [{ title: "Review", day: 1, hour: 9 }, ...[0, 1, 2].map((day) => ({ title: "Standup", day, hour: 7 }))];
      await shows(tab, events);
      const free = async (day: number, hour: number) => {
        const column = (await tab.locator(`[data-front] > [data-day="${DAYS[day]}"]`).boundingBox())!;
        await tab.mouse.click(column.x + column.width / 2, column.y + (column.height / 24) * (hour + 0.2), { button: "right" });
      };
      const stands = (day: number, hour: number) =>
        tab.waitForFunction((wanted) => {
          const { day, hour } = (document.activeElement as HTMLElement | null)?.dataset ?? {};
          return `${day} ${hour}` === wanted;
        }, `${DAYS[day]} ${hour}`);
      // Each at a place of its own, and never under the message about the one before.
      for (const [row, entry] of ["New all-day event", "New task with deadline", "Weekly", "Report"].entries())
        for (const [column, end] of ["Escape", "Cancel", "saved"].entries()) {
          const [day, hour] = [2 + column, 10 + row];
          await free(day, hour);
          await tab.getByRole("menuitem", { name: entry }).click();
          const form = tab.getByRole("dialog");
          await form.waitFor();
          await form.getByRole("textbox", { name: "Title" }).fill(end === "saved" ? `${entry} is there` : "Not this one");
          if (end === "Escape") await tab.keyboard.press("Escape");
          else await form.getByRole("button", { name: end === "Cancel" ? "Cancel" : /^Create (Event|Task)$/ }).click();
          await form.waitFor({ state: "detached" });
          await stands(day, hour);
          await saved(tab, control);
          await stands(day, hour);
        }
      expect((await space.rows()).filter((row) => row.includes("is there")).length).toBe(4);
      // The small window, and the menu that someone only looked at.
      for (const entry of ["New event at", "New task at", undefined]) {
        await free(2, 15);
        if (entry) await tab.getByRole("menuitem", { name: entry }).click();
        else await tab.getByRole("menuitem", { name: "Weekly" }).waitFor();
        await tab.keyboard.press("Escape");
        await stands(2, 15);
      }
      // On an entry: the question before a deletion, given up in both ways and answered.
      for (const end of ["Escape", "Cancel", "This occurrence"]) {
        const { x, y } = await grip(tab, events[2]!);
        await tab.mouse.click(x, y, { button: "right" });
        await tab.getByRole("menuitem", { name: "Delete" }).click();
        const question = tab.getByRole("dialog", { name: DELETE });
        await question.waitFor();
        if (end === "Escape") await tab.keyboard.press("Escape");
        else await question.getByRole("button", { name: end }).click();
        await question.waitFor({ state: "hidden" });
        if (end !== "This occurrence") await focused(tab, events[2]!);
        // It is gone, so its day has the focus.
        else await tab.waitForFunction(() => document.activeElement?.closest(".k2-tcal-area [data-day]"));
      }
      await gone(tab, control);
      expect(control.refused).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("the question before a deletion, the details and the form give the focus back to the calendar, also when the series moved meanwhile", async () => {
    const space = await spaces.createSpace();
    const id = await space.publicId(await space.add("Standup", at(0, 9), 1, "FREQ=DAILY;COUNT=3"));
    const kim = await space.person();
    const { tab, context, errors, control } = await (await space.person()).open();
    try {
      const standup = [0, 1, 2].map((day) => ({ title: "Standup", day, hour: 9 }));
      await shows(tab, standup);
      const later = async () => {
        const moved = await kim.ask(`/${space.shortId}/items/${id}`, {
          method: "PATCH",
          body: JSON.stringify({
            startsAt: at(standup[0]!.day + 1, 9),
            endsAt: at(standup[0]!.day + 1, 10),
            expectedRecurrence: { rrule: "FREQ=DAILY;COUNT=3", dtstart: at(standup[0]!.day, 9) },
          }),
        });
        expect(moved.status).toBe(200);
        for (const event of standup) event.day++;
        await changedElsewhere(tab, ["view", "detail"]);
        await saved(tab, control);
        await shows(tab, standup);
      };
      /** Someone else moved the series, so its events are others now, and the calendar has the focus. */
      const back = (cause: string) =>
        cause === "alone"
          ? focused(tab, standup[1]!)
          : tab.waitForFunction(() => document.activeElement?.closest(".k2-tcal-area [data-day], .k2-tcal-area [data-entry]"));
      for (const cause of ["alone", "moved"]) {
        await keyMenu(tab, standup[1]!);
        await tab.getByRole("menuitem", { name: "Delete" }).click();
        const question = tab.getByRole("dialog", { name: DELETE });
        await question.waitFor();
        if (cause === "moved") await later();
        await tab.keyboard.press("Escape");
        await question.waitFor({ state: "hidden" });
        await back(cause);

        // The menu itself
        await keyMenu(tab, standup[1]!);
        if (cause === "moved") await later();
        await tab.keyboard.press("Escape");
        await tab.getByRole("menuitem", { name: "Delete" }).waitFor({ state: "hidden" });
        await back(cause);

        // The details name a date. A daily series that moved by a day still has an event there, so they stay open.
        await openDetails(tab, standup[1]!);
        await tab.getByRole("link", { name: "Close item details" }).focus();
        if (cause === "moved") await later();
        await tab.keyboard.press("Enter");
        await tab.waitForURL((url) => !url.searchParams.has("item"));
        await back(cause);
      }
      // The date of the first event is none any more, so its details close by themselves.
      await openDetails(tab, standup[0]!);
      await tab.getByRole("link", { name: "Close item details" }).focus();
      await later();
      await tab.waitForURL((url) => !url.searchParams.has("item"));
      await back("moved");
      // The form of something new, given up: the chosen day has it.
      await (await newAt(tab, { day: 0, hour: 14 }, "Plan")).getByRole("button", { name: "More details" }).click();
      const form = tab.getByRole("dialog");
      await form.waitFor();
      await form.getByRole("button", { name: "Cancel" }).click();
      await form.waitFor({ state: "detached" });
      await tab.waitForFunction(() => document.activeElement?.closest(".k2-tcal-area [data-day]"));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
