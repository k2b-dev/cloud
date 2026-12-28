import { describe, expect, test } from "bun:test";
import { browserName, settled } from "../../../../../../../../../packages/ui/test/browser";
import {
  addFilter,
  alignedFirst,
  at,
  barControls,
  bars,
  base,
  blockRequests,
  box,
  COUNT,
  cellBox,
  day,
  dayOverflow,
  desktop,
  drawsMore,
  drawsNoMore,
  event,
  filterBar,
  filterBarLines,
  focusedDay,
  gridShape,
  hints,
  isOpen,
  monthHref,
  open,
  openPopover,
  overflowing,
  periodTitle,
  phone,
  popoverState,
  sample,
  settle,
  shoot,
  steer,
  viewRequests,
  waitFor,
} from "./calendar-month.browser-fixture";

// What stands where: bars, "+N", the first picture, and the filter bar.
describe(`Spaces month view in ${browserName}`, () => {
  test("desktop: the filters and the count stand in the calendar's own row under the head, and month navigation leaves them in place", async () => {
    const page = await open(desktop);
    try {
      // The calendar is its own header and its body, and the filter bar stands in that header (design review 26.11.):
      // the page head has two rows, the views and then the days with Today, the filters, the count and the colour.
      const parts = await page.evaluate(() =>
        Array.from(document.querySelector(".k2b-content-calendar")!.children, (child) => child.className.split(" ")[0]),
      );
      expect(parts).toEqual(["k2b-calendar-header", "k2b-calendar-body"]);
      expect(await page.locator('.k2b-calendar-header [data-k2-part="FilterBar"]').count()).toBe(1);
      const bar = await box(page, '[data-k2-part="FilterBar"]');
      const header = await box(page, ".k2b-calendar-header");
      expect(bar.y).toBeGreaterThanOrEqual(header.y);
      expect(bar.y + bar.height).toBeLessThanOrEqual(header.y + header.height);
      expect(bar.height).toBeLessThanOrEqual(56);
      expect(await page.locator('[data-slot="end"] > span:first-child').textContent()).toBe("13 entries");
      // A filter stands in the bar as a statement; the bar keeps its one row.
      await addFilter(page).click();
      await page.getByRole("menuitem", { name: "Priority" }).click();
      await page.getByRole("option", { name: "High", exact: true }).click();
      await page.waitForURL(/cpriority=high/);
      await page.keyboard.press("Escape");
      await filterBar(page).locator(".k2-stmt").first().waitFor();
      await settle(page);
      // One row: the statement, "+ Filter", the count and the colour choice share their vertical middle.
      const before = await barControls(page);
      expect(before.map((control) => control.name)).toEqual(expect.arrayContaining(["Filter", "Tags (Color by)"]));
      // The statements, the visible buttons beside them and the count.
      const middles = await page.locator(".sp-cal-toolbar").evaluate(
        (element, count) =>
          Array.from(element.querySelectorAll<HTMLElement>(".k2-stmt, button, span"))
            .filter((part) =>
              part.matches(".k2-stmt")
                ? true
                : part.getClientRects().length > 0 &&
                  part.closest(".k2-stmt") === null &&
                  (part.localName === "button" || (part.children.length === 0 && new RegExp(count).test(part.textContent?.trim() ?? ""))),
            )
            .map((part) => {
              const rect = part.getBoundingClientRect();
              return Math.round(rect.top + rect.height / 2);
            }),
        COUNT.source,
      );
      expect(Math.max(...middles) - Math.min(...middles)).toBeLessThanOrEqual(2);
      expect((await box(page, '[data-k2-part="FilterBar"]')).height).toBe(bar.height);
      // The calendar's header keeps its title, Today and the filters in one row.
      const middle = async (selector: string) => {
        const found = await box(page, selector);
        return Math.round(found.y + found.height / 2);
      };
      const title = await middle(".k2b-calendar-header__title");
      expect(Math.abs((await middle(".k2b-calendar-header__today")) - title)).toBeLessThanOrEqual(2);
      const add = (await addFilter(page).boundingBox())!;
      expect(Math.abs(Math.round(add.y + add.height / 2) - title)).toBeLessThanOrEqual(2);
      expect(header.height).toBeLessThanOrEqual(72);

      // Months with titles of other widths move nothing in the bar; only its count follows the shown days.
      for (const [label, month] of [
        ["Next", "2026-11"],
        ["Next", "2026-12"],
        ["Previous", "2026-11"],
      ] as const) {
        viewRequests.length = 0;
        await page.locator(`.k2b-calendar-header__nav-button[aria-label="${label}"]`).click();
        await page.waitForURL(new RegExp(`cd=${month}`));
        await alignedFirst(page, `${month}-01`);
        await settle(page);
        const after = await barControls(page);
        // The count, or "Nothing planned" for a month without entries, is the one part that follows the shown days.
        expect(after.filter((control) => !/entr(y|ies)$|^Nothing planned$/.test(control.name ?? ""))).toEqual(
          before.filter((control) => !/entr(y|ies)$|^Nothing planned$/.test(control.name ?? "")),
        );
      }
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("desktop: at every width the filter bar keeps one row, or its end on a line of its own where it is narrow, inside the calendar's header, and neither overflows", async () => {
    const page = await open(desktop);
    try {
      for (const width of [1200, 960, 800]) {
        await page.setViewportSize({ width, height: 900 });
        await settled(page);
        const bar = await box(page, '[data-k2-part="FilterBar"]');
        const header = await box(page, ".k2b-calendar-header");
        expect({
          width,
          ...(await filterBarLines(page)),
          inside: bar.y >= header.y && bar.y + bar.height <= header.y + header.height,
          overflow: await overflowing(page),
          sideways: await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
        }).toEqual({ width, oneRowOrEndBelow: true, endBesideWhenRoom: true, inside: true, overflow: [], sideways: 0 });
      }
    } finally {
      await page.context().close();
    }
  }, 60_000);

  // The grid is the content of its pane: no edge or rounded corner of its own, so no second line stands beside the pane's.
  test("the calendar lies flat in its pane, on the desktop and the phone", async () => {
    for (const view of [desktop, phone]) {
      const page = await open(view);
      try {
        const edges = await page.locator(".k2b-content-calendar").evaluate((calendar) => {
          const style = getComputedStyle(calendar);
          return [
            style.borderTopWidth,
            style.borderLeftWidth,
            style.borderRightWidth,
            style.borderBottomWidth,
            style.borderTopLeftRadius,
          ].join(" ");
        });
        expect(edges).toBe("0px 0px 0px 0px 0px");
      } finally {
        await page.context().close();
      }
    }
  }, 60_000);

  test("desktop: a long event is one bar per week row, torn where a row cuts it, with the date it continues to where it fits", async () => {
    const page = await open(desktop);
    try {
      const setup = await bars(page, "Setup1");
      expect(setup.map(({ label, before, after }) => ({ label, before, after }))).toEqual([
        { label: "Fair setup, October 7 to October 13", before: false, after: true },
        { label: "Fair setup, October 7 to October 13", before: true, after: false },
      ]);
      expect(await hints(page, "Setup1")).toEqual([["end:until 13"], ["start:from 7"]]);
      // Wednesday to the row's end, then Monday and Tuesday of the next row.
      const [first, second] = setup;
      expect(Math.abs(first!.left - (await cellBox(page, "2026-10-07")).left)).toBeLessThanOrEqual(6);
      expect(Math.abs(first!.right - (await cellBox(page, "2026-10-11")).right)).toBeLessThanOrEqual(2);
      expect(Math.abs(second!.left - (await cellBox(page, "2026-10-12")).left)).toBeLessThanOrEqual(2);
      expect(Math.abs(second!.right - (await cellBox(page, "2026-10-13")).right)).toBeLessThanOrEqual(6);
      // The bar keeps its lane on each of its days: the task on Thursday sits below it.
      const badge = (await bars(page, "Badge1"))[0]!;
      expect(badge.top).toBeGreaterThan(first!.bottom);

      const trip = await bars(page, "Trip01");
      expect(trip).toHaveLength(1);
      expect(trip[0]!.label).toMatch(/^Trip to Hamburg, October 20.*09:00.* to October 22.*05:00/);
      expect(await hints(page, "Trip01")).toEqual([[]]);

      // Across the month's end the bar tears only at the week wrap, with both rows already loaded.
      const autumn = await bars(page, "Break1");
      expect(autumn.map(({ before, after }) => ({ before, after }))).toEqual([
        { before: false, after: true },
        { before: true, after: false },
      ]);
      expect(autumn[0]!.label).toBe("Autumn break, October 29 to November 3");
      expect(await hints(page, "Break1")).toEqual([["end:until Nov 3"], ["start:from 29"]]);

      // (Narrow days that drop a hint are a phone's; there the compact month stands in for the grid, mockup v7.)
      await page.setViewportSize({ width: 1440, height: 900 });
      viewRequests.length = 0;
      await page.locator('.k2b-calendar-header__nav-button[aria-label="Next"]').click();
      await page.waitForURL(/cd=2026-11/);
      await page.waitForFunction(() => document.querySelectorAll('[data-space-item-id="Break1"]').length === 2);
      const november = await bars(page, "Break1");
      expect(november.map(({ before, after }) => ({ before, after }))).toEqual([
        { before: false, after: true },
        { before: true, after: false },
      ]);
      expect(Math.abs(november[1]!.right - (await cellBox(page, "2026-11-03")).right)).toBeLessThanOrEqual(6);
      await page.waitForFunction(() => document.querySelectorAll('[data-space-item-id="Break1"] .k2b-calendar-event__hint').length === 2);
      expect(await hints(page, "Break1")).toEqual([["end:until 3"], ["start:from Oct 29"]]);
      await shoot(page, "month-end-en");
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("desktop: each cell draws as many entries as fit, +N counts only the rest and lists the day, and resizing never moves the grid", async () => {
    const page = await open(desktop);
    try {
      const counts = await dayOverflow(page, "2026-10-15");
      expect(counts.drawn).toBeGreaterThan(0);
      expect(counts.drawn + counts.more).toBe(6);
      expect(counts.label).toBe(`+${counts.more} more on Thursday, October 15, 2026`);
      // A day beside the crowded one keeps its rows: only the crowded day gives a row to "+N".
      expect(await dayOverflow(page, "2026-10-12")).toEqual({ drawn: 2, more: 0, label: null });
      const shape = await gridShape(page);
      expect(new Set(shape.rows).size).toBe(1);
      expect(shape.misplaced).toEqual([]);
      expect(shape.trackHeight).toBe(shape.weeksHeight);
      expect(shape.columns).toHaveLength(7);

      // Six rows at their least height of 5rem.
      await page.setViewportSize({ width: 1440, height: 560 });
      await page.waitForFunction((drawn) => {
        const cell = document.querySelector('[data-calendar-day-key="2026-10-15"]')!;
        return (
          Array.from(cell.querySelectorAll(".k2b-calendar-month__segment")).filter((segment) => segment.getClientRects().length > 0)
            .length < drawn
        );
      }, counts.drawn);
      const small = await dayOverflow(page, "2026-10-15");
      expect(small.drawn).toBeLessThan(counts.drawn);
      expect(small.drawn + small.more).toBe(6);
      const smallShape = await gridShape(page);
      expect(new Set(smallShape.rows).size).toBe(1);
      expect(smallShape.misplaced).toEqual([]);
      expect(smallShape.trackHeight).toBe(smallShape.weeksHeight);
      expect(smallShape.columns).toEqual(shape.columns);

      await page.setViewportSize({ width: 1440, height: 1300 });
      await page.waitForFunction(drawsNoMore, "2026-10-15");
      expect(await dayOverflow(page, "2026-10-15")).toEqual({ drawn: 6, more: 0, label: null });

      await page.setViewportSize({ width: 1440, height: 900 });
      await page.waitForFunction(drawsMore, "2026-10-15");
      // the stylesheet shows "+N" at once; the month finishes its own work after the resize before a click opens the list
      await settled(page);
      await page.locator(`${day("2026-10-15")} .k2b-calendar-month__more:visible`).click();
      await page.locator(openPopover).waitFor();
      expect(await popoverState(page)).toEqual({ kind: "day", quiet: false });
      const listed = await page
        .locator(`${openPopover} [data-calendar-event]`)
        .evaluateAll((elements) => elements.map((element) => element.getAttribute("data-space-item-id")));
      expect(listed).toEqual(["Crowd1", "Crowd2", "Crowd3", "Crowd5", "Crowd6", "Crowd4"]);
      expect(await page.locator(openPopover).getByRole("link", { name: "Open day" }).getAttribute("href")).toContain(
        "cv=day&cd=2026-10-15",
      );
      await shoot(page, "more-popover-en");
      await page.keyboard.press("Escape");
      expect(await isOpen(page, openPopover)).toBe(false);

      // Space lists the focused day, and New event there opens the quick create.
      await page.locator(day("2026-10-23")).focus();
      await page.keyboard.press(" ");
      await page.locator(openPopover).waitFor();
      expect(await page.locator(`${openPopover} .k2b-calendar-day-list__title`).innerText()).toBe("Friday, October 23, 2026");
      await page.locator(openPopover).getByRole("button", { name: "New event" }).click();
      await page.waitForFunction(
        () => document.querySelector<HTMLElement>(".k2b-calendar-popover:popover-open")?.dataset.kind === "create",
      );
      expect(await focusedDay(page)).toBe("INPUT");
    } finally {
      await page.context().close();
    }
  }, 60_000);

  // #4487: the page's first HTML carries only the days the month shows, and of a crowded day only what its cell can draw
  // at any height; the browser loads the window's other entries once it took over, and nothing on screen moves.
  test("desktop: a first picture counts a crowded day's left-out entries in +N, lists the whole day, and fills the window without moving the grid", async () => {
    const busy = Array.from({ length: 24 }, (_, index) =>
      event(`Busy${String(index).padStart(2, "0")}`, `Booth shift ${index + 1}`, 21, "08:00", "09:00"),
    );
    let release: () => void = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    blockRequests.length = 0;
    steer.blockGate = () => gate;
    const count = '[data-k2-part="FilterBar"] [data-slot="end"] > span:first-child';
    const page = await open(desktop, { items: [...sample, ...busy], firstPicture: true });
    try {
      // the browser asks for the whole window at once, before anyone scrolls
      await waitFor(() => blockRequests.length > 0, "the window behind the first picture");
      expect(blockRequests[0]!.searchParams.get("includeTray")).toBe("false");
      const first = await dayOverflow(page, "2026-10-21");
      expect(first.drawn).toBeGreaterThan(0);
      expect(first.drawn + first.more).toBe(busy.length);
      const shape = await gridShape(page);
      const shownCount = await page.locator(count).innerText();
      await shoot(page, "first-picture-1440");
      // "+N" lists the whole day once the window is in
      await page.locator(`${day("2026-10-21")} .k2b-calendar-month__more:visible`).click();
      await page.locator(openPopover).waitFor();
      release();
      // every shift and the trip that runs over the day
      await page.waitForFunction(
        (total) => document.querySelectorAll(".k2b-calendar-popover:popover-open [data-calendar-event]").length === total,
        busy.length + 1,
      );
      expect(
        await page
          .locator(`${openPopover} [data-calendar-event]`)
          .evaluateAll((elements) => elements.filter((element) => element.getAttribute("data-space-item-id")?.startsWith("Busy")).length),
      ).toBe(busy.length);
      await page.keyboard.press("Escape");
      await settled(page);
      expect(await dayOverflow(page, "2026-10-21")).toEqual(first);
      expect(await gridShape(page)).toEqual(shape);
      expect(await page.locator(count).innerText()).toBe(shownCount);
      expect(blockRequests).toHaveLength(1);
      // the whole window draws what the first picture drew: what the month showed before #4487
      await shoot(page, "first-picture-1440-whole");
    } finally {
      steer.blockGate = null;
      release();
      await page.context().close();
    }
  }, 60_000);

  test("phone at 390px: the day view's first picture carries its whole day, and the month's agenda lists its days whole", async () => {
    const busy = Array.from({ length: 12 }, (_, index) =>
      event(`Lane${String(index).padStart(2, "0")}`, `Interview ${index + 1}`, 9, "11:00", "12:00"),
    );
    const hold = () => {
      let release: () => void = () => {};
      const gate = new Promise<void>((done) => {
        release = done;
      });
      blockRequests.length = 0;
      steer.blockServed = 0;
      steer.blockGate = () => gate;
      return () => release();
    };
    let release = hold();
    const dayPage = await open(phone, { items: [...sample, ...busy], firstPicture: true, href: monthHref("2026-10-09", "day") });
    try {
      await waitFor(() => blockRequests.length > 0, "the window behind the first picture");
      // the day counts no left-out entry: a cut would narrow the lanes once the window is in
      expect(await dayPage.locator("[data-day-overflow]").count()).toBe(0);
      const before = await box(dayPage, '[data-space-item-id="Lane01"]');
      await shoot(dayPage, "first-picture-390-day");
      release();
      await waitFor(() => steer.blockServed > 0, "the window");
      await settled(dayPage);
      expect(await box(dayPage, '[data-space-item-id="Lane01"]')).toEqual(before);
    } finally {
      release();
      await dayPage.context().close();
    }
    // the month on the phone lists the chosen day to its week's end: every entry of those days is in the first HTML
    release = hold();
    const monthPage = await open(phone, { items: [...sample, ...busy], firstPicture: true });
    try {
      await waitFor(() => blockRequests.length > 0, "the window behind the first picture");
      expect(await monthPage.locator(".sp-cal-phone a.xp-t", { hasText: "Interview" }).count()).toBe(busy.length);
      await shoot(monthPage, "first-picture-390-month");
    } finally {
      steer.blockGate = null;
      release();
      await monthPage.context().close();
    }
  }, 60_000);

  test("phone in German: the filter bar is one line with its sheet, and the compact month stands below it", async () => {
    const page = await open(phone, { locale: "de" });
    try {
      // The whole period title fits beside Today, the arrows and the symbols (mockup v7, "Phone").
      expect(await periodTitle(page)).toEqual({ text: "Oktober 2026", whole: true });
      const parts = await page.evaluate(() =>
        Array.from(document.querySelector(".k2b-content-calendar")!.children, (child) => child.className.split(" ")[0]),
      );
      expect(parts).toEqual(["k2b-calendar-header", "k2b-calendar-body"]);
      // A symbol without words says its label in the page's tip, which reads `aria-label`; hidden words inside the
      // symbol name it for a screen reader only.
      const labels = (symbols: Element[]) => symbols.map((symbol) => symbol.getAttribute("aria-label"));
      expect(await page.locator(".sp-cal-pnav [data-k2-tip]").evaluateAll(labels)).toEqual(["Zurück", "Weiter"]);
      expect(await page.locator('[data-k2-tip=""]').evaluateAll(labels)).not.toContain(null);
      // The filter bar is one line inside the calendar's header; its first button opens the sheet with every filter.
      const bar = await box(page, '[data-k2-part="FilterBar"]');
      const header = await box(page, ".k2b-calendar-header");
      expect(bar.height).toBeLessThanOrEqual(56);
      expect(bar.y >= header.y && bar.y + bar.height <= header.y + header.height).toBe(true);
      await filterBar(page).getByRole("button", { name: "Filter", exact: true }).tap();
      const filters = page.getByRole("dialog", { name: "Filter" });
      await filters.waitFor();
      for (const name of ["Art", "Zuständigkeit", "Priorität", "Status", "Tags"])
        expect(await filters.getByRole("button", { name: new RegExp(`^${name}`) }).count()).toBe(1);
      await page.keyboard.press("Escape");
      await filters.waitFor({ state: "detached" });
      // Title and Today share the calendar's first row; New event is the page's main button.
      const middle = async (selector: string) => {
        const found = await box(page, selector);
        return Math.round(found.y + found.height / 2);
      };
      // The phone's own Today and title (the month's grid is not shown there) share the row.
      const title = await middle(".sp-cal-ptitle");
      expect(Math.abs((await middle(".sp-cal-ptoday")) - title)).toBeLessThanOrEqual(2);
      expect(await page.locator('[data-k2-workspace] > .k2-btn[data-variant="primary"]').getByText("Neuer Termin").isVisible()).toBe(true);
      // Nothing in the calendar's header leaves it, and the page never scrolls sideways.
      const overflow = await page.evaluate(() => {
        const header = document.querySelector(".k2b-calendar-header")!.getBoundingClientRect();
        return Array.from(document.querySelectorAll(".k2b-calendar-header a, .k2b-calendar-header button")).filter((element) => {
          const rect = element.getBoundingClientRect();
          if (rect.width === 0) return false;
          return rect.right > header.right + 0.5 || rect.left < header.left - 0.5;
        }).length;
      });
      expect(overflow).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);

      // The grid's taps, quick create and bars stay with wider screens; the phone shows the compact month (mockup v7).
      expect(await page.locator(".sp-cal-phone .sp-cal-pd").count()).toBe(42);
    } finally {
      await page.context().close();
    }
  }, 60_000);

  test("phone: the longest month names stand whole beside Today, the arrows and the row's buttons", async () => {
    // "October 2026" always fit; the widest names of both languages ended in "…", in the month and in the day view.
    const cases = [
      ["en", 9, "month", "September 2026"],
      ["de", 9, "month", "September 2026"],
      ["de", 12, "month", "Dezember 2026"],
      ["en", 9, "day", "September 2026"],
      ["de", 9, "day", "September 2026"],
      ["de", 12, "day", "Dezember 2026"],
    ] as const;
    const shown: unknown[] = [];
    for (const [locale, month, view] of cases) {
      const visit = { ...base, id: "Visit1", title: "Visit", startsAt: at(month, 9, "09:00"), endsAt: at(month, 9, "10:00") };
      const page = await open(phone, { locale, href: monthHref(`2026-${String(month).padStart(2, "0")}-09`, view), items: [visit] });
      try {
        shown.push([locale, month, view, await periodTitle(page)]);
      } finally {
        await page.context().close();
      }
    }
    expect(shown).toEqual(cases.map(([locale, month, view, text]) => [locale, month, view, { text, whole: true }]));
  }, 60_000);
});
