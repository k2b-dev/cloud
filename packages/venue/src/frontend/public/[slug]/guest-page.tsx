import { Bar, Button, Canvas, Cover, Empty, Pane, Prose, pageAccent, RecordHead, useLocale, Workspace } from "@k2b/ui/v2";
import { type JSX, Show } from "solid-js";
import type { PublicStatus, PublicWindow } from "../../../contracts";
import { type VenueMessages, venueMessages } from "../../../messages";
import { formatClockRange, formatVenueTime } from "../../../time-format";
import { GuestBody, type Hero, type PhoneFormat } from "./guest-page.port";

/**
 * The venue's page for guests without an account, ported from the approved mockup (cloud-dev/w5-rest v1, MOCKUP-PORT
 * STANDARD): the venue's sign and name with "Rate" as the one task, the banner, the hero that says now in one statement
 * ("Open until 15:00") with what comes next, the venue's sections in the admin's order, and beside them the week's
 * hours on one scale and the changed hours of the next 30 days. @k2b/ui gives the frame (Workspace accent, head, Cover);
 * the content is the mockup's own markup in a Canvas (`guest-page.port.tsx`). It renders on the server only: reading
 * needs no script.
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

/** The venue's sign and name, and its one task. */
export const Head = (props: { status: PublicStatus; feedbackUrl?: string; t: VenueMessages }) => (
  <Bar
    start={
      // a place leads with its square mark: its logo, or its icon on its colour; a long name takes two lines on the phone
      <RecordHead
        name={props.status.venue.name}
        wrap
        mark={{
          icon: venueIconName(props.status.venue.icon),
          color: props.status.venue.accentColor,
          image: props.status.venue.logoBase64 ?? undefined,
        }}
      />
    }
    end={
      <Show when={props.feedbackUrl}>
        {(href) => (
          <Button variant="primary" href={href()} keep>
            {props.t.guestRate}
          </Button>
        )}
      </Show>
    }
  />
);

export type GuestPageProps = {
  status: PublicStatus;
  /** Where "Rate" leads while the venue takes feedback. */
  feedbackUrl: string;
  /** Writes phone numbers for reading; without it they show as stored. */
  phone?: PhoneFormat;
};

/**
 * The measure the layout gives the guest page (`MinimalLayout measure`): the wide card of a page while the venue's
 * sections stand beside its hours, the narrow card of one column without them, and for the page that reveals nothing,
 * so a wide card never stands with an empty half.
 */
export const guestMeasure = (status: PublicStatus | null): "page" | "task" => (status && status.sections.length > 0 ? "page" : "task");

/**
 * The guest page of a venue: one `Workspace` in the venue's colour (`accent`; a stored value that is no hex colour
 * leaves the app's), the banner under the head, and the mockup's content in a Canvas.
 */
export const GuestPage = (props: GuestPageProps): JSX.Element => {
  const locale = useLocale();
  const t = () => venueMessages.resolve([locale()]).t;
  const status = () => props.status;
  return (
    <Workspace
      static
      accent={pageAccent(status().venue.accentColor)}
      head={<Head status={status()} feedbackUrl={status().venue.feedbackEnabled ? props.feedbackUrl : undefined} t={t()} />}
    >
      <Pane label={status().venue.name}>
        {/* the venue's banner across both columns, under the head; without one nothing stands here */}
        <Cover src={status().venue.bannerBase64 ?? undefined} alt="" />
        <Canvas label={status().venue.name}>
          <GuestBody
            status={status()}
            hero={heroOf(status(), t(), locale())}
            t={t()}
            locale={locale()}
            phone={props.phone}
            prose={(markdown) => <Prose markdown={markdown} />}
          />
        </Canvas>
      </Pane>
    </Workspace>
  );
};

/** The same page for every unknown or switched-off venue, so it reveals nothing. */
export const GuestUnavailable = (): JSX.Element => {
  const locale = useLocale();
  const t = () => venueMessages.resolve([locale()]).t;
  return (
    <Workspace static>
      <Pane label={t().publicUnavailable} center>
        <Empty icon="building-store" text={t().guestPageUnavailable} action={{ label: t().guestOpenVenues, href: "/app/venue" }} />
      </Pane>
    </Workspace>
  );
};
