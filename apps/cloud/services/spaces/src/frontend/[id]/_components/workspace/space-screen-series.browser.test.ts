import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { launchHookMs, settled } from "../../../../../../../../../packages/ui/test/browser";
import { createScreenBrowser, wide } from "../../../../../test/v2-screen-browser";
import type { SpaceItem, UpdateItem } from "../../../../contracts";
import { recurrenceConflicts } from "../../../../presentation/recurrence";
import { spaceOpener } from "./space-screen.browser-open";
import { spaceScreenProps } from "./space-screen.fixture";

const screen = createScreenBrowser(resolve(import.meta.dir, "space-screen.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);

test("1440: a series dragged in the calendar and opened in the form before the answer has arrived saves what the person changes", async () => {
  const address = "/app/spaces/Space1?view=calendar&cv=week&cd=2026-10-12&item=Item06";
  const [start, end, moved] = ["2026-10-15T12:00:00.000Z", "2026-10-15T13:00:00.000Z", "2026-10-15T13:00:00.000Z"];
  const fixture = spaceScreenProps(address).state;
  let series: SpaceItem = {
    ...fixture.selectedItemDetail!.item,
    startsAt: start,
    endsAt: end,
    recurrence: { rrule: "FREQ=WEEKLY;COUNT=5", dtstart: start, exdate: [] },
  };
  const answer = Promise.withResolvers<void>();
  const writes: { body: UpdateItem; status: number }[] = [];
  const { context, tab, errors } = await spaceOpener(screen)(wide, address, "usual", {
    api: async (url, route) => {
      if (url.pathname === "/api/spaces/workspace/view") {
        const drawn = fixture.calendarItems.map((item) =>
          item.id === series.id
            ? {
                ...item,
                id: `${series.id}:${series.startsAt}`,
                startsAt: series.startsAt,
                endsAt: series.endsAt,
                recurrence: series.recurrence,
                recurringEventId: series.id,
                recurrenceId: series.startsAt,
                isRecurringInstance: true,
              }
            : item,
        );
        return {
          kind: "calendar",
          view: fixture.calendarView,
          date: fixture.calendarDate,
          filter: fixture.calendarFilter,
          range: fixture.calendarRange,
          items: drawn,
          tray: null,
        };
      }
      if (url.pathname === "/api/spaces/Space1/items/Item06/detail") {
        const recurrenceId = url.searchParams.get("recurrence_id");
        const [startsAt, endsAt] = [series.startsAt!, series.endsAt!];
        const context = { seriesItemId: series.id, recurrenceId, startsAt, endsAt, allDay: false, isOverride: false };
        return { ...fixture.selectedItemDetail!, item: series, recurringContext: recurrenceId && context };
      }
      if (url.pathname.endsWith("/assignable-users")) return [];
      if (url.pathname.endsWith("/comments/page")) return fixture.selectedItemDetail!.comments;
      if (url.pathname !== "/api/spaces/Space1/items/Item06") return undefined;
      if (route.request().method() !== "PATCH") return series;
      const body: UpdateItem = route.request().postDataJSON();
      if (writes.length === 0) await answer.promise;
      const refused = recurrenceConflicts(body, series.recurrence, { timeZone: "Europe/Berlin" });
      writes.push({ body, status: refused ? 409 : 200 });
      if (refused) return Response.json({ code: "RECURRENCE_CONFLICT", message: "Changed" }, { status: 409 });
      const startsAt = body.startsAt ?? series.startsAt;
      const rrule = body.recurrence?.rrule ?? series.recurrence!.rrule;
      series = { ...series, startsAt, endsAt: body.endsAt ?? series.endsAt, recurrence: { rrule, dtstart: startsAt, exdate: [] } };
      return series;
    },
  });
  try {
    // The page reads the event again, which repeats by now.
    await tab.evaluate(() => {
      const detail = { domains: ["view", "detail"], cursor: null, itemId: null, cover: () => {} };
      window.dispatchEvent(new CustomEvent("spaces-data-invalidated", { detail }));
    });
    const entry = tab.locator(`.k2b-calendar-band[data-calendar-entry="Item06:${start}"]`);
    await entry.scrollIntoViewIfNeeded();
    await settled(tab);
    const area = (await entry.boundingBox())!;
    const [x, y] = [area.x + 20, area.y + area.height / 2];
    await tab.mouse.move(x, y);
    await tab.mouse.down();
    await tab.mouse.move(x, y + area.height / 2, { steps: 4 });
    await tab.mouse.move(x, y + area.height, { steps: 4 });
    await tab.mouse.up();
    const saving = tab.waitForRequest((request) => request.method() === "PATCH");
    await tab.getByRole("button", { name: "Entire series" }).click();
    await saving;

    await tab.getByRole("button", { name: "More item actions" }).click();
    await tab.getByRole("menuitem", { name: "Edit item" }).click();
    await settled(tab);
    answer.resolve();
    const form = tab.getByRole("dialog");
    await form.locator('input[name="count"], [data-k2-part="Field"] input[type="number"]').last().fill("4");
    await form.getByRole("button", { name: "Save", exact: true }).click();
    await form.waitFor({ state: "detached" });
    expect(writes.map(({ status }) => status)).toEqual([200, 200]);
    expect(writes[1]!.body).toMatchObject({ startsAt: moved, expectedRecurrence: { dtstart: moved } });
    expect(series).toMatchObject({ startsAt: moved, recurrence: { rrule: "FREQ=WEEKLY;COUNT=4", dtstart: moved } });
    expect(errors).toEqual([]);
  } finally {
    answer.resolve();
    await context.close();
  }
}, 60_000);
