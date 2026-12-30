import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../../../../../packages/ui/test/browser";
import { databaseSuite } from "../../../../../../../../../scripts/fixtures/test-infra";
import "../../../../../../../../../scripts/fixtures/authorization-preload";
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
import { at, createStoredSpaces, TOAST } from "./stored-space.test-fixture";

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
    test(`the title is corrected after a lost answer in ${where}: the same entry gets it, and nothing of someone else goes away`, async () => {
      for (const meanwhile of ["nobody", "someone else"]) {
        const space = await spaces.createSpace();
        const kim = await space.person();
        const { tab, context, errors, control } = await (await space.person()).open(address);
        try {
          await settled(tab);
          const form = await start(tab);
          const send = () => form.getByRole("button", { name: /^(Create|Create Event|Create Task|Retry|Try again)$/ }).click();
          control.lost = true;
          await send();
          await form.getByText("The connection was lost").first().waitFor();
          const id = await space.newest();
          const path = `/${space.shortId}/items/${id}`;
          if (meanwhile === "someone else") {
            const wrote = await kim.ask(path, {
              method: "PATCH",
              body: JSON.stringify({ description: "Bring the plans", expectedDescription: null }),
            });
            expect(wrote.status).toBe(200);
          }
          await form.getByRole("textbox", { name: "Title" }).fill("Again");
          await send();
          if (meanwhile === "nobody") await form.waitFor({ state: "detached" });
          else
            await form
              .getByText(/is already there from an earlier try/)
              .first()
              .waitFor();
          await saved(tab, control);
          const left = (await (await kim.ask(path)).json()) as { title: string; description: string | null };
          expect([meanwhile, await space.newest(), left.title, left.description]).toEqual([
            meanwhile,
            id,
            ...(meanwhile === "nobody" ? ["Again", null] : ["Agian", "Bring the plans"]),
          ]);
          expect((await space.rows()).length).toBe(1);
          expect(control.writes.filter(({ method }) => method === "DELETE")).toEqual([]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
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
  /** What a person can be in the middle of, and how it goes on. */
  const hands: { what: string; begin: (tab: Page, event: Shown) => Promise<() => Promise<void>>; asks?: string }[] = [
    {
      what: "is being carried",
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
      asks: MOVE,
      begin: async (tab, event) => {
        await focusEvent(tab, event);
        return () => tab.keyboard.press("Alt+ArrowDown");
      },
    },
  ];
  for (const { what, begin, asks } of hands)
    test(`an event ${what} while its series moves, by this person or someone else, whole or from one event on: it goes on`, async () => {
      for (const by of ["entire", "following", "someone else", "someone else cuts it"] as const) {
        const space = await spaces.createSpace();
        const id = await space.publicId(await space.add("Standup", at(0, 9), 1, "FREQ=DAILY;COUNT=4"));
        const kim = await space.person();
        const { tab, context, errors, control } = await (await space.person()).open();
        try {
          const standup: InSeries[] = [0, 1, 2, 3].map((day) => ({ title: "Standup", day, hour: 9, part: 0 }));
          await shows(tab, standup);
          let goOn: () => Promise<void>;
          if (by === "entire" || by === "following") {
            const first = gate();
            control.hold = first.held;
            await drop(tab, standup[1]!, { day: 1, hour: 13 });
            await answer(tab, MOVE, by === "entire" ? ALL : FOLLOWING);
            goOn = await begin(tab, standup[3]!);
            control.hold = undefined;
            first.release();
          } else {
            goOn = await begin(tab, standup[3]!);
            const moved = await (by === "someone else"
              ? kim.ask(`/${space.shortId}/items/${id}`, {
                  method: "PATCH",
                  body: JSON.stringify({
                    startsAt: at(1, 11),
                    endsAt: at(1, 12),
                    expectedRecurrence: { rrule: "FREQ=DAILY;COUNT=4", dtstart: at(0, 9) },
                  }),
                })
              : kim.ask(`/${space.shortId}/items/${id}/recurrence/split`, {
                  method: "POST",
                  body: JSON.stringify({ recurrenceId: at(2, 9), startsAt: at(2, 11), endsAt: at(2, 12), allDay: false }),
                }));
            expect(moved.ok).toBe(true);
            await changedElsewhere(tab);
          }
          await answered(tab, control);
          const before = await space.events();
          expect([by, before.length]).toEqual([by, 4]);
          await goOn();
          if (asks) {
            await tab.getByRole("dialog", { name: asks }).waitFor();
            await answer(tab, asks, ONE);
            if (what === "is asked about" && by.startsWith("someone else")) {
              // They answer for what they saw when it opened. That is another series now, so one sentence says why.
              await refusal(tab);
              await saved(tab, control);
              expect(await space.events()).toEqual(before);
              await shows(tab, thisWeek(before));
              continue;
            }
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
    for (const choice of [ONE, FOLLOWING, ALL, undefined]) {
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
      for (const cause of ["alone", "moved"]) {
        await keyMenu(tab, standup[1]!);
        await tab.getByRole("menuitem", { name: "Delete" }).click();
        const question = tab.getByRole("dialog", { name: DELETE });
        await question.waitFor();
        if (cause === "moved") await later();
        await tab.keyboard.press("Escape");
        await question.waitFor({ state: "hidden" });
        await focused(tab, standup[1]!);

        // The menu itself
        await keyMenu(tab, standup[1]!);
        if (cause === "moved") await later();
        await tab.keyboard.press("Escape");
        await tab.getByRole("menuitem", { name: "Delete" }).waitFor({ state: "hidden" });
        await focused(tab, standup[1]!);

        // The details name a date. A daily series that moved by a day still has an event there, so they stay open.
        await openDetails(tab, standup[1]!);
        await tab.getByRole("link", { name: "Close item details" }).focus();
        if (cause === "moved") await later();
        await tab.keyboard.press("Enter");
        await tab.waitForURL((url) => !url.searchParams.has("item"));
        await focused(tab, standup[1]!);
      }
      // The date of the first event is none any more, so its details close by themselves.
      await openDetails(tab, standup[0]!);
      await tab.getByRole("link", { name: "Close item details" }).focus();
      await later();
      await tab.waitForURL((url) => !url.searchParams.has("item"));
      await focused(tab, standup[0]!);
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
