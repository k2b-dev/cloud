import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../../../../../packages/ui/test/browser";
import { finger } from "../../../../../../../../../packages/ui/test/time-calendar-hand";
import { databaseSuite } from "../../../../../../../../../scripts/fixtures/test-infra";
import "../../../../../../../../../scripts/fixtures/authorization-preload";
import { changedElsewhere } from "./space-calendar.browser-server";
import {
  ALL,
  answer,
  answered,
  drop,
  FOLLOWING,
  focusEvent,
  focused,
  gate,
  grip,
  inPairs,
  MOVE,
  ONE,
  refusal,
  type Shown,
  saved,
  shows,
  stored,
  thisWeek,
} from "./stored-calendar.test-fixture";
import { at, createStoredSpaces, TOAST } from "./stored-space.test-fixture";

// Until the server has answered, the calendar does not guess what became of a move of a series: what it reads waits for the
// answer. All of it before the real API and its database.
const suite = databaseSuite();
setDefaultTimeout(180_000);

/** Whether an event has the focus. */
const isOnEvent = (tab: Page) => tab.evaluate(() => Boolean(document.activeElement?.closest("[data-entry]")));
/** The ways to move an event, and by how many hours each of them does here. The first move takes the event, the next one goes on. */
const ways = {
  keys: {
    by: 0.25,
    move: async (tab: Page, event: Shown, isNext: boolean) => {
      if (!isNext) await focusEvent(tab, event);
      await tab.keyboard.press("Alt+ArrowDown");
      await settled(tab);
    },
  },
  mouse: { by: 1, move: (tab: Page, event: Shown) => drop(tab, event, { day: event.day, hour: event.hour + 1 }) },
  finger: {
    by: 1,
    move: async (tab: Page, event: Shown) => {
      const { x, y, hour } = await grip(tab, event);
      await finger(tab, "pointerdown", { x, y });
      await tab.locator(".k2-tcal [data-carried]").first().waitFor();
      for (const part of [0.5, 1]) await finger(tab, "pointermove", { x, y: y + part * hour });
      await finger(tab, "pointerup", { x, y: y + hour });
      await settled(tab);
    },
  },
};
const moves = (["keys", "mouse", "finger"] as const).flatMap((way) => [ONE, FOLLOWING, ALL].map((scope) => ({ way, scope })));

