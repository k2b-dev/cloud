import { describe, expect, mock, test } from "bun:test";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import type { CalendarRange } from "../src/frontend/[id]/_components/calendar/range";
import { invalidateSpacesData, SPACES_DETAIL_STATE_EVENT } from "../src/frontend/[id]/_components/workspace/workspace-events";
import type { SpacesViewSnapshot } from "../src/frontend/[id]/_components/workspace/workspace-types";

type CalendarSnapshot = Extract<SpacesViewSnapshot, { kind: "calendar" }>;

const SPACE = "/app/spaces/11111111-1111-4111-8111-111111111111";
const BASE = `${SPACE}?view=calendar&cv=month&cd=2026-08-01`;
const TASKS = `${BASE}&ctype=task`;
const EVENTS = `${BASE}&ctype=event`;
/** What an address asks the server for: its entries, wherever the calendar stands, in one parameter order. */
const ALL_ENTRIES = `${SPACE}?cv=month&view=calendar`;
const ONLY_TASKS = `${SPACE}?ctype=task&cv=month&view=calendar`;
const ONLY_EVENTS = `${SPACE}?ctype=event&cv=month&view=calendar`;
/** The days in the picture, which every snapshot covers. */
const RANGE: CalendarRange = { from: "2026-08-01T00:00:00.000Z", to: "2026-09-12T00:00:00.000Z" };

const snapshot = (type: "all" | "task" | "event", items: CalendarSnapshot["items"] = []): CalendarSnapshot => ({
  kind: "calendar",
  view: "month",
  date: "2026-08-01T00:00:00.000Z",
  filter: { type, assignedTo: "all", priorities: [], columnIds: [], tagIds: [], colorBy: "tag" },
  range: RANGE,
  items,
  tray: null,
});

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

/** A calendar on `href`, with each read of its entries held until the test answers it. */
const openCalendar = async (href = BASE, initial = snapshot("all")) => {
  const dom = createDomTestHarness();
  dom.window.history.replaceState(null, "", href);
  const requests: Array<{
    href: string;
    range: CalendarRange | undefined;
    signal: AbortSignal;
    resolve: (value: CalendarSnapshot) => void;
    reject: (error: Error) => void;
  }> = [];
  mock.module("../src/frontend/[id]/_components/workspace/view-query", () => ({
    SpacesViewUnavailableError: class extends Error {},
    loadSpacesViewSnapshot: (href: string, signal: AbortSignal, _locale: string, range?: CalendarRange) =>
      new Promise<CalendarSnapshot>((resolve, reject) => requests.push({ href, range, signal, resolve, reject })),
  }));
  const { useSpacesCalendarQuery } = await import("../src/frontend/[id]/_components/workspace/calendar-query");
  const toasts: Array<{ message: string; retry: () => unknown }> = [];
  /** The addresses of the history the calendar moved to. */
  const places: string[] = [];
  const details: string[] = [];
  const onDetail = (event: Event) => details.push((event as CustomEvent<{ href: string }>).detail.href);
  window.addEventListener("spaces-detail-navigation", onDetail);
  let navigation!: ReturnType<typeof useSpacesCalendarQuery>;
  const dispose = render(() => {
    navigation = useSpacesCalendarQuery({
      spaceId: SPACE.slice(SPACE.lastIndexOf("/") + 1),
      initialSource: href,
      initialSnapshot: initial,
      rangeFor: () => RANGE,
      read: (load) => load(),
      onPlace: (place) => places.push(place),
      retryToast: (message, retry) => toasts.push({ message, retry }),
    });
    return dom.document.createTextNode("");
  }, dom.root);
  const newest = () => {
    const request = requests.at(-1);
    if (!request) throw new Error("Nothing was asked for");
    return request;
  };
  return {
    navigation,
    requests,
    toasts,
    places,
    details,
    newest,
    history: dom.window.history,
    location: () => `${dom.window.location.pathname}${dom.window.location.search}`,
    /** Answers the newest read, which has to be the one for `asked`. */
    answer: async (asked: string, value: CalendarSnapshot) => {
      expect(newest().href).toBe(asked);
      newest().resolve(value);
      await flush();
    },
    fail: async (message: string) => {
      newest().reject(new Error(message));
      await flush();
    },
    /** Back or Forward to an entry with this address. */
    travel: async (to: string) => {
      dom.window.history.pushState(null, "", to);
      dom.window.dispatchEvent(new dom.window.PopStateEvent("popstate"));
      await flush();
    },
    /** Someone opens or closes an item, which another part of the page writes to the address. */
    select: (to: string) => {
      dom.window.history.pushState(null, "", to);
      dom.window.dispatchEvent(new dom.window.CustomEvent(SPACES_DETAIL_STATE_EVENT));
    },
    close: () => {
      window.removeEventListener("spaces-detail-navigation", onDetail);
      dispose();
      dom.cleanup();
    },
  };
};

