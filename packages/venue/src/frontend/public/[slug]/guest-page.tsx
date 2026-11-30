import type { MinimalLayoutProps } from "@k2b/cloud/ssr";
import { Button, Prose, useLocale } from "@k2b/ui/v2";
import type { JSX } from "solid-js";
import type { PublicStatus, PublicWindow } from "../../../contracts";
import { type VenueMessages, venueMessages } from "../../../messages";
import { formatClockRange, formatVenueTime } from "../../../time-format";
import { GuestBody, guestHasSide, type Hero, type PhoneFormat } from "./guest-page.port";

/**
 * The venue's page for guests without an account, ported from the approved mockup (cloud-dev/core-besucherseiten-v2
 * v3, motif 26, MOCKUP-PORT STANDARD). It stands in the Empfang frame (`MinimalLayout reception`): the venue's plate on
 * top (its sign in its colour, its name and "Rate" as the one task, see `guestReception`), the content in one wide
 * column, the operator quiet in the footer. The content is the mockup's own markup (`guest-page.port.tsx`): the status
 * that says now in one statement ("Open until 15:00") with what comes next, the description and the venue's sections in
 * the admin's order, and beside them the week's hours on one scale, the changed hours of the next 30 days and the
 * links. It renders on the server only: reading needs no script.
 */

/** The end of a window as the venue's clock says it: the midnight that ends a day is `24:00`, as in the week's hours. */
const endTime = (iso: string, timeZone: string, locale: string) => {
  const time = formatVenueTime(iso, timeZone, locale);
  return time === "00:00" ? "24:00" : time;
};

const ranges = (windows: readonly PublicWindow[], timeZone: string, locale: string) =>
  windows
    .map((window) => formatClockRange(formatVenueTime(window.startsAt, timeZone, locale), endTime(window.endsAt, timeZone, locale)))
    .join(", ");

/** "Monday" within the coming week, "Monday, Nov 30" further ahead or with `withDate`. */
const dayName = (iso: string, today: string, timeZone: string, locale: string, withDate = false) => {
  const date = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
  const soon = Date.parse(`${date}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`) < 7 * 86_400_000;
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    weekday: "long",
    ...(soon && !withDate ? {} : { day: "numeric", month: "short" }),
  }).format(new Date(iso));
};

const isTomorrow = (window: PublicWindow, tomorrow: readonly PublicWindow[]) => tomorrow.some((each) => each.startsAt === window.startsAt);

/** The hero of `status.now` in the visitor's words. */
export const heroOf = (status: PublicStatus, t: VenueMessages, locale: string): Hero => {
  const { now, venue } = status;
  const zone = venue.timezone;
  const time = (iso: string) => formatVenueTime(iso, zone, locale);
  const exception = now.exception;
  const why: Hero["why"] =
    exception?.kind === "closed"
      ? {
          text: [
            now.regular.length > 0 ? t.guestInstead({ window: ranges(now.regular, zone, locale) }) : t.guestClosedToday,
            exception.note,
          ]
            .filter(Boolean)
            .join(" · "),
          tone: "warn",
        }
      : exception?.kind === "open" && exception.startTime && exception.endTime
        ? {
            text: [t.specialOpening({ window: formatClockRange(exception.startTime, exception.endTime) }), exception.note]
              .filter(Boolean)
              .join(" · "),
            tone: "app",
          }
        : status.spontaneousOpen
          ? { text: t.spontaneousOpen, tone: "app" }
          : undefined;
  // "Monday from 08:00" or "tomorrow from 08:00": the next opening after today
  const from = (window: PublicWindow) =>
    isTomorrow(window, now.tomorrow)
      ? t.guestTomorrowFrom({ time: time(window.startsAt) })
      : t.guestDayFrom({ day: dayName(window.startsAt, now.date, zone, locale), time: time(window.startsAt) });
  const capital = (text: string) => text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);

  if (now.state === "open") {
    const later = now.today.find((window) => now.until !== null && Date.parse(window.startsAt) > Date.parse(now.until));
    const next = later
      ? t.guestAgainFrom({ time: time(later.startsAt) })
      : now.tomorrow.length > 0
        ? t.guestTomorrow({ windows: ranges(now.tomorrow, zone, locale) })
        : [t.guestTomorrowClosed, now.next ? capital(from(now.next)) : undefined].filter(Boolean).join(" · ");
    return {
      figure: t.open,
      open: true,
      beside: now.until ? t.guestUntil({ time: endTime(now.until, zone, locale) }) : undefined,
      why,
      next,
    };
  }
  if (now.state === "later") {
    // `today` holds the windows still to come: the first one is when the venue opens
    const opens = now.today[0];
    return {
      figure: opens ? t.guestOpensAt({ time: time(opens.startsAt) }) : t.closed,
      why,
      next: [t.guestToday({ windows: ranges(now.today, zone, locale) }), now.next ? capital(from(now.next)) : undefined]
        .filter(Boolean)
        .join(" · "),
    };
  }
  return {
    figure: exception?.kind === "closed" ? t.guestClosedToday : t.closed,
    why,
    next: now.next
      ? isTomorrow(now.next, now.tomorrow)
        ? t.guestOpensTomorrow({ time: time(now.next.startsAt) })
        : t.guestOpensOn({ day: dayName(now.next.startsAt, now.date, zone, locale, true), time: time(now.next.startsAt) })
      : t.noUpcomingOpening,
  };
};

