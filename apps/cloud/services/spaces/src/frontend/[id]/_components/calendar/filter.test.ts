import { describe, expect, test } from "bun:test";
import {
  defaultCalendarFilter,
  drawnCalendarView,
  nameDrawnCalendarView,
  parseCalendarFilter,
  parseCalendarRoute,
  writeCalendarFilter,
} from "./filter";

describe("calendar URL filters", () => {
  test("uses defaults for absent or malformed values", () => {
    expect(parseCalendarFilter(new URL("https://cloud.test/app/spaces/1?ctype=nope&cpriority=urgent,nope&ccolor=rainbow"))).toEqual(
      defaultCalendarFilter,
    );
  });

  test("round-trips supported filters without unrelated query changes", () => {
    const url = new URL("https://cloud.test/app/spaces/1?view=calendar&item=abc&ctags=stale");
    const filter = {
      type: "event" as const,
      assignedTo: "me" as const,
      priorities: ["urgent", "high"] as Array<"urgent" | "high">,
      columnIds: ["todo"],
      tagIds: ["ops"],
      colorBy: "person" as const,
    };

    writeCalendarFilter(url, filter);

    expect(parseCalendarFilter(url)).toEqual(filter);
    expect(url.searchParams.get("view")).toBe("calendar");
    expect(url.searchParams.get("item")).toBe("abc");
    expect(url.searchParams.get("ccolor")).toBe("person");
  });

  test("removes default values from generated URLs", () => {
    const url = new URL("https://cloud.test/app/spaces/1?ctype=event&cassigned=me&cpriority=high&ccolumns=todo&ctags=ops&ccolor=status");
    writeCalendarFilter(url, defaultCalendarFilter);
    expect(url.search).toBe("");
  });

  test("parses a safe optimistic route state", () => {
    const route = parseCalendarRoute(new URL("https://cloud.test/app/spaces/1?view=calendar&cv=week&cd=2026-09-18&ctype=event"));

    expect(route).toEqual({
      view: "week",
      date: "2026-09-18T00:00:00.000Z",
      filter: { ...defaultCalendarFilter, type: "event" },
    });
  });

  test.each([
    ["day", "day"],
    ["week", "week"],
    ["2weeks", "month"],
    ["3weeks", "month"],
    ["4weeks", "month"],
    ["month", "month"],
    ["year", "year"],
    ["list", "month"],
  ] as const)("an address keeps %s; the page opens it as %s until it draws every step", (view, drawn) => {
    const url = new URL(`https://cloud.test/app/spaces/1?view=calendar&cv=${view}&cd=2026-10-25&ctype=event`);
    expect(parseCalendarRoute(url).view).toBe(view);
    expect(drawnCalendarView(view)).toBe(drawn);
    nameDrawnCalendarView(url);
    expect(url.search).toBe(`?view=calendar&cv=${drawn}&cd=2026-10-25&ctype=event`);
  });

  test("an address without a view stays without one, so the remembered view opens", () => {
    const url = new URL("https://cloud.test/app/spaces/1?view=calendar");
    nameDrawnCalendarView(url);
    expect(url.search).toBe("?view=calendar");
  });

  test.each(["5weeks", "2Weeks", "timeline", ""])("an unknown view %p opens the month", (view) => {
    expect(parseCalendarRoute(new URL(`https://cloud.test/app/spaces/1?view=calendar&cv=${view}`)).view).toBe("month");
  });

  test("uses calendar route defaults for invalid navigation parameters", () => {
    const route = parseCalendarRoute(new URL("https://cloud.test/app/spaces/1?view=calendar&cv=nope&cd=nope"));

    expect(route.view).toBe("month");
    expect(route.date).toMatch(/T00:00:00\.000Z$/);
    expect(route.filter).toEqual(defaultCalendarFilter);
  });
});