describe("Spaces calendar navigation", () => {
  if (isServer) {
    test.skip("runs in the dedicated browser-conditions test process", () => {});
    return;
  }

  test("only the filter chosen last is shown, and the address changes once its entries are there", async () => {
    const page = await openCalendar();
    const entries = page.history.length;
    page.navigation.open(TASKS);
    await flush();
    expect(page.location()).toBe(BASE);
    page.navigation.open(EVENTS);
    await flush();
    expect(page.requests.map((request) => request.href)).toEqual([ONLY_TASKS, ONLY_EVENTS]);
    expect(page.requests.map((request) => request.range)).toEqual([RANGE, RANGE]);
    expect(page.requests[0]?.signal.aborted).toBe(true);
    page.requests[0]?.resolve(snapshot("task"));
    await flush();
    expect(page.location()).toBe(BASE);
    await page.answer(ONLY_EVENTS, snapshot("event"));
    expect(page.location()).toBe(EVENTS);
    expect(page.navigation.current().filter.type).toBe("event");

    // Back to the filter that is shown while another one loads: that load ends.
    page.navigation.open(TASKS);
    await flush();
    const abandoned = page.newest();
    page.navigation.open(EVENTS);
    await flush();
    expect(abandoned.signal.aborted).toBe(true);
    expect(page.location()).toBe(EVENTS);
    // A filter is no step of the history.
    expect(page.history.length).toBe(entries);
    page.close();
  });

  test("changes the color choice in the URL without loading or blanking calendar data", async () => {
    const loaded = snapshot("all", [{ id: "Event1" }] as unknown as CalendarSnapshot["items"]);
    const page = await openCalendar(BASE, loaded);
    page.navigation.open(`${BASE}&ccolor=person`);
    await flush();
    expect(page.requests).toHaveLength(0);
    expect(page.navigation.current().filter.colorBy).toBe("person");
    expect(page.navigation.current().items).toHaveLength(1);
    expect(page.location()).toBe(`${BASE}&ccolor=person`);

    // Another filter keeps the choice: the loaded snapshot never carries it, the committed URL does.
    page.navigation.open(`${TASKS}&ccolor=person`);
    await flush();
    await page.answer(ONLY_TASKS, snapshot("task"));
    expect(page.navigation.current().filter.colorBy).toBe("person");
    expect(page.location()).toBe(`${TASKS}&ccolor=person`);

    // Back to the same entries with another choice follows the history entry.
    await page.travel(`${TASKS}&ccolor=status`);
    expect(page.requests).toHaveLength(1);
    expect(page.navigation.current().filter.colorBy).toBe("status");
    page.close();
  });

  test("a step the reader takes is a new entry, rolling is not, and neither loads a snapshot", async () => {
    const page = await openCalendar();
    const entries = page.history.length;
    const rolled = `${SPACE}?view=calendar&cv=month&cd=2026-08-01&cf=2026-08-10`;
    page.navigation.follow(rolled);
    expect(page.location()).toBe(rolled);
    expect(page.history.length).toBe(entries);
    const week = `${SPACE}?view=calendar&cv=week&cd=2026-08-12`;
    page.navigation.follow(week, { push: true });
    expect(page.location()).toBe(week);
    expect(page.history.length).toBe(entries + 1);
    await flush();
    expect(page.requests).toHaveLength(0);
    page.close();
  });

  test("the calendar that moved while a filter loaded stays where it is", async () => {
    const page = await openCalendar();
    page.navigation.open(TASKS);
    await flush();
    // The reader rolls on: the address says where at once, and still names the filter that is shown.
    page.navigation.follow(`${SPACE}?view=calendar&cv=month&cd=2026-10-01`);
    expect(page.location()).toBe(`${SPACE}?view=calendar&cv=month&cd=2026-10-01`);
    await page.answer(ONLY_TASKS, snapshot("task"));
    expect(page.location()).toBe(`${SPACE}?view=calendar&cv=month&cd=2026-10-01&ctype=task`);
    expect(page.places).toEqual([]);
    page.close();
  });

  test("Back moves the calendar, and Back that only closes an item leaves it where it was rolled to", async () => {
    const page = await openCalendar();
    const week = `${SPACE}?view=calendar&cv=week&cd=2026-09-09`;
    await page.travel(week);
    expect(page.places).toEqual([week]);
    expect(page.location()).toBe(week);

    const opened = `${week}&item=Item1`;
    page.select(opened);
    const rolled = `${SPACE}?view=calendar&cv=week&cd=2026-09-16&item=Item1`;
    page.navigation.follow(rolled);
    await page.travel(week);
    expect(page.places).toEqual([week]);
    // The address names what the reader sees, so a reload opens it.
    expect(page.location()).toBe(`${SPACE}?view=calendar&cv=week&cd=2026-09-16`);
    expect(page.details.at(-1)).toBe(`${SPACE}?view=calendar&cv=week&cd=2026-09-16`);
    expect(page.requests).toHaveLength(0);
    page.close();
  });

  test("a failed filter keeps the calendar, says so in a toast, and its Retry asks for it again", async () => {
    const page = await openCalendar();
    page.navigation.open(TASKS);
    await flush();
    await page.fail("Tasks unavailable");
    expect(page.location()).toBe(BASE);
    expect(page.toasts.map((toast) => toast.message)).toEqual(["Tasks unavailable"]);
    await page.answer(ALL_ENTRIES, snapshot("all"));
    expect(page.navigation.current().filter.type).toBe("all");

    page.toasts[0]?.retry();
    await flush();
    await page.answer(ONLY_TASKS, snapshot("task"));
    expect(page.location()).toBe(TASKS);

    // Back to another place with another filter fails: address, calendar, and detail return to what is shown.
    const before = `${SPACE}?view=calendar&cv=week&cd=2026-07-08&ctype=event`;
    await page.travel(before);
    expect(page.places).toEqual([before]);
    await page.fail("Events unavailable");
    expect(page.location()).toBe(TASKS);
    expect(page.places).toEqual([before, TASKS]);
    expect(page.details.at(-1)).toBe(TASKS);
    expect(page.toasts.map((toast) => toast.message)).toEqual(["Tasks unavailable", "Events unavailable"]);
    await page.answer(ONLY_TASKS, snapshot("task"));
    const entries = page.history.length;
    // Retry goes there after all, to the place at once and to the filter once its entries are there.
    page.toasts[1]?.retry();
    await flush();
    const there = `${SPACE}?view=calendar&cv=week&cd=2026-07-08&ctype=task`;
    expect(page.places.at(-1)).toBe(there);
    expect(page.location()).toBe(there);
    await page.answer(ONLY_EVENTS, snapshot("event"));
    expect(page.location()).toBe(before);
    expect(page.history.length).toBe(entries);
    page.close();
  });

  test("an item opened while a filter loads stays open, also when Back fails meanwhile", async () => {
    const page = await openCalendar();
    page.navigation.open(TASKS);
    await flush();
    page.select(`${BASE}&item=NewSelection&occurrence=NewOccurrence`);
    await page.answer(ONLY_TASKS, snapshot("task"));
    expect(page.location()).toBe(`${TASKS}&item=NewSelection&occurrence=NewOccurrence`);

    // Closed again: a failed Back does not bring it back.
    page.select(TASKS);
    await page.travel(EVENTS);
    await page.fail("History unavailable");
    expect(page.location()).toBe(TASKS);
    await page.answer(ONLY_TASKS, snapshot("task"));

    // Failed Back restores the filter, not a newer explicit selection.
    await page.travel(EVENTS);
    page.select(`${EVENTS}&item=AfterBack&occurrence=Occurrence`);
    await page.fail("History failed after selection");
    expect(page.location()).toBe(`${TASKS}&item=AfterBack&occurrence=Occurrence`);
    page.close();
  });

  test("a change that arrives while a filter loads is covered by a read of its own", async () => {
    const page = await openCalendar();
    page.navigation.open(TASKS);
    await flush();
    const first = page.newest();
    const coverage = invalidateSpacesData(["view"], "4-0");
    await flush();
    first.resolve(snapshot("task"));
    await flush();
    expect(page.location()).toBe(BASE);
    expect(page.newest()).not.toBe(first);
    await page.answer(ONLY_TASKS, snapshot("task"));
    await coverage;
    await flush();
    expect(page.location()).toBe(TASKS);

    // Another filter during a live refresh must cover the new entries, not reject the queue's acknowledgement and force a
    // document reload.
    let covered = false;
    let coverageError: unknown;
    const moving = invalidateSpacesData(["view"], "5-0").then(
      () => {
        covered = true;
      },
      (error) => {
        coverageError = error;
      },
    );
    await flush();
    const refresh = page.newest();
    page.navigation.open(EVENTS);
    await flush();
    expect(refresh.signal.aborted).toBe(true);
    expect(covered).toBe(false);
    await page.answer(ONLY_EVENTS, snapshot("event"));
    // The change arrived during that read, so it needs one more.
    await page.answer(ONLY_EVENTS, snapshot("event"));
    await moving;
    await flush();
    expect(covered).toBe(true);
    expect(coverageError).toBeUndefined();
    expect(page.location()).toBe(EVENTS);
    page.close();
  });

  test("treats equivalent calendar hrefs as one source, so the first color change after a page load loads nothing", async () => {
    const { buildSpacesItemLinkBaseUrl } = await import("../src/frontend/[id]/_components/workspace/workspace-types");
    const { defaultFilter } = await import("../src/frontend/[id]/_components/filter/types");
    const { defaultCalendarFilter } = await import("../src/frontend/[id]/_components/calendar/filter");
    // The page's base URL comes from the workspace builder: the view only when it overrides the saved one, then the filters.
    const pageBase = (calendarFilter: typeof defaultCalendarFilter, hasViewOverride: boolean) =>
      buildSpacesItemLinkBaseUrl({
        baseSpaceUrl: SPACE,
        currentView: "calendar",
        filter: defaultFilter,
        hasViewOverride,
        calendarView: "month",
        calendarDate: "2026-08-01T00:00:00.000Z",
        calendarFilter,
        dateConfig: { timeZone: "UTC" },
      });
    // The calendar's own links always name the view and write the filters after it.
    const cases = [
      { base: pageBase(defaultCalendarFilter, false), next: `${SPACE}?cv=month&cd=2026-08-01&view=calendar&ccolor=person` },
      {
        base: pageBase({ ...defaultCalendarFilter, type: "task" }, true),
        next: `${SPACE}?cv=month&cd=2026-08-01&view=calendar&ctype=task&ccolor=person`,
      },
    ];
    expect(cases.map(({ base }) => base)).toEqual([
      `${SPACE}?cv=month&cd=2026-08-01`,
      `${SPACE}?cv=month&cd=2026-08-01&ctype=task&view=calendar`,
    ]);

    for (const { base, next } of cases) {
      const page = await openCalendar(base);
      page.navigation.open(next);
      await flush();
      expect(page.requests).toEqual([]);
      expect(page.navigation.pending()).toBe(false);
      expect(page.navigation.current().filter.colorBy).toBe("person");
      expect(page.location()).toBe(next);
      page.close();
    }
  });
});
