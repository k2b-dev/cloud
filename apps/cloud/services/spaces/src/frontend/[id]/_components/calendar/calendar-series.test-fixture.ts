import type { CalendarItem, CreateItem, SplitRecurringItem, UpdateItem } from "@/contracts";
import { recurrenceConflicts } from "../../../../presentation/recurrence";

const DAY = 86_400_000;
type Changed = { id: string; title: string; date: string; startsAt: string; endsAt: string; series: string | null };
type Series = { id: string; title: string; startsAt: string; endsAt: string; everyDays: number | null; count: number };

const iso = (time: number) => new Date(time).toISOString();
const later = (at: string, by: number) => iso(Date.parse(at) + by);
const refuse = (status: number, message: string, code?: string) => Response.json({ message, code }, { status });
const LEFT = "Recurring occurrence not found";

/**
 * A series on a server that two people write to, with the rules of `service/items.ts` that matter to them: a changed
 * event becomes a single one when the repetition goes and takes the place of the first date, everything of a series
 * moves along with it, and a save for a repetition or a start that is another one by now is refused. `items` is the list
 * the calendar reads, and always holds what the server has.
 */
export const seriesServer = (
  items: CalendarItem[],
  first: Omit<Series, "everyDays"> & { everyDays: number },
  look: Omit<CalendarItem, "id" | "title">,
) => {
  const others = [...items];
  let series: Series[] = [{ ...first }];
  let changed: Changed[] = [];
  let made = 0;
  const rule = (one: Series) =>
    one.everyDays === null
      ? null
      : {
          rrule: `${one.everyDays === 7 ? "FREQ=WEEKLY" : `FREQ=DAILY;INTERVAL=${one.everyDays}`};COUNT=${one.count}`,
          dtstart: one.startsAt,
          exdate: [],
        };
  const datesOf = (one: Series) =>
    one.everyDays === null ? [] : Array.from({ length: one.count }, (_, index) => later(one.startsAt, index * one.everyDays! * DAY));
  const show = () => {
    const generated = series.flatMap((one): CalendarItem[] =>
      one.everyDays === null
        ? [{ ...look, id: one.id, title: one.title, startsAt: one.startsAt, endsAt: one.endsAt }]
        : datesOf(one)
            .filter((date) => !changed.some((event) => event.series === one.id && event.date === date))
            .map((date) => ({
              ...look,
              id: `${one.id}:${date}`,
              title: one.title,
              startsAt: date,
              endsAt: later(date, Date.parse(one.endsAt) - Date.parse(one.startsAt)),
              recurrence: rule(one),
              recurringEventId: one.id,
              recurrenceId: date,
              isRecurringInstance: true,
            })),
    );
    const alone = changed.map((event) => ({
      ...look,
      id: event.id,
      title: event.title,
      startsAt: event.startsAt,
      endsAt: event.endsAt,
      recurringEventId: event.series,
      recurrenceId: event.series && event.date,
    }));
    items.splice(0, items.length, ...others, ...generated, ...alone);
  };
  const move = (one: Series, startsAt: string, endsAt: string) => {
    const by = Date.parse(startsAt) - Date.parse(one.startsAt);
    for (const event of changed)
      if (event.series === one.id)
        Object.assign(event, { date: later(event.date, by), startsAt: later(event.startsAt, by), endsAt: later(event.endsAt, by) });
    Object.assign(one, { startsAt, endsAt });
  };
  const change = (seriesId: string, date: string, title: string, startsAt: string, endsAt: string) => {
    changed.push({ id: `Alone${++made}`, title, date, startsAt, endsAt, series: seriesId });
    show();
  };
  const answer = (id: string) => {
    const one = series.find((entry) => entry.id === id) ?? changed.find((entry) => entry.id === id);
    if (!one) return refuse(404, "Item not found");
    return Response.json({
      ...look,
      id,
      title: one.title,
      startsAt: one.startsAt,
      endsAt: one.endsAt,
      recurrence: "count" in one ? rule(one) : null,
      recurringEventId: "count" in one ? null : one.series,
      recurrenceId: "count" in one || !one.series ? null : one.date,
    });
  };
  show();
  return {
    change,
    /** Somebody sets the repetition to "Never" and saves. */
    removeRepetition: (id = first.id) => {
      const one = series.find((entry) => entry.id === id)!;
      const own = changed.find((event) => event.series === id && event.date === one.startsAt);
      if (own) Object.assign(one, { title: own.title, startsAt: own.startsAt, endsAt: own.endsAt });
      changed = changed.filter((event) => event !== own);
      for (const event of changed) if (event.series === id) event.series = null;
      one.everyDays = null;
      show();
    },
    /** Somebody makes the event that is left repeat as before. */
    setRepetition: (everyDays = first.everyDays, id = first.id) => {
      Object.assign(series.find((entry) => entry.id === id)!, { everyDays });
      show();
    },
    moveSeries: (by: number, id = first.id) => {
      const one = series.find((entry) => entry.id === id)!;
      move(one, later(one.startsAt, by), later(one.endsAt, by));
      show();
    },
    handle: (method: string, path: string, body: unknown): Response | undefined => {
      if (method === "POST" && path === "/items") {
        const sent = body as CreateItem;
        const one = series.find((entry) => entry.id === sent.recurringEventId);
        if (!one || !sent.recurrenceId || !datesOf(one).includes(iso(Date.parse(sent.recurrenceId)))) return refuse(400, LEFT);
        change(one.id, iso(Date.parse(sent.recurrenceId)), sent.title, sent.startsAt!, sent.endsAt!);
        return answer(`Alone${made}`);
      }
      const [, detailed, date] = /^\/items\/(\w+)\/detail\?recurrence_id=(.+)$/.exec(path) ?? [];
      if (detailed && date) {
        const one = series.find((entry) => entry.id === detailed);
        if (!one || !datesOf(one).includes(date)) return refuse(404, "Item not found");
        return Response.json({
          recurringContext: { isOverride: changed.some((event) => event.series === detailed && event.date === date) },
        });
      }
      const [, id, split] = /^\/items\/(\w+)(\/recurrence\/split)?$/.exec(path) ?? [];
      const one = series.find((entry) => entry.id === id);
      const alone = changed.find((entry) => entry.id === id);
      if (!id || (!one && !alone)) return undefined;
      if (method === "GET") return answer(id);
      if (split && one) {
        const sent = body as SplitRecurringItem;
        const index = datesOf(one).indexOf(iso(Date.parse(sent.recurrenceId)));
        if (index < 0) return refuse(404, LEFT);
        const next: Series = { ...one, id: `Next${++made}`, count: one.count - index };
        if (index === 0) series = series.filter((entry) => entry !== one);
        for (const event of changed) if (event.series === id && event.date >= sent.recurrenceId) event.series = next.id;
        Object.assign(next, { startsAt: iso(Date.parse(sent.recurrenceId)) });
        one.count = index;
        series.push(next);
        move(next, sent.startsAt, sent.endsAt);
        show();
        return answer(next.id);
      }
      if (method !== "PATCH") return undefined;
      const sent = body as UpdateItem;
      if (recurrenceConflicts(sent, one ? rule(one) : null, { timeZone: "Europe/Berlin" }))
        return refuse(409, "Start or repetition changed", "RECURRENCE_CONFLICT");
      if (one) move(one, sent.startsAt ?? one.startsAt, sent.endsAt ?? one.endsAt);
      else Object.assign(alone!, { startsAt: sent.startsAt ?? alone!.startsAt, endsAt: sent.endsAt ?? alone!.endsAt });
      show();
      return answer(id);
    },
    /** Every event of the series and what became of them, by day and time in Berlin. */
    events: () =>
      items
        .filter((item) => !others.includes(item))
        .map((item) => ({ title: item.title, startsAt: item.startsAt!, endsAt: item.endsAt! }))
        .sort((one, other) => one.startsAt.localeCompare(other.startsAt)),
  };
};
export type SeriesServer = ReturnType<typeof seriesServer>;