suite("a move of a series and its answer, before the real server", () => {
  const spaces = createStoredSpaces();
  beforeAll(spaces.start, launchHookMs);
  afterAll(spaces.stop);
  afterEach(spaces.clear);

  const daily = async (rrule = "FREQ=DAILY") => {
    const space = await spaces.createSpace();
    const path = `/${space.shortId}/items/${await space.publicId(await space.add("Standup", at(0, 9), 1, rrule))}`;
    const kim = await space.person();
    /** Someone else moves the whole series, so that its first event stands there, and may give it another rule. */
    const moveAll = async (startsAt: string, rrule?: string) => {
      const recurrence = rrule && { rrule, dtstart: startsAt, exdate: [] };
      const endsAt = new Date(Date.parse(startsAt) + 3_600_000).toISOString();
      const body = JSON.stringify({ startsAt, endsAt, ...(recurrence && { recurrence }) });
      expect((await kim.ask(path, { method: "PATCH", body })).status).toBe(200);
    };
    /** Someone else creates an event. */
    const add = async (title: string, startsAt: string) => {
      const endsAt = new Date(Date.parse(startsAt) + 3_600_000).toISOString();
      const body = JSON.stringify({ columnId: space.columnId, title, startsAt, endsAt });
      expect((await kim.ask(`/${space.shortId}/items`, { method: "POST", body })).ok).toBe(true);
    };
    return { space, moveAll, add, ...(await (await space.person()).open()) };
  };

  for (const { what, isRefused, isMoved } of [
    { what: "never reaches the server", isRefused: false, isMoved: false },
    { what: "never reaches the server, and someone else moves the whole series to that very place", isRefused: false, isMoved: true },
    { what: "is refused, because someone else moves the whole series to that very place", isRefused: true, isMoved: true },
  ])
    test(`a move ${what}: a second one before the answer goes with it, and the next one moves the event that it takes, or none`, async () => {
      await inPairs(moves, async ({ way, scope }) => {
        const { space, moveAll, tab, context, errors, control } = await daily();
        const says = `${way}, ${scope}`;
        try {
          const { move, by } = ways[way];
          const wednesday = { title: "Standup", day: 2, hour: 9 };
          const events = await space.events();
          await shows(tab, thisWeek(events));
          const first = gate();
          if (isRefused) control.hold = first.held;
          else {
            let isSent = false;
            await tab.route(
              (url) => url.pathname.startsWith("/api/spaces/"),
              async (route) => {
                if (isSent || route.request().method() === "GET") return route.fallback();
                isSent = true;
                await first.held;
                await route.fulfill({ status: 502, json: { message: "The connection was lost" } });
              },
            );
          }
          await move(tab, wednesday, false);
          await answer(tab, MOVE, scope);
          await move(tab, { ...wednesday, hour: 9 + by }, true);
          await shows(
            tab,
            thisWeek(events).map((event) => (event.day === 2 ? { ...event, hour: 9 + 2 * by } : event)),
          );
          // For the server, a series that only stands somewhere else still repeats as before, so it would take "Entire series".
          if (isMoved) await moveAll(at(2, 9 + by), isRefused ? "FREQ=DAILY;COUNT=60" : undefined);
          const before = await space.events();
          first.release();
          if (isRefused) await refusal(tab);
          else await tab.locator(TOAST).getByText("The connection was lost").first().waitFor();
          await saved(tab, control);
          expect([says, await tab.getByRole("dialog").count()]).toEqual([says, 0]);
          expect([says, control.writes.length]).toEqual([says, isRefused ? 1 : 0]);
          expect([says, await space.events()]).toEqual([says, before]);
          await shows(tab, thisWeek(before));
          // Without the word of the server nobody knows which event that is now, so none has the focus.
          if (way === "keys") expect([says, await isOnEvent(tab)]).toEqual([says, !isMoved]);
          if (way === "keys" && !isMoved) await focused(tab, wednesday);
          const next = isMoved && way === "keys" ? undefined : { ...wednesday, hour: isMoved ? 9 + by : 9 };
          if (next) {
            await move(tab, next, true);
            await answer(tab, MOVE, ONE);
          } else await tab.keyboard.press("Alt+ArrowDown");
          await saved(tab, control);
          const after = await space.events();
          expect([says, before.filter((event) => !after.includes(event))]).toEqual([says, next ? stored([next]) : []]);
          expect([says, after.length]).toEqual([says, before.length]);
          await shows(tab, thisWeek(after));
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      });
    });

  test("a week that is opened while a move is on its way is loading until the answer, and then shows what everyone else did", async () => {
    const { space, add, tab, context, errors, control } = await daily("FREQ=DAILY;COUNT=5");
    try {
      await shows(tab, thisWeek(await space.events()));
      const first = gate();
      control.hold = first.held;
      const wednesday = { title: "Standup", day: 2, hour: 9 };
      await focusEvent(tab, wednesday);
      await tab.keyboard.press("Alt+ArrowDown");
      await answer(tab, MOVE, FOLLOWING);
      await add("Review", at(1, 14));
      await add("Later", at(140, 10));
      await changedElsewhere(tab);
      // All at once: the answer may not be missing for five seconds before the week is there.
      await tab.getByRole("button", { name: "Next week" }).evaluate((button: HTMLElement) => {
        for (let week = 0; week < 20; week++) button.click();
      });
      const head = tab.locator(".k2-tcal-head");
      await head.getByText("March 1–7, 2027").waitFor();
      await head.getByText(/loading/).waitFor();
      // Free days are told a second after the calendar rests; days that are not there are not free.
      await Bun.sleep(1500); // fixed wait: nothing may come while the answer is missing
      expect(await head.getByText(/loading/).count()).toBe(1);
      const free = tab.getByText("No entries on the days in view");
      expect([await free.count(), await tab.locator("[data-front] [data-entry]").count()]).toEqual([0, 0]);
      control.hold = undefined;
      first.release();
      await tab.locator("[data-front] [data-entry]").getByText("Later").waitFor();
      await head.getByText(/loading/).waitFor({ state: "detached" });
      await tab.getByRole("button", { name: "Today" }).click();
      await saved(tab, control);
      const now = await space.events();
      expect(now).toContain(`Review ${at(1, 14)}`);
      expect(now).toContain(stored([{ ...wednesday, hour: 9.25 }])[0]!);
      await shows(tab, thisWeek(now));
      expect(control.refused).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test("an answer takes longer than five seconds: the calendar goes on, the event loses the focus, and the answer takes it from nowhere", async () => {
    await inPairs([ONE, FOLLOWING, ALL], async (scope) => {
      const { space, add, tab, context, errors, control } = await daily("FREQ=DAILY;COUNT=5");
      try {
        const events = await space.events();
        await shows(tab, thisWeek(events));
        const first = gate();
        // The server has the change, and only its answer takes long.
        control.meanwhile = async () => {
          await add("Review", at(6, 14));
          await changedElsewhere(tab);
          await first.held;
        };
        const wednesday = { title: "Standup", day: 2, hour: 9 };
        await focusEvent(tab, wednesday);
        await tab.keyboard.press("Alt+ArrowDown");
        await answer(tab, MOVE, scope);
        await focused(tab, { ...wednesday, hour: 9.25 });
        await tab.keyboard.press("Alt+ArrowDown");
        const review = { title: "Review", day: 6, hour: 14 };
        await tab.locator("[data-front] [data-entry]").getByText("Review").waitFor();
        await settled(tab);
        const before = await space.events();
        // An event that was moved alone is still the one of its date.
        if (scope !== ONE) expect(await isOnEvent(tab)).toBe(false);
        await focusEvent(tab, review);
        first.release();
        // The second move waited for an answer that says nothing about which event is which any more.
        const dialog = tab.getByRole("dialog", { name: MOVE });
        await Promise.race([dialog.waitFor(), refusal(tab)]);
        if (await dialog.count()) await answer(tab, MOVE, ONE);
        await saved(tab, control);
        const after = await space.events();
        const wanted = scope === ONE ? [{ ...wednesday, hour: 9.25 }] : [];
        expect([`${scope}`, before.filter((event) => !after.includes(event))]).toEqual([`${scope}`, stored(wanted)]);
        await shows(tab, thisWeek(after));
        await focused(tab, review);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  });

  test("nobody else is there: after each of many moves the focus and an open card stay with the event, also with a second key at once", async () => {
    await inPairs([FOLLOWING, ALL], async (scope) => {
      const { space, tab, context, errors, control } = await daily("FREQ=DAILY;COUNT=5");
      try {
        await shows(tab, thisWeek(await space.events()));
        let hour = 9;
        await focusEvent(tab, { title: "Standup", day: 2, hour });
        for (let round = 0; round < 4; round++) {
          const key = round % 2 === 0 ? "Alt+ArrowDown" : "Alt+ArrowUp";
          const step = round % 2 === 0 ? 0.25 : -0.25;
          // The server says that something changed before its answer is there.
          control.meanwhile = () => changedElsewhere(tab);
          await tab.keyboard.press(key);
          await answer(tab, MOVE, scope);
          await tab.keyboard.press(key);
          await answer(tab, MOVE, scope);
          hour += 2 * step;
          await focused(tab, { title: "Standup", day: 2, hour });
          await answered(tab, control);
          await focused(tab, { title: "Standup", day: 2, hour });
          await shows(tab, thisWeek(await space.events()));
        }
        expect(control.refused).toEqual([]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    });
  });
});
