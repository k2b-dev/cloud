import type { CapabilityResult, DashboardWidgetSize } from "@k2b/cloud/contracts";
import { venueMessages } from "./messages";
import { formatVenueDateTime } from "./time-format";

/** Today's shifts the answer lists: three fit the medium tile, six the large one and every other caller. */
export const TODAY_SHIFTS_LIMIT: Readonly<Record<DashboardWidgetSize, number>> = { small: 0, medium: 3, large: 6 };
/** The most shifts of two weeks the tile reads, as many as a Venue shift list returns at once. */
export const TODAY_SHIFTS_READ = 100;

export type VenueToday = {
  name: string;
  icon: string;
  timezone: string;
  href: string;
  /** `null` while the venue shows no public status. */
  status: { open: boolean; label: string; todayLabel: string; activeWindowLabel: string | null } | null;
  /** Today's shifts the venue plans people for. */
  shifts: readonly { title: string; startsAt: string; endsAt: string; assigned: number; needed: number }[];
  /** People still needed over the coming two weeks; `null` with more than {@link TODAY_SHIFTS_READ} shifts then. */
  freeSpots: number | null;
  nextShift: { startsAt: string } | null;
};
type Answer = Pick<CapabilityResult<unknown>, "summary" | "links" | "view" | "widget">;
type Block = NonNullable<Answer["view"]>["blocks"][number];

/** The hours under the status: while open the window that is open now, whatever opened it; otherwise today's regular hours. */
export const todayHours = (status: VenueToday["status"]): string | null =>
  status && (status.open ? status.activeWindowLabel : status.todayLabel);

/**
 * A venue's day: whether it is open, then who is still missing, then the person's next shift. Small shows the status
 * alone, medium adds the shifts or free spots, large and every other caller the next shift.
 */
export const venueTodayAnswer = (
  venue: VenueToday,
  options: { locale: string | undefined; size: DashboardWidgetSize | undefined },
): Answer => {
  const { locale, t } = venueMessages.resolve(options.locale ? [options.locale] : []);
  const size = options.size ?? "large";
  const clock = (iso: string) =>
    new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: venue.timezone }).format(
      new Date(iso),
    );
  const status: Block = {
    kind: "Status",
    items: [{ tone: venue.status?.open ? "ok" : "neutral", text: venue.status?.label ?? t.widgetStatusUnavailable }],
  };
  const planned = size !== "small" && venue.shifts.length > 0;
  const blocks: Block[] = planned
    ? [
        {
          kind: "List",
          items: venue.shifts.slice(0, TODAY_SHIFTS_LIMIT[size]).map((shift, index) => ({
            id: String(index),
            title: shift.title.slice(0, 200),
            when: `${clock(shift.startsAt)}–${clock(shift.endsAt)}`,
            staff: { filled: Math.min(shift.assigned, shift.needed, 24), total: Math.min(shift.needed, 24) },
            href: venue.href,
          })),
          row: { id: ["id"], title: ["title"], meta: ["when"], units: ["staff"], href: ["href"] },
        },
      ]
    : [status];
  if (size !== "small" && !planned)
    blocks.push(
      venue.freeSpots === null
        ? // too many shifts to count: one quiet sentence under the hours, never a sum of some of them
          { kind: "List", items: [], row: { id: ["id"], title: ["title"] }, empty: `${t.widgetTooManyShifts}.` }
        : { kind: "Figure", value: String(venue.freeSpots), text: t.widgetFreeSpots({ count: venue.freeSpots }) },
    );
  if (size === "large")
    blocks.push({
      kind: "List",
      items: venue.nextShift
        ? [
            {
              id: "next",
              title: t.widgetNextShift,
              when: formatVenueDateTime(venue.nextShift.startsAt, venue.timezone, locale),
              sign: "ti ti-calendar-event",
              href: venue.href,
            },
          ]
        : [],
      row: { id: ["id"], title: ["title"], subtitle: ["when"], icon: ["sign"], href: ["href"] },
      empty: `${t.widgetNoUpcoming}.`,
    });
  const short = venue.shifts.find((shift) => shift.assigned < shift.needed);
  const note = planned ? (venue.status?.label ?? t.widgetVenue) : venue.status ? todayHours(venue.status) : t.widgetNoStatus;
  return {
    ...(short ? { summary: t.widgetShiftShort({ shift: short.title, count: short.needed - short.assigned }) } : {}),
    links: [{ rel: "open", href: venue.href }],
    view: { version: 1, blocks },
    widget: {
      title: venue.name.slice(0, 80),
      ...(/^ti ti-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(venue.icon) ? { icon: venue.icon } : {}),
      ...(note ? { note: note.slice(0, 120) } : {}),
    },
  };
};
