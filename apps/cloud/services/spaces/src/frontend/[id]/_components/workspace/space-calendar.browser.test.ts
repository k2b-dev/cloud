import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Page } from "playwright";
import type { CalendarItem } from "@/contracts";
import { launchHookMs, mostAtOnce, settled } from "../../../../../../../../../packages/ui/test/browser";
import { createScreenBrowser, phone, wide } from "../../../../../test/v2-screen-browser";
import { calendarOpener, calendarServer, changedElsewhere } from "./space-calendar.browser-server";
import { hugeItems } from "./space-screen.fixture";
import type { CalendarTray } from "./workspace-types";

// The calendar of a Space in a real browser: what a hand does in it reaches the server once and right, and what the
// server answers never takes the picture or the typed text away. How the calendar itself moves is tested in @k2b/ui.
const screen = createScreenBrowser(resolve(import.meta.dir, "space-screen.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);
const open = calendarOpener(screen);

const WEEK = "cv=week&cd=2026-10-15";
const MONTH = "cv=month&cd=2026-10-15";
const CARD = '.k2-tcal-window[data-kind="card"]';
const NEW = '.k2-tcal-window[data-kind="new"]';
const STEP = '.k2-tcal-step[aria-checked="true"]';
const TOAST = ".k2-toast";

/** An entry of the picture, not of the days beside it that stand ready. */
const entry = async (tab: Page, id: string) => {
  await settled(tab);
  const area = await tab.locator(".k2-tcal-area").boundingBox();
  const all = tab.locator(`.k2-tcal-area [data-entry="${id}"]`);
  for (let index = 0; area && index < (await all.count()); index++) {
    const box = await all.nth(index).boundingBox();
    if (!box) continue;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    if (x > area.x && x < area.x + area.width && y > area.y && y < area.y + area.height) return { element: all.nth(index), box };
  }
  throw new Error(`${id} is not in the picture`);
};
/** Takes an entry and lets go of it `by` further. */
const drag = async (tab: Page, id: string, by: { x: number; y: number }, during?: () => Promise<void>) => {
  const { box } = await entry(tab, id);
  const from = { x: box.x + box.width * 0.6, y: box.y + Math.min(box.height / 2, 14) };
  await tab.mouse.move(from.x, from.y);
  await tab.mouse.down();
  await tab.mouse.move(from.x + by.x, from.y + by.y, { steps: 6 });
  await during?.();
  await tab.mouse.up();
  await settled(tab);
};
/** The width of a day and the height of an hour in the week. */
const grid = async (tab: Page) => {
  await settled(tab);
  const day = await tab.locator('[data-front] > .k2-tcal-hour-day[data-day="2026-10-15"]').boundingBox();
  if (!day) throw new Error("No hours on screen");
  return { day: day.width, hour: day.height / 24, x: day.x, top: day.y };
};
const until = async (holds: () => boolean) => {
  while (!holds()) await Bun.sleep(50); // real clock: the page answers in its own time, and the time limit of the test ends it
  expect(holds()).toBe(true);
};
const gate = () => {
  let release = () => {};
  const held = new Promise<void>((done) => {
    release = done;
  });
  return { held, release };
};
const series = (day: string): CalendarItem => ({
  ...calendarServer().items.find((item) => item.id === "Cal001")!,
  id: `Weekly:${day}`,
  title: "Weekly planning",
  startsAt: `${day}T13:00:00.000Z`,
  endsAt: `${day}T14:00:00.000Z`,
  recurringEventId: "Weekly",
  recurrenceId: `${day}T13:00:00.000Z`,
  isRecurringInstance: true,
  recurrence: { rrule: "FREQ=WEEKLY;BYDAY=TU", dtstart: `${day}T13:00:00.000Z`, exdate: [] },
});

describe("changing entries", () => {
  test("a moved event stays at its new place, is saved once, and Undo or Ctrl+Z writes its old times back (#921)", async () => {
    const server = calendarServer();
    const { tab, context, errors } = await open(wide, WEEK, server);
    try {
      const { day, hour } = await grid(tab);
      const before = (await entry(tab, "Item14")).box;
      await drag(tab, "Item14", { x: -day, y: hour });
      await until(() => server.writes.length === 1);
      expect(server.writes).toEqual([
        {
          method: "PATCH",
          path: "/api/spaces/Space1/items/Item14",
          body: { startsAt: "2026-10-15T09:00:00.000Z", endsAt: "2026-10-15T10:30:00.000Z", allDay: false, expectedRecurrence: null },
        },
      ]);
      expect((await entry(tab, "Item14")).box.y).toBeCloseTo(before.y + hour, 0);
      await tab.locator(TOAST).getByRole("button", { name: "Undo" }).click();
      await until(() => server.writes.length === 2);
      expect(server.writes[1]!.body).toEqual({
        startsAt: "2026-10-16T08:00:00.000Z",
        endsAt: "2026-10-16T09:30:00.000Z",
        allDay: false,
        expectedRecurrence: null,
      });
      expect((await entry(tab, "Item14")).box).toEqual(before);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a refused move goes back and says why, and another event can be moved while the first waits", async () => {
    const server = calendarServer();
    const answer = gate();
    server.control.holdWrites = answer.held;
    server.control.refuse = "Someone else changed this event";
    const { tab, context, errors } = await open(wide, WEEK, server);
    try {
      const { hour } = await grid(tab);
      const before = (await entry(tab, "Item14")).box;
      const other = (await entry(tab, "Item06")).box;
      await drag(tab, "Item14", { x: 0, y: 2 * hour });
      await drag(tab, "Item06", { x: 0, y: hour });
      expect((await entry(tab, "Item14")).box.y).toBeCloseTo(before.y + 2 * hour, 0);
      expect((await entry(tab, "Item06")).box.y).toBeCloseTo(other.y + hour, 0);
      expect(server.writes.map(({ path }) => path.split("/").at(-1))).toEqual(["Item14", "Item06"]);
      answer.release();
      await tab.locator(TOAST).getByText("Someone else changed this event").first().waitFor();
      await tab.waitForFunction(() => !document.querySelector(".k2-tcal [data-carried]"));
      expect((await entry(tab, "Item14")).box).toEqual(before);
      expect((await entry(tab, "Item06")).box).toEqual(other);
      expect(errors).toEqual([]);
    } finally {
      answer.release();
      await context.close();
    }
  }, 60_000);

  test("a deadline keeps its kind: a whole day stays a day, and one with a time keeps its time", async () => {
    const server = calendarServer();
    const { tab, context } = await open(wide, MONTH, server);
    try {
      const width = (await tab.locator('.k2-tcal-week [data-day="2026-10-15"]').boundingBox())!.width;
      await drag(tab, "Item01", { x: width, y: 0 });
      await until(() => server.writes.length === 1);
      expect(server.writes[0]!.body).toEqual({
        deadline: "2026-10-17",
        startsAt: null,
        endsAt: null,
        allDay: false,
        expectedRecurrence: null,
      });
      await drag(tab, "Item12", { x: width, y: 0 });
      await until(() => server.writes.length === 2);
      expect(server.writes[1]!.body).toEqual({
        deadline: "2026-10-16T09:00:00.000Z",
        startsAt: null,
        endsAt: null,
        allDay: false,
        expectedRecurrence: null,
      });
    } finally {
      await context.close();
    }
  }, 60_000);

  test("Alt while letting go copies the entry with its fields and leaves it where it was (#922)", async () => {
    const server = calendarServer();
    const { tab, context, errors } = await open(wide, WEEK, server);
    try {
      const { day } = await grid(tab);
      const before = (await entry(tab, "Item06")).box;
      await drag(tab, "Item06", { x: day, y: 0 }, () => tab.keyboard.down("Alt"));
      await tab.keyboard.up("Alt");
      await until(() => server.writes.length === 1);
      const { method, body } = server.writes[0]!;
      expect(method).toBe("POST");
      expect(body).toMatchObject({
        title: "Team meeting",
        location: "Hall 2",
        startsAt: "2026-10-16T12:00:00.000Z",
        endsAt: "2026-10-16T13:00:00.000Z",
      });
      await tab
        .locator(TOAST)
        .getByText(/copied/i)
        .first()
        .waitFor();
      expect(await tab.locator(TOAST).count()).toBe(1);
      expect((await entry(tab, "Item06")).box).toEqual(before);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("an event of a series stays at its new place while the question is open, and Cancel sends nothing", async () => {
    const server = calendarServer("usual", [series("2026-10-13")]);
    const { tab, context, errors } = await open(wide, WEEK, server);
    try {
      // The first picture is the fixture's; the series comes with the next read, as one that someone else made.
      await changedElsewhere(tab);
      await tab.locator('[data-entry="Weekly"]').first().waitFor();
      const { hour } = await grid(tab);
      const before = (await entry(tab, "Weekly")).box;
      await drag(tab, "Weekly", { x: 0, y: hour });
      const question = tab.getByRole("dialog", { name: "Edit recurring event" });
      await question.waitFor();
      expect((await entry(tab, "Weekly")).box.y).toBeCloseTo(before.y + hour, 0);
      await question.getByRole("button", { name: "Cancel" }).click();
      await question.waitFor({ state: "hidden" });
      expect((await entry(tab, "Weekly")).box).toEqual(before);
      expect(server.writes).toEqual([]);
      // The answer for this and later events splits the series there.
      await drag(tab, "Weekly", { x: 0, y: hour });
      await question.waitFor();
      await question.getByRole("button", { name: /This and future/ }).click();
      await until(() => server.writes.length === 1);
      expect(server.writes[0]).toEqual({
        method: "POST",
        path: "/api/spaces/Space1/items/Weekly/recurrence/split",
        body: {
          recurrenceId: "2026-10-13T13:00:00.000Z",
          startsAt: "2026-10-13T14:00:00.000Z",
          endsAt: "2026-10-13T15:00:00.000Z",
          allDay: false,
          // What the person saw.
          expectedRecurrence: { rrule: "FREQ=WEEKLY;BYDAY=TU", dtstart: "2026-10-13T13:00:00.000Z", exdate: [] },
        },
      });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the menu deletes with Undo: the server hears of it only once Undo has gone", async () => {
    const server = calendarServer();
    const { tab, context, errors } = await open(wide, WEEK, server);
    try {
      const remove = async () => {
        await (await entry(tab, "Item06")).element.click({ button: "right" });
        const menu = tab.getByRole("menu");
        expect(await menu.getByRole("menuitem").allTextContents()).toEqual(["Open", "Open in new tab", "Duplicate", "Delete"]);
        await menu.getByRole("menuitem", { name: "Delete" }).click();
        await tab.locator('[data-entry="Item06"]').first().waitFor({ state: "detached" });
      };
      await remove();
      // The week and the weeks that stand ready beside it hold the event once.
      const undo = () => tab.locator(TOAST).getByRole("button", { name: "Undo" }).click();
      expect(await mostAtOnce(tab, '[data-entry="Item06"]', undo)).toBe(1);
      await entry(tab, "Item06");
      expect(server.writes).toEqual([]);
      await remove();
      // Leaving the calendar does not lose the deletion.
      await tab.getByRole("link", { name: "List", exact: true }).click();
      await until(() => server.writes.length === 1);
      expect(server.writes[0]).toMatchObject({ method: "DELETE", path: "/api/spaces/Space1/items/Item06" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the ring checks a task off without opening it, and a refusal opens it again", async () => {
    const server = calendarServer();
    const { tab, context } = await open(wide, WEEK, server);
    try {
      const ring = tab.locator('.k2-tcal-area [data-front] [data-check="Item01"], .k2-tcal-whole-days [data-check="Item01"]').first();
      await ring.click();
      await until(() => server.writes.length === 1);
      expect(server.writes[0]!.path).toBe("/api/spaces/Space1/items/Item01/completed");
      expect(await tab.locator(CARD).count()).toBe(0);
      await tab.waitForFunction(() => document.querySelector('[data-check="Item01"]')?.getAttribute("aria-checked") === "true");
      server.control.refuse = "This task is blocked";
      await ring.click();
      await tab.locator(TOAST).getByText("This task is blocked").first().waitFor();
      await tab.waitForFunction(() => document.querySelector('[data-check="Item01"]')?.getAttribute("aria-checked") === "true");
    } finally {
      await context.close();
    }
  }, 60_000);
});

describe("the tasks below the day", () => {
  const waiting = (): CalendarTray => ({
    overdue: { items: [], total: 0 },
    undated: { items: [{ ...hugeItems[0]!, id: "Loose1", title: "Call the caterer", completedAt: null, deadline: null }], total: 1 },
  });
  const dropOnDay = async (tab: Page) => {
    const { x, day, top, hour } = await grid(tab);
    const task = (await tab
      .locator(".sp-tray")
      .getByRole("link", { name: /Call the caterer/ })
      .boundingBox())!;
    await tab.mouse.move(task.x + 20, task.y + task.height / 2);
    await tab.mouse.down();
    await tab.mouse.move(x + day / 2, top + 15 * hour, { steps: 8 });
    await tab.mouse.up();
  };

  test("one dragged into free time is planned there", async () => {
    const server = calendarServer();
    server.control.tray = waiting();
    const { tab, context, errors } = await open(wide, "cv=day&cd=2026-10-15", server);
    try {
      await dropOnDay(tab);
      await until(() => server.writes.length === 1);
      const { path, body } = server.writes[0] as { path: string; body: { startsAt: string; endsAt: string; allDay: boolean } };
      expect(path).toBe("/api/spaces/Space1/items/Loose1");
      expect(body.allDay).toBe(false);
      expect(body.startsAt.slice(0, 10)).toBe("2026-10-15");
      expect(Date.parse(body.endsAt) - Date.parse(body.startsAt)).toBe(3_600_000);
      await tab
        .locator(TOAST)
        .getByText(/“Call the caterer” planned/)
        .first()
        .waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("one that someone claimed in the meantime says so, and what to do first (#1701)", async () => {
    const server = calendarServer();
    server.control.tray = waiting();
    const { tab, context } = await open(wide, "cv=day&cd=2026-10-15", server);
    try {
      await tab.locator(".sp-tray").getByText("Call the caterer").first().waitFor();
      server.control.refuse = "Conflict";
      const task = server.control.tray.undated.items[0]!;
      task.claim = {
        id: "44444444-4444-4444-8444-444444444444",
        actor: { kind: "user", id: "22222222-2222-4222-8222-222222222222" },
        displayName: "Kim Example",
        avatarHash: null,
        claimedAt: "2026-10-15T06:48:00.000Z",
      };
      await dropOnDay(tab);
      await tab.locator(TOAST).getByText("“Call the caterer” is claimed. To plan it, release the claim first.").first().waitFor();
      expect(server.writes.length).toBe(1);
    } finally {
      await context.close();
    }
  }, 60_000);
});

describe("creating", () => {
  test("a double click creates at that hour, and a refused one keeps the typed title and says why", async () => {
    const server = calendarServer();
    server.control.refuse = "This Space is full";
    const { tab, context, errors } = await open(wide, WEEK, server);
    try {
      const { x, top, hour, day } = await grid(tab);
      await tab.mouse.dblclick(x + day / 2, top + 17.2 * hour);
      await tab.locator(NEW).waitFor();
      await tab.keyboard.type("Lunch with the team");
      await tab.keyboard.press("Enter");
      await tab.locator(NEW).getByRole("alert").getByText("This Space is full").waitFor();
      expect(await tab.locator(NEW).getByRole("textbox").inputValue()).toBe("Lunch with the team");
      server.control.refuse = undefined;
      await tab.keyboard.press("Enter");
      await tab.locator(NEW).waitFor({ state: "detached" });
      expect(server.writes.length).toBe(2);
      expect(server.writes[1]!.body).toMatchObject({
        title: "Lunch with the team",
        columnId: "Col001",
        startsAt: "2026-10-15T15:00:00.000Z",
        endsAt: "2026-10-15T16:00:00.000Z",
        allDay: false,
      });
      await tab.locator('.k2-tcal-area [data-entry="New2"]').first().waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("an event drawn over the right edge of the week, or upwards, is saved on the days and hours it was drawn on", async () => {
    const server = calendarServer();
    const { tab, context, errors } = await open(wide, WEEK, server);
    try {
      const { x, top, hour, day } = await grid(tab);
      const area = (await tab.locator(".k2-tcal-area").boundingBox())!;
      const title = tab.locator(".k2-tcal-head h2");
      const week = await title.textContent();
      /** Draws in one go: a pointer that rests at the edge turns the page on purpose. */
      const draw = async (from: { x: number; y: number }, to: { x: number; y: number }, name: string) => {
        await tab.mouse.move(from.x, from.y);
        await tab.mouse.down();
        await tab.mouse.move(to.x, to.y, { steps: 5 });
        await tab.mouse.up();
        await tab.locator(NEW).waitFor();
        await tab.keyboard.type(name);
        await tab.keyboard.press("Enter");
        await tab.locator(NEW).waitFor({ state: "detached" });
        await settled(tab);
        expect(await title.textContent()).toBe(week);
      };
      const monday = (await tab.locator('.k2-tcal-heads[data-front] .k2-tcal-whole-day[data-day="2026-10-12"]').boundingBox())!;
      const row = monday.y + monday.height - 5;
      await draw({ x: monday.x + monday.width / 2, y: row }, { x: area.x + area.width + 30, y: row }, "Trade fair");
      // Saturday, from just before five up to just after three
      const saturday = x + 2.5 * day;
      await draw({ x: saturday, y: top + 16.9 * hour }, { x: saturday, y: top + 15.1 * hour }, "Rehearsal");
      expect(server.items.slice(-2).map(({ title, startsAt, endsAt, allDay }) => ({ title, startsAt, endsAt, allDay }))).toEqual([
        { title: "Trade fair", startsAt: "2026-10-11T22:00:00.000Z", endsAt: "2026-10-18T22:00:00.000Z", allDay: true },
        { title: "Rehearsal", startsAt: "2026-10-17T13:00:00.000Z", endsAt: "2026-10-17T15:00:00.000Z", allDay: false },
      ]);
      for (const { id } of server.items.slice(-2)) await entry(tab, id);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("what someone else changes appears in place, and neither a typed title nor a carried event is lost over it", async () => {
    const server = calendarServer();
    const { tab, context, errors } = await open(wide, WEEK, server);
    try {
      const { x, top, hour, day } = await grid(tab);
      const steady = (await entry(tab, "Item06")).box;
      await tab.mouse.dblclick(x + day / 2, top + 17.2 * hour);
      await tab.locator(NEW).waitFor();
      await tab.keyboard.type("Half a ti");
      server.items.find((item) => item.id === "Item14")!.title = "Visit moved by Kim";
      await changedElsewhere(tab);
      await tab.locator(".k2-tcal-area").getByText("Visit moved by Kim").first().waitFor();
      await tab.keyboard.type("tle");
      expect(await tab.locator(NEW).getByRole("textbox").inputValue()).toBe("Half a title");
      expect((await entry(tab, "Item06")).box).toEqual(steady);
      await tab.keyboard.press("Escape");

      await drag(tab, "Item06", { x: 0, y: hour }, async () => {
        server.items.find((item) => item.id === "Item14")!.title = "Moved once more";
        await changedElsewhere(tab);
        await tab.locator(".k2-tcal-area").getByText("Moved once more").first().waitFor();
      });
      await until(() => server.writes.length === 1);
      expect(server.writes[0]!.body).toMatchObject({ startsAt: "2026-10-15T13:00:00.000Z" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a title, a time and a done task that someone else changed show at once, and changed again", async () => {
    const server = calendarServer();
    const { tab, context, errors } = await open(wide, WEEK, server);
    try {
      const { hour } = await grid(tab);
      const before = (await entry(tab, "Item06")).box;
      const item = (id: string) => server.items.find((one) => one.id === id)!;
      const ring = tab.locator('.k2-tcal-area [data-check="Item05"]').first();
      expect(await ring.getAttribute("aria-checked")).toBe("false");
      for (const [title, start, end, done] of [
        ["Supplier visit in hall 3", "14:00", "15:00", true],
        ["Supplier visit Brandt", "12:00", "13:00", false],
      ] as const) {
        item("Item14").title = title;
        item("Item06").startsAt = `2026-10-15T${start}:00Z`;
        item("Item06").endsAt = `2026-10-15T${end}:00Z`;
        item("Item05").completedAt = done ? "2026-10-15T07:00:00.000Z" : null;
        await changedElsewhere(tab);
        await tab.locator('.k2-tcal-area [data-entry="Item14"]').filter({ hasText: title }).first().waitFor();
        await tab.locator(`.k2-tcal-area [data-check="Item05"][aria-checked="${done}"]`).first().waitFor();
        expect((await entry(tab, "Item06")).box.y).toBeCloseTo(before.y + (done ? 2 * hour : 0), 0);
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("More details opens the full form with the typed title and the times", async () => {
    const server = calendarServer();
    const { tab, context } = await open(wide, WEEK, server);
    try {
      const { x, top, hour, day } = await grid(tab);
      await tab.mouse.dblclick(x + day / 2, top + 17.2 * hour);
      await tab.locator(NEW).waitFor();
      await tab.keyboard.type("Plan the stand");
      await tab.locator(NEW).getByRole("button", { name: "More details" }).click();
      const form = tab.getByRole("dialog");
      const start = form.getByRole("group", { name: "Start" }).first();
      await start.waitFor();
      expect(await form.getByRole("textbox", { name: "Title" }).inputValue()).toBe("Plan the stand");
      expect(await start.getByRole("textbox").first().inputValue()).toBe("10/15/2026");
      expect(server.writes).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("someone who may only read creates, moves and deletes nothing, and sees no entry of the menu for it", async () => {
    const server = calendarServer();
    const { tab, context, errors } = await open(wide, `${WEEK}&reader=1`, server);
    try {
      const { x, top, hour, day } = await grid(tab);
      const before = (await entry(tab, "Item14")).box;
      await drag(tab, "Item14", { x: 0, y: 2 * hour });
      expect((await entry(tab, "Item14")).box).toEqual(before);
      await tab.mouse.dblclick(x + day / 2, top + 17.2 * hour);
      await settled(tab);
      expect(await tab.locator(NEW).count()).toBe(0);
      await (await entry(tab, "Item14")).element.click({ button: "right" });
      expect(await tab.getByRole("menuitem").allTextContents()).toEqual(["Open", "Open in new tab"]);
      expect(server.writes).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});

/** Every title the calendar shows from now on, one after the other. */
const titlesFrom = async (tab: Page) => {
  await tab.evaluate(() => {
    const head = document.querySelector(".k2-tcal-head")!;
    const read = () => head.querySelector("h2")?.textContent ?? "";
    const seen = [read()];
    new MutationObserver(() => read() !== seen.at(-1) && seen.push(read())).observe(head, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    Object.assign(window, { titlesSeen: seen });
  });
  return () => tab.evaluate(() => (window as unknown as { titlesSeen: string[] }).titlesSeen);
};

describe("where it stands", () => {
  test("a step, a date and the first day are in the address; Back, Forward and a reload return to them (#1177)", async () => {
    const { tab, context, errors } = await open(wide, WEEK);
    try {
      const step = () => tab.locator(STEP).textContent();
      await tab.getByRole("radio", { name: "Month" }).click();
      await tab.waitForURL(/cv=month/);
      await tab.getByRole("button", { name: "Next month" }).click();
      await tab.waitForURL(/cd=2026-11/);
      const title = await tab.locator(".k2-tcal-head h2").textContent();
      expect(title).toContain("November 2026");
      await tab.goBack();
      await tab.waitForURL(/cv=week/);
      await settled(tab);
      expect(await step()).toContain("Week");
      await tab.goForward();
      await tab.waitForURL(/cv=month/);
      await settled(tab);
      expect(await tab.locator(".k2-tcal-head h2").textContent()).toBe(title);
      // Once more to the very same places
      for (let time = 0; time < 2; time++) {
        await tab.goBack();
        await tab.waitForURL(/cv=week/);
        await settled(tab);
        expect(await step()).toContain("Week");
        await tab.goForward();
        await tab.waitForURL(/cv=month/);
        await settled(tab);
        expect(await tab.locator(".k2-tcal-head h2").textContent()).toBe(title);
      }
      await tab.reload();
      await tab.waitForSelector('body[data-ready="true"]');
      await settled(tab);
      expect(await tab.locator(".k2-tcal-head h2").textContent()).toBe(title);
      expect(await step()).toContain("Month");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a place the calendar told the page never pulls it back while the person goes on, also when another filter arrives", async () => {
    const server = calendarServer();
    const { tab, context, errors } = await open(wide, WEEK, server);
    try {
      await until(() => server.reads.length > 0);
      await settled(tab);
      const titles = await titlesFrom(tab);
      const next = tab.getByRole("button", { name: "Next week" });
      const answer = gate();
      for (const [week, date] of ["2026-10-22", "2026-10-29", "2026-11-05", "2026-11-12", "2026-11-19", "2026-11-26"].entries()) {
        await next.click();
        // The address has just taken over the place, and the next step follows at once.
        await tab.waitForURL((url) => url.searchParams.get("cd") === date);
        if (week === 2) {
          server.control.holdReads = answer.held;
          await tab.locator(".sp-cal-line").getByRole("button", { name: "Filter" }).click();
          await tab.getByRole("menuitem", { name: "Kind" }).click();
          await tab.getByRole("option", { name: "Events", exact: true }).click();
          await tab.keyboard.press("Escape");
        }
        if (week === 4) answer.release();
      }
      await tab.locator("html[data-nav-pending]").waitFor({ state: "detached" });
      await settled(tab);
      const seen = await titles();
      expect(seen.at(-1)).toContain("November 23");
      expect(new Set(seen).size).toBe(seen.length);
      expect(new URL(tab.url()).searchParams.get("cd")).toBe("2026-11-26");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the picture never waits: days that are on their way say so, failed ones offer Retry, and a click counts meanwhile", async () => {
    const server = calendarServer("usual", [
      {
        ...calendarServer().items.find((item) => item.id === "Item06")!,
        id: "Later1",
        startsAt: "2027-02-10T09:00:00Z",
        endsAt: "2027-02-10T10:00:00Z",
      },
    ]);
    const { tab, context, errors } = await open(wide, WEEK, server);
    try {
      await until(() => server.reads.length > 0);
      await settled(tab);
      const answer = gate();
      server.control.holdReads = answer.held;
      for (let week = 0; week < 17; week++) await tab.getByRole("button", { name: "Next week" }).click();
      const head = tab.locator(".k2-tcal-head");
      await head.getByText("February 8–14, 2027").waitFor();
      await head.getByText(/loading/).waitFor();
      expect(
        await tab
          .locator(".sp-cal-line")
          .getByText(/entries|Nothing/)
          .count(),
      ).toBe(0);
      server.control.failing = true;
      answer.release();
      await head.getByRole("button", { name: "Retry" }).waitFor();
      server.control.failing = false;
      await head.getByRole("button", { name: "Retry" }).click();
      await tab.locator('[data-entry="Later1"]').first().waitFor();
      await (await entry(tab, "Later1")).element.click();
      await tab.locator(CARD).getByText("Team meeting").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("sixty quick steps ask the server for the last picture, not for sixty (#1085)", async () => {
    const server = calendarServer();
    const { tab, context } = await open(wide, WEEK, server);
    try {
      await until(() => server.reads.length > 0);
      await settled(tab);
      const before = server.reads.length;
      const next = tab.getByRole("button", { name: "Next week" });
      await next.evaluate((button: HTMLButtonElement) => {
        for (let week = 0; week < 60; week++) button.click();
      });
      await tab.locator(".k2-tcal-head").getByText("2027").first().waitFor();
      await until(() => server.reads.length > before);
      await settled(tab);
      expect(server.reads.length - before).toBeLessThanOrEqual(3);
      expect(new URL(tab.url()).searchParams.get("cd")! > "2027-11-01").toBe(true);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the page's keys work without the focus in the calendar: Go to, a new event, a new task and the help", async () => {
    const { tab, context, errors } = await open(wide, WEEK);
    try {
      await settled(tab);
      await tab.keyboard.press("g");
      const goTo = tab.getByRole("dialog", { name: "Go to" });
      await goTo.getByRole("textbox").fill("3/15/2027");
      await goTo.getByText("Monday, March 15, 2027").waitFor();
      await tab.keyboard.press("Enter");
      await tab.locator(".k2-tcal-head").getByText("March 15–21, 2027").waitFor();
      await tab.waitForURL(/cd=2027-03-15/);
      for (const [key, kind] of [
        ["n", "Event"],
        ["Shift+N", "Task"],
      ] as const) {
        await tab.keyboard.press(key);
        expect(await tab.locator(NEW).getByRole("radio", { name: kind }).getAttribute("aria-checked")).toBe("true");
        // A letter belongs to the title now, not to the page.
        await tab.keyboard.type("go");
        expect(await tab.locator(NEW).getByRole("textbox").inputValue()).toBe("go");
        await tab.keyboard.press("Escape");
        await tab.locator(NEW).waitFor({ state: "detached" });
      }
      await tab.keyboard.press("Shift+/");
      const help = tab.getByRole("dialog", { name: "Keyboard shortcuts" });
      for (const name of ["Today", "Go to", "New event", "New task", "Zoom in"]) await help.getByText(name, { exact: true }).waitFor();
      await tab.keyboard.press("Escape");
      await help.waitFor({ state: "hidden" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a filter that leaves nothing says so and is cleared from there; the picture stays", async () => {
    const server = calendarServer();
    server.control.keeps = (_item, href) => !href.searchParams.has("ctype");
    const { tab, context, errors } = await open(wide, `${WEEK}&cf=2026-10-12`, server);
    try {
      const line = tab.locator(".sp-cal-line");
      await line.getByText("15 entries").waitFor();
      const head = await tab.locator(".k2-tcal-head").boundingBox();
      await line.getByRole("button", { name: "Filter" }).click();
      await tab.getByRole("menuitem", { name: "Kind" }).click();
      await tab.getByRole("option", { name: "Events", exact: true }).click();
      await tab.keyboard.press("Escape");
      await line.getByText("Nothing here with this filter").waitFor();
      expect(new URL(tab.url()).searchParams.get("cd")).toBe("2026-10-15");
      expect(await tab.locator(".k2-tcal-head").boundingBox()).toEqual(head);
      await line.getByRole("button", { name: "Clear filter" }).click();
      await line.getByText("15 entries").waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("Open in the small card opens the details beside the calendar, which keeps the week, the hour and the entry in view", async () => {
    const { tab, context, errors } = await open(wide, WEEK);
    try {
      const { element, box } = await entry(tab, "Item14");
      await element.click();
      await tab.locator(CARD).getByRole("link", { name: "Open" }).click();
      await tab.waitForURL(/item=Item14/);
      await tab.locator('[data-entry="Item14"][data-open]').first().waitFor();
      const narrow = await entry(tab, "Item14");
      expect(narrow.box.y).toBeCloseTo(box.y, 0);
      // the title gets shorter beside the details
      expect(await tab.locator(".k2-tcal-head h2").textContent()).toMatch(/Oct(ober)? 12/);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});

describe("every step", () => {
  for (const step of ["day", "week", "2weeks", "3weeks", "4weeks", "month", "list"])
    test(`${step}: an event opens and Back closes it; what comes next is there again after a reload`, async () => {
      const { tab, context, errors } = await open(wide, `cv=${step}&cd=2026-10-15`);
      try {
        const title = () => tab.locator(".k2-tcal-head h2").textContent();
        // A day of the month has room for three entries only.
        const id = step === "month" ? "Item14" : "Item06";
        await (await entry(tab, id)).element.click();
        await tab.locator(CARD).getByRole("link", { name: "Open" }).click();
        await tab.waitForURL((url) => url.searchParams.get("item") === id);
        await tab.goBack();
        await tab.waitForURL((url) => !url.searchParams.has("item") && url.searchParams.get("cv") === step);
        await entry(tab, id);
        if (step !== "list") {
          // The list has no pages: it goes on below, and begins today again.
          const first = tab.url();
          await tab.keyboard.press("j");
          await tab.waitForURL((url) => url.href !== first);
          await settled(tab);
        }
        const [address, next] = [tab.url(), await title()];
        await tab.reload();
        await tab.waitForSelector('body[data-ready="true"]');
        await settled(tab);
        expect(await title()).toBe(next);
        expect(tab.url()).toBe(address);
        if (step === "list") await entry(tab, id);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const order of ["zoom, then Today", "Today, then zoom"])
    test(`${order}, without a pause: a reload shows the same days`, async () => {
      // Today is October 15, one week before.
      const { tab, context, errors } = await open(wide, "cv=week&cd=2026-10-22");
      try {
        await settled(tab);
        const area = (await tab.locator(".k2-tcal-area").boundingBox())!;
        const zoom = () =>
          tab.evaluate(
            ({ x, y }) => {
              for (let step = 0; step < 12; step++)
                document
                  .elementFromPoint(x, y)
                  ?.dispatchEvent(
                    new WheelEvent("wheel", { ctrlKey: true, deltaY: 40, clientX: x, clientY: y, bubbles: true, cancelable: true }),
                  );
            },
            { x: area.x + area.width / 2, y: area.y + area.height / 2 },
          );
        const today = () => tab.keyboard.press("h");
        for (const act of order.startsWith("zoom") ? [zoom, today] : [today, zoom]) await act();
        await tab.waitForTimeout(1500); // real clock: the zoom and the glide end, and the calendar names its place
        const picture = async () => ({
          title: await tab.locator(".k2-tcal-head h2").textContent(),
          step: await tab.locator(STEP).textContent(),
          days: await tab.locator(".k2-tcal-area [data-day]").evaluateAll(
            (all, { left, right, top, bottom }) => {
              const seen = all.filter((day) => {
                const { x, y, width, height } = day.getBoundingClientRect();
                const [middle, center] = [x + width / 2, y + height / 2];
                return middle > left && middle < right && center > top && center < bottom;
              });
              return [...new Set(seen.map((day) => day.getAttribute("data-day")!))].sort();
            },
            { left: area.x, right: area.x + area.width, top: area.y, bottom: area.y + area.height },
          ),
        });
        const before = await picture();
        expect(before.days).toContain("2026-10-15");
        await tab.reload();
        await tab.waitForSelector('body[data-ready="true"]');
        await settled(tab);
        expect(await picture()).toEqual(before);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const wait of [50, 500, 5000])
    test(`year: with answers after ${wait} ms it asks once for the year and once for each beside it`, async () => {
      const server = calendarServer();
      server.control.answerAfter = wait;
      const { tab, context, errors } = await open(wide, "cv=year&cd=2026-10-15", server);
      try {
        // A year in Berlin begins in the last hour of the one before.
        const asked = () => server.reads.map(({ from }) => Number(from.slice(0, 4)) + 1).sort();
        await until(() => server.reads.length >= 3);
        await tab.waitForTimeout(wait + 1500); // real clock: a loop would go on asking
        expect(asked()).toEqual([2025, 2026, 2027]);
        await tab.getByRole("button", { name: "Next year" }).click();
        await tab.locator(".k2-tcal-head").getByText("2027").waitFor();
        await tab.waitForTimeout(wait + 1500); // real clock: a loop would go on asking
        expect(asked()).toEqual([2025, 2026, 2027, 2028]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
});

test("390: a small month stands above the chosen day, whose entries open their card and their details", async () => {
  const server = calendarServer();
  const { tab, context, errors } = await open(phone, MONTH, server);
  try {
    await settled(tab);
    expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
    await tab.locator('[data-day="2026-10-15"]').filter({ visible: true }).first().tap();
    const day = tab.getByRole("region", { name: "Thursday, October 15" });
    await day.getByText("Team meeting").tap();
    await tab.locator(CARD).getByText("Hall 2").waitFor();
    await tab.locator(CARD).getByRole("link", { name: "Open" }).tap();
    await tab.waitForURL(/item=Item06/);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("the year stands from the server, marks the days with entries, and a day opens its month", async () => {
  const { tab, context, errors } = await open(wide, "cv=year&cd=2026-10-15");
  try {
    await settled(tab);
    expect(await tab.locator(STEP).textContent()).toContain("Year");
    expect(await tab.locator(".k2-tcal-head h2").textContent()).toContain("2026");
    await tab.locator('[data-day="2026-10-15"]').filter({ visible: true }).first().click();
    await tab.waitForURL(/cv=month/);
    await tab.locator(".k2-tcal-head").getByText("October 2026").waitFor();
    await tab.locator('.k2-tcal-area [data-day="2026-10-15"]').getByText("Order pallet wrap for hall 1").waitFor();
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("the list shows what comes next, and opens a day; Back returns to it", async () => {
  const { tab, context, errors } = await open(wide, "cv=list&cd=2026-10-15");
  try {
    await settled(tab);
    const day = tab.getByRole("button", { name: /^Thursday, October 22/ });
    await day.waitFor();
    await tab.locator(".k2-tcal-area").getByText("Inventory days").waitFor();
    await day.click();
    await tab.waitForURL(/cv=day/);
    await tab.waitForURL(/cd=2026-10-22/);
    await tab.goBack();
    await tab.waitForURL(/cv=list/);
    await day.waitFor();
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);
