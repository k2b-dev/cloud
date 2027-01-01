import type { Page, Route } from "playwright";
import type { CalendarItem } from "@/contracts";
import type { Api, createScreenBrowser, View } from "../../../../../test/v2-screen-browser";
import { parseCalendarFilter } from "../calendar/filter";
import { spaceOpener } from "./space-screen.browser-open";
import { keptByCalendarFilter, type SpaceFixtureState, spaceScreenProps } from "./space-screen.fixture";
import { SPACES_DATA_INVALIDATED_EVENT, type SpacesDataDomain } from "./workspace-events";
import type { CalendarTray } from "./workspace-types";

export type CalendarWrite = { method: string; path: string; body: unknown };

const HREF = "/app/spaces/Space1?view=calendar";

/** The server behind the calendar of a Space: it keeps what the page changes, and refuses, waits or fails when told to. */
export const calendarServer = (state: SpaceFixtureState = "usual", more: CalendarItem[] = []) => {
  const { state: fixture } = spaceScreenProps(HREF, state);
  const items = [...fixture.calendarItems.map((item) => ({ ...item })), ...more];
  const writes: CalendarWrite[] = [];
  /** The days each read asked for, and the address it was for. */
  const reads: { from: string; to: string; href: string }[] = [];
  const control = {
    /** Why the server refuses every write, once set. */
    refuse: undefined as string | undefined,
    /** Every read of days fails. */
    failing: false,
    /** Holds the answers to writes, or to reads, until it resolves. */
    holdWrites: undefined as Promise<void> | undefined,
    holdReads: undefined as Promise<void> | undefined,
    /** How long an answer to a read takes, in ms. */
    answerAfter: 0,
    /** The tasks below the day. */
    tray: null as CalendarTray | null,
    /** How many tasks are overdue. */
    overdue: 0,
    /** What a filter leaves. */
    keeps: (item: CalendarItem, href: URL) => keptByCalendarFilter(item, parseCalendarFilter(href)),
  };
  const touches = (item: CalendarItem, from: string, to: string) => {
    const start = Date.parse(item.startsAt ?? item.deadline ?? "");
    const end = Date.parse(item.endsAt ?? item.deadline ?? "");
    return start < Date.parse(to) && Math.max(end, start + 1) > Date.parse(from);
  };
  const itemPath = /^\/api\/spaces\/Space1\/items\/([^/]+)(\/completed)?$/;

  const api: Api = async (url: URL, route: Route) => {
    if (url.pathname === "/api/spaces/workspace/view") {
      const href = url.searchParams.get("href") ?? "";
      const address = new URL(href, "http://spaces.local");
      const from = url.searchParams.get("from");
      const to = url.searchParams.get("to");
      if (address.searchParams.get("view") !== "calendar" || !from || !to) return undefined;
      reads.push({ from, to, href });
      await control.holdReads;
      if (control.answerAfter) await Bun.sleep(control.answerAfter); // real clock: a slow server
      if (control.failing) return Response.json({ message: "Service unavailable" }, { status: 503 });
      const props = spaceScreenProps(href, state).state;
      return {
        kind: "calendar",
        view: props.calendarView,
        date: props.calendarDate,
        filter: parseCalendarFilter(address),
        range: { from, to },
        items: items.filter((item) => touches(item, from, to) && control.keeps(item, address)),
        tray: control.tray,
        ...(props.calendarFilter.type === "event" ? {} : { overdue: { total: control.overdue, firstTitle: null } }),
      };
    }
    const method = route.request().method();
    const [, id, completed] = itemPath.exec(url.pathname) ?? [];
    const waiting = [...(control.tray?.overdue.items ?? []), ...(control.tray?.undated.items ?? [])];
    const known = [...items, ...waiting].find((item) => item.id === id);
    // A series is known by the events of it.
    const ofSeries = items.find((item) => item.recurringEventId === id);
    const read = known ?? (ofSeries && { ...ofSeries, id, recurringEventId: null, recurrenceId: null, isRecurringInstance: false });
    if (method === "GET") return read && { claim: null, ...read };
    if (!url.pathname.startsWith("/api/spaces/Space1/items")) return undefined;
    const body: unknown = route.request().postDataJSON();
    writes.push({ method, path: url.pathname, body });
    await control.holdWrites;
    if (control.refuse) return Response.json({ message: control.refuse }, { status: 409 });
    if (method === "DELETE") {
      items.splice(0, items.length, ...items.filter((item) => item.id !== id));
      return new Response(null, { status: 204 });
    }
    if (completed && known) {
      known.completedAt = body && typeof body === "object" && "completed" in body && body.completed ? "2026-10-15T07:00:00.000Z" : null;
      return known;
    }
    if (method === "PATCH" && known) return Object.assign(known, body);
    if (method === "POST" && !id) {
      const made = Object.assign({ ...items[0]!, id: `New${writes.length}`, deadline: null, startsAt: null, endsAt: null, tags: [] }, body);
      items.push(made);
      return made;
    }
    return undefined;
  };
  return { items, writes, reads, control, api };
};
export type CalendarServer = ReturnType<typeof calendarServer>;

export const calendarOpener =
  (screen: ReturnType<typeof createScreenBrowser>) =>
  (view: View, address: string, server: CalendarServer = calendarServer(), state: SpaceFixtureState = "usual", locale?: string) =>
    spaceOpener(screen)(view, `${HREF}&${address}`, state, { api: server.api, locale });

/** Another person changed something: the page reads the Space again. */
export const changedElsewhere = (tab: Page, domains: SpacesDataDomain[] = ["view"]) =>
  tab.evaluate(
    ({ name, domains }) =>
      window.dispatchEvent(new CustomEvent(name, { detail: { domains, cursor: null, itemId: null, cover: () => {} } })),
    { name: SPACES_DATA_INVALIDATED_EVENT, domains },
  );