/**
 * The Tabler name of a venue's icon as `Mark` takes it: Venue stores the classes (`ti ti-cup`), so the name is the
 * `ti-` class without its prefix; a stored value without one leads with Venue's own sign.
 */
export const venueIconName = (icon: string) => icon.match(/(?:^|\s)ti-([a-z0-9-]+)(?:\s|$)/)?.[1] ?? "building-carousel";

type Reception = NonNullable<MinimalLayoutProps["reception"]>;
type Plate = NonNullable<Reception["plate"]>;

/** The venue's own plate in the Empfang frame: its sign (its logo, or its icon on its colour) and its name. */
const venuePlate = (status: PublicStatus): Plate => ({
  name: status.venue.name,
  mark: {
    icon: venueIconName(status.venue.icon),
    image: status.venue.logoBase64 ?? undefined,
    color: status.venue.accentColor || undefined,
  },
});

/**
 * The frame of the guest page (`MinimalLayout reception`): the venue's plate with "Rate" as the page's one primary
 * while the venue takes feedback, in the wide column while the side has the week, changed hours or links beside the
 * content, else in the document column, so a wide column never stands with an empty half. An unknown venue gets the
 * operator's plate and the narrow column of the page that reveals nothing.
 */
export const guestReception = (status: PublicStatus | null, feedbackUrl: string, t: VenueMessages): Reception =>
  status
    ? {
        width: guestHasSide(status) ? "wide" : "document",
        plate: {
          ...venuePlate(status),
          ...(status.venue.feedbackEnabled ? { action: { label: t.guestRate, href: feedbackUrl, icon: "star" } } : {}),
        },
      }
    : { width: "form" };

/**
 * The frame of the feedback page: the venue's plate with the state of now as its quiet line ("Open until 15:00"), in
 * the form's column; an unknown venue gets the operator's plate.
 */
export const feedbackReception = (status: PublicStatus | null, t: VenueMessages, locale: string): Reception => {
  if (!status) return { width: "form" };
  const hero = heroOf(status, t, locale);
  return { width: "form", plate: { ...venuePlate(status), meta: [hero.figure, hero.beside].filter(Boolean).join(" ") } };
};

export type GuestPageProps = {
  status: PublicStatus;
  /** Phone numbers for reading; without it they show as stored. */
  phone?: PhoneFormat;
};

/** The guest page's content in the Empfang frame's column; the venue's colour comes from the frame's plate. */
export const GuestPage = (props: GuestPageProps): JSX.Element => {
  const locale = useLocale();
  const t = () => venueMessages.resolve([locale()]).t;
  return (
    <GuestBody
      status={props.status}
      hero={heroOf(props.status, t(), locale())}
      t={t()}
      locale={locale()}
      phone={props.phone}
      prose={(markdown) => <Prose markdown={markdown} />}
    />
  );
};

/** The same page for every unknown or switched-off venue, so it reveals nothing, with the way to Venues. */
export const GuestUnavailable = (): JSX.Element => {
  const locale = useLocale();
  const t = () => venueMessages.resolve([locale()]).t;
  return (
    <div class="venue-guest vg-gone">
      <span class="vg-gone-mark" aria-hidden="true">
        <i class="ti ti-building-store" />
      </span>
      <h1>{t().guestPageUnavailableTitle}</h1>
      <p class="vg-lede">{t().guestPageUnavailable}</p>
      <div class="vg-wide">
        <Button href="/app/venue">{t().guestOpenVenues}</Button>
      </div>
    </div>
  );
};
