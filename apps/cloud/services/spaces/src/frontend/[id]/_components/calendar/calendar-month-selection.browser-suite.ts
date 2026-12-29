import { describe, expect, test } from "bun:test";
import { browserName } from "../../../../../../../../../packages/ui/test/browser";
import {
  at,
  base,
  box,
  cellBox,
  chooseView,
  clickDay,
  created,
  day,
  desktop,
  dialogWhen,
  dispatcher,
  dragDays,
  emptyPoint,
  focusedDay,
  menuEntries,
  newBlankEvent,
  open,
  openPopover,
  patched,
  popoverState,
  quickCreateWhen,
  sample,
  selectedDays,
  settle,
  shoot,
  viewRequests,
  waitFor,
} from "./calendar-month.browser-fixture";

// Selecting and creating: clicks, keys, drags and the day's menu.
describe(`Spaces month view in ${browserName}`, () => {
  test("desktop: a click selects a day without navigating and shows the quick create quietly; the grid keeps the keys", async () => {
    const page = await open(desktop);
    try {
      viewRequests.length = 0;
      const url = page.url();
      await clickDay(page, "2026-10-16");
      expect(await selectedDays(page)).toEqual(["2026-10-16"]);
      expect(page.url()).toBe(url);
      expect(await focusedDay(page)).toBe("2026-10-16");
      // The quick create shows beside the day, but the focus stays in the grid.
      await page.locator(openPopover).waitFor();
      expect(await popoverState(page)).toEqual({ kind: "create", quiet: true });
      expect(await quickCreateWhen(page)).toBe("Fri, Oct 16");
      await shoot(page, "quiet-quick-create-en");

      // The arrows move the selection, and the quiet quick create follows it.
      await page.keyboard.press("ArrowRight");
      expect(await selectedDays(page)).toEqual(["2026-10-17"]);
      await page.keyboard.press("ArrowDown");
      expect(await selectedDays(page)).toEqual(["2026-10-24"]);
      expect(await quickCreateWhen(page)).toBe("Sat, Oct 24");
      await page.keyboard.press("Shift+ArrowLeft");
      await page.keyboard.press("Shift+ArrowLeft");
      expect(await selectedDays(page)).toEqual(["2026-10-22", "2026-10-23", "2026-10-24"]);
      expect(await quickCreateWhen(page)).toBe("Thu, Oct 22 – Sat, Oct 24 · all day");
      expect(await focusedDay(page)).toBe("2026-10-22");
      // Shift and a click extend the selection from where it started.
      await clickDay(page, "2026-10-26", { modifiers: "Shift" });
      expect(await selectedDays(page)).toEqual(["2026-10-24", "2026-10-25", "2026-10-26"]);
      await settle(page);
      expect(viewRequests).toEqual([]);
      await page.waitForURL(/cd=2026-10-24/);

      // Escape closes the quick create first, then clears the selection.
      await page.keyboard.press("Escape");
      expect(await popoverState(page)).toBeNull();
      expect(await selectedDays(page)).toEqual(["2026-10-24", "2026-10-25", "2026-10-26"]);
      await page.keyboard.press("Escape");
      expect(await selectedDays(page)).toEqual([]);

      // Enter opens the quick create with the focus in its title.
      await clickDay(page, "2026-10-13");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Enter");
      await page.locator(openPopover).waitFor();
      expect(await popoverState(page)).toEqual({ kind: "create", quiet: false });
      expect(await focusedDay(page)).toBe("INPUT");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));
      expect(await focusedDay(page)).toBe("2026-10-13");

      // New event in the page head opens its menu; Blank event creates on the same day, in the full dialog.
      await newBlankEvent(page);
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      expect(await dialogWhen(dialog)).toMatch(/Oct 13|2026-10-13|10\/13\/2026/);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });

      // While the quick create waits after a click, Space still lists the day, and typing starts the title, N included.
      const popoverKind = (kind: string) =>
        page.waitForFunction(
          (expected) => document.querySelector<HTMLElement>(".k2b-calendar-popover:popover-open")?.dataset.kind === expected,
          kind,
        );
      await clickDay(page, "2026-10-16");
      await popoverKind("create");
      await page.keyboard.press(" ");
      await popoverKind("day");
      expect(await page.locator(`${openPopover} .k2b-calendar-day-list__title`).innerText()).toBe("Friday, October 16, 2026");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));
      await clickDay(page, "2026-10-21");
      await popoverKind("create");
      await page.keyboard.type("new booth sign");
      expect(
        await page
          .locator(openPopover)
          .getByRole("textbox", { name: /^(Title|Titel)$/ })
          .inputValue(),
      ).toBe("new booth sign");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));

      // The selection stays with the month: after the week view and back, New event creates on the shown date.
      expect(await selectedDays(page)).toEqual(["2026-10-21"]);
      await chooseView(page, "Week");
      // The week opens at the week of the selected day, and the URL follows the first day it shows a moment later,
      // so the switch's own cd=2026-10-21 lasts only until then and is no state to wait for.
      await page.waitForURL(/cv=week&cd=2026-10-19/);
      // The week view's arrows go from week start to week start; the URL follows the first day it shows.
      for (const date of ["2026-10-26", "2026-11-02"]) {
        await page.locator('.k2b-calendar-header__nav-button[aria-label="Next"]').click();
        await page.waitForURL(new RegExp(`cd=${date}`));
      }
      await chooseView(page, "Month");
      // The month keeps the day the week showed first, so New event creates there instead of on the 1st.
      await page.waitForURL(/cv=month&cd=2026-11-02/);
      await page.locator(day("2026-11-02")).waitFor();
      expect(await selectedDays(page)).toEqual([]);
      await newBlankEvent(page);
      await dialog.waitFor();
      expect(await dialogWhen(dialog)).toMatch(/Nov 2\b|2026-11-02|11\/2\/2026/);
      expect(await dialogWhen(dialog)).not.toMatch(/Oct 21|2026-10-21|10\/21\/2026/);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("the first week keeps both grid lines and the detailed form inherits month times", async () => {
    const page = await open(desktop);
    try {
      const firstWeek = page.locator('.k2b-calendar-month__day[data-month-top="true"]');
      const lines = await firstWeek.evaluateAll((days) => days.map((day) => getComputedStyle(day).boxShadow));
      expect(lines.length).toBeGreaterThanOrEqual(7);
      for (const shadow of lines) expect(shadow.match(/inset/g)).toHaveLength(2);
      await clickDay(page, "2026-10-14");
      const quick = page.locator(openPopover);
      await quick.getByLabel("Start time", { exact: true }).fill("07:15");
      await quick.getByLabel("End", { exact: true }).fill("08:45");
      await quick.getByRole("button", { name: "With details" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      const values = await dialogWhen(dialog);
      expect(values).toContain("07:15");
      expect(values).toContain("08:45");
    } finally {
      await page.context().close();
    }
  }, 30_000);

  test("desktop: typing or Tab moves into the quiet quick create, Enter there saves, and a click elsewhere closes it", async () => {
    const page = await open(desktop);
    try {
      created.length = 0;
      await clickDay(page, "2026-10-14");
      await page.locator(openPopover).waitFor();
      expect(await focusedDay(page)).toBe("2026-10-14");
      await page.keyboard.type("Stand rehearsal");
      expect(await focusedDay(page)).toBe("INPUT");
      expect(
        await page
          .locator(openPopover)
          .getByRole("textbox", { name: /^(Title|Titel)$/ })
          .inputValue(),
      ).toBe("Stand rehearsal");
      expect(await popoverState(page)).toEqual({ kind: "create", quiet: false });
      const popover = page.locator(openPopover);
      const start = popover.getByLabel("Start time", { exact: true });
      const end = popover.getByLabel("End", { exact: true });
      await start.fill("14:15");
      await end.focus();
      await popover.getByRole("button", { name: "Create", exact: true }).click();
      await popover.getByText("End time must be after start time").waitFor();
      expect(created).toHaveLength(0);
      await end.fill("15:45");
      await end.press("Enter");
      await waitFor(() => created.length === 1, "the create request");
      expect(created[0]).toMatchObject({
        title: "Stand rehearsal",
        allDay: false,
        startsAt: at(10, 14, "14:15"),
        endsAt: at(10, 14, "15:45"),
      });
      await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));
      expect(await focusedDay(page)).toBe("2026-10-14");

      await clickDay(page, "2026-10-21");
      await page.locator(openPopover).waitFor();
      await page.keyboard.press("Tab");
      expect(await focusedDay(page)).toBe("INPUT");
      // A click on another day closes it and selects that day instead.
      await clickDay(page, "2026-10-27");
      expect(await selectedDays(page)).toEqual(["2026-10-27"]);
      expect(await quickCreateWhen(page)).toBe("Tue, Oct 27");
      // A click outside the grid closes it and leaves the focus where the click put it.
      await page.locator(".k2b-calendar-month__weekday").nth(2).click();
      await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));
      expect(created).toHaveLength(1);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("desktop: with the page's shortcut keys on, the first letter typed at a selected day starts the quick create's title", async () => {
    const page = await open(desktop);
    try {
      await page.addScriptTag({ content: dispatcher });
      // A day with room below its entries: on a crowded day that place is its "+N", which lists the day.
      await clickDay(page, "2026-10-16");
      await page.locator(openPopover).waitFor();
      const when = await quickCreateWhen(page);
      // Shift+N is New task with a deadline, but here it is the first letter of a title.
      await page.keyboard.press("Shift+N");
      await page.keyboard.type("achbereitung");
      expect(
        await page
          .locator(openPopover)
          .getByRole("textbox", { name: /^(Title|Titel)$/ })
          .inputValue(),
      ).toBe("Nachbereitung");
      expect(await quickCreateWhen(page)).toBe(when);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));
      // J is Next; at a selected day it starts a title as well.
      await clickDay(page, "2026-10-21");
      await page.locator(openPopover).waitFor();
      await page.keyboard.type("jour fixe");
      expect(
        await page
          .locator(openPopover)
          .getByRole("textbox", { name: /^(Title|Titel)$/ })
          .inputValue(),
      ).toBe("jour fixe");
      // Once the quick create closed, J pages again.
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));
      await page.keyboard.press("j");
      await page.waitForFunction(() => document.querySelector(".k2b-calendar-header__title > span")?.textContent?.startsWith("November"));
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("desktop: a drag selects a range, the quick create opens at it with the focus, Escape cancels, and Enter saves one all-day event", async () => {
    const page = await open(desktop);
    try {
      created.length = 0;
      await dragDays(page, "2026-10-19", "2026-10-21");
      expect(await selectedDays(page)).toEqual(["2026-10-19", "2026-10-20", "2026-10-21"]);
      await page.locator(openPopover).waitFor();
      // At the day where the drag ended, below it or above it.
      const popover = await box(page, openPopover);
      const end = await cellBox(page, "2026-10-21");
      const besideEnd = Math.abs(popover.y - end.bottom) <= 8 || Math.abs(popover.y + popover.height - end.top) <= 8;
      expect({ besideEnd, overlapsHorizontally: popover.x < end.right && popover.x + popover.width > end.left }).toEqual({
        besideEnd: true,
        overlapsHorizontally: true,
      });
      expect(await focusedDay(page)).toBe("INPUT");
      expect(await page.locator(openPopover).getAttribute("aria-label")).toBe("New entry");
      expect(await page.locator(`${openPopover} [role='radio'][aria-checked='true']`).innerText()).toBe("All day");
      expect(await quickCreateWhen(page)).toBe("Mon, Oct 19 – Wed, Oct 21 · all day");
      await shoot(page, "quick-create-en");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));
      expect(await selectedDays(page)).toEqual(["2026-10-19", "2026-10-20", "2026-10-21"]);
      expect(created).toEqual([]);

      await dragDays(page, "2026-10-26", "2026-10-28");
      await page.locator(openPopover).waitFor();
      await page.keyboard.type("Booth crew briefing");
      await page.keyboard.press("Enter");
      await waitFor(() => created.length === 1, "the create request");
      expect(created[0]).toMatchObject({
        title: "Booth crew briefing",
        allDay: true,
        startsAt: at(10, 26, "00:00"),
        endsAt: at(10, 29, "00:00"),
        columnId: "Col001",
      });
      await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("desktop: dragging a deadline to another day keeps an all-day deadline a date and a timed one its time", async () => {
    const items = [
      ...sample,
      { ...base, id: "Label1", title: "Print the labels", deadline: "2026-10-21", deadlineAllDay: true, columnId: "Col001" },
    ];
    // Each move starts on a page of its own: the refresh after a move redraws the chips, and a drag that starts
    // during that redraw grabs a chip that is being replaced.
    const drag = async (itemId: string, to: string) => {
      const page = await open(desktop, { items });
      try {
        patched.length = 0;
        await page.locator(`[data-space-item-id="${itemId}"]`).first().waitFor();
        const chip = await box(page, `[data-space-item-id="${itemId}"]`);
        // Within the same week row, away from the edges where the month scrolls while dragging.
        const end = await emptyPoint(page, to);
        await page.mouse.move(chip.x + chip.width / 2, chip.y + chip.height / 2);
        await page.mouse.down();
        await page.mouse.move(chip.x + chip.width / 2 + 12, chip.y + chip.height / 2, { steps: 2 });
        await page.mouse.move(end.x, end.y, { steps: 6 });
        await page.mouse.up();
        await waitFor(() => patched.length === 1, `the move of ${itemId}`);
        return patched[0];
      } finally {
        await page.context().close();
      }
    };
    expect(await drag("Label1", "2026-10-22")).toEqual({
      itemId: "Label1",
      body: { deadline: "2026-10-22", startsAt: null, endsAt: null, allDay: false },
    });
    expect(await drag("Recap1", "2026-10-24")).toEqual({
      itemId: "Recap1",
      body: { deadline: at(10, 24, "17:00"), startsAt: null, endsAt: null, allDay: false },
    });
  }, 60_000);

  test("desktop: a right-click opens the day's menu; it keeps a selection it lands in, creates through the quick create, and opens the day", async () => {
    const page = await open(desktop);
    try {
      created.length = 0;
      await clickDay(page, "2026-10-19");
      await clickDay(page, "2026-10-21", { modifiers: "Shift" });
      await clickDay(page, "2026-10-20", { button: "right" });
      const menu = page.locator(".k2b-context-menu[role='menu']");
      await menu.waitFor();
      // The menu heads its entries with the days; the label shows in small capitals.
      expect((await menu.innerText()).toLowerCase()).toContain("oct 19 – oct 21 · 3 days");
      expect(await menuEntries(page)).toEqual([
        "New event",
        "New all-day event",
        "New task with deadline",
        "Open day",
        "Open week",
        "Clear selection",
      ]);
      expect(await selectedDays(page)).toEqual(["2026-10-19", "2026-10-20", "2026-10-21"]);
      // New event over several days creates one all-day event, as N and a drag do.
      await menu.getByRole("menuitem", { name: "New event", exact: true }).click();
      await page.locator(openPopover).waitFor();
      expect(await page.locator(`${openPopover} [role='radio'][aria-checked='true']`).innerText()).toBe("All day");
      expect(await quickCreateWhen(page)).toBe("Mon, Oct 19 – Wed, Oct 21 · all day");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));
      await clickDay(page, "2026-10-20", { button: "right" });
      await menu.waitFor();
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });

      // Outside the selection, the menu selects the day it opened on.
      await clickDay(page, "2026-10-14", { button: "right" });
      await menu.waitFor();
      expect(await selectedDays(page)).toEqual(["2026-10-14"]);
      expect(await menuEntries(page)).toEqual(["New event", "New all-day event", "New task with deadline", "Open day", "Open week"]);
      await shoot(page, "context-menu-en");
      await menu.getByRole("menuitem", { name: "New task with deadline" }).click();
      await page.locator(openPopover).waitFor();
      expect(await page.locator(`${openPopover} [role='radio'][aria-checked='true']`).innerText()).toBe("Task");
      expect(await quickCreateWhen(page)).toBe("due Wed, Oct 14");
      const buttons = await page
        .locator(`${openPopover} .sp-qc-foot button`)
        .evaluateAll((nodes) => nodes.map((button) => button.getBoundingClientRect().top));
      expect(Math.max(...buttons) - Math.min(...buttons)).toBeLessThanOrEqual(1);
      // The save answers only after the person moved on to another day: its late close leaves the focus there.
      const held = Promise.withResolvers<void>();
      let saving = false;
      await page.route("**/api/spaces/Space1/items", async (route) => {
        if (route.request().method() === "POST") {
          saving = true;
          await held.promise;
        }
        await route.continue();
      });
      await page.keyboard.type("Print the price list");
      await page.keyboard.press("Enter");
      await waitFor(() => saving, "the held create request");
      await page.locator(day("2026-10-27")).focus();
      held.resolve();
      await waitFor(() => created.length === 1, "the create request");
      expect(created[0]).toMatchObject({ title: "Print the price list", deadline: "2026-10-14" });
      expect(created[0]!.startsAt).toBeUndefined();
      await page.waitForFunction(() => !document.querySelector(".k2b-calendar-popover:popover-open"));
      expect(await focusedDay(page)).toBe("2026-10-27");

      // The keyboard opens the same menu at the focused day; Escape gives the day the focus back, where the arrows go on.
      await page.keyboard.press("Shift+F10");
      await menu.waitFor();
      expect(await selectedDays(page)).toEqual(["2026-10-27"]);
      const opened = await box(page, ".k2b-context-menu[role='menu']");
      const cell = await cellBox(page, "2026-10-27");
      expect(opened.x >= cell.left && opened.x <= cell.right).toBe(true);
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
      expect(await focusedDay(page)).toBe("2026-10-27");
      await page.keyboard.press("ArrowRight");
      expect(await selectedDays(page)).toEqual(["2026-10-28"]);
      // Open day goes to the day view.
      await page.keyboard.press("Shift+F10");
      await menu.waitFor();
      await menu.getByRole("menuitem", { name: "Open day" }).click();
      await page.waitForURL(/cv=day&cd=2026-10-28/);
    } finally {
      await page.context().close();
    }
  }, 60_000);
});
