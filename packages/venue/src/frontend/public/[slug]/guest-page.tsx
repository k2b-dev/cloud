import {
  Band,
  Bar,
  Button,
  Chip,
  Cover,
  Empty,
  Facts,
  Icon,
  Inline,
  Notice,
  Pane,
  Prose,
  RangeBar,
  RecordHead,
  Row,
  type RowLines,
  Section,
  Table,
  Text,
  useLocale,
  Workspace,
} from "@k2b/ui/v2";
import { For, type JSX, Match, Show, Switch } from "solid-js";
import {
  type OpeningRule,
  type PublicMenuItem,
  PublicMenuItemSchema,
  type PublicSection,
  type PublicStatus,
  type PublicWindow,
  publicLinkHref,
} from "../../../contracts";
import { type VenueMessages, venueMessages } from "../../../messages";
import { formatClockRange, formatDateKey, formatVenueDay, formatVenueTime, formatVenueTimeRange } from "../../../time-format";

/**
 * The venue's page for guests without an account, as the approved mockup draws it: the venue's sign and name with
 * "Rate" as the one task, the hero that says now in one statement ("Open until 15:00") with what comes next, the
 * venue's sections in the admin's order, and beside them the week's hours on one scale and the changed hours of the
 * next 30 days. It renders on the server only: reading needs no script.
 */

/** Weekdays in visitor order: Monday first, Sunday last. */
const WEEK = [1, 2, 3, 4, 5, 6, 0] as const;

/** Hours of a clock time such as `17:30` (17.5); `24:00` is the end of the day. */
const hours = (time: string) => Number(time.slice(0, 2)) + Number(time.slice(3, 5)) / 60;

/** The end of a window as the venue's clock says it: the midnight that ends a day is `24:00`, as in the week's hours. */
const endTime = (iso: string, timeZone: string, locale: string) => {
  const time = formatVenueTime(iso, timeZone, locale);
  return time === "00:00" ? "24:00" : time;
};

const ranges = (windows: readonly PublicWindow[], timeZone: string, locale: string) =>
  windows
    .map((window) => formatClockRange(formatVenueTime(window.startsAt, timeZone, locale), endTime(window.endsAt, timeZone, locale)))
    .join(", ");

/** The hero's three lines: the statement (in the venue's ink while open), today's exception, and what comes next. */
type Hero = { figure: string; open?: boolean; beside?: string; why?: { text: string; tone: "warn" | "app" }; next?: string };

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

const sectionText = (section: PublicSection, key: "markdown" | "text"): string => {
  const value = section.content[key];
  return typeof value === "string" ? value : "";
};

const sectionList = (section: PublicSection, key: "items" | "links"): unknown[] => {
  const value = section.content[key];
  return Array.isArray(value) ? value : [];
};

/** The menu's valid items; the server already left out those outside their dates. */
const menuItems = (section: PublicSection): PublicMenuItem[] =>
  sectionList(section, "items").flatMap((raw) => {
    const parsed = PublicMenuItemSchema.safeParse(raw);
    return parsed.success ? [parsed.data] : [];
  });

/**
 * A menu row, as the mockup draws it: the name, under it the description, and under that the info or allergens in the
 * quiet line, each where it has words. A row of three lines cuts its name with "…" where a one- or two-line row wraps it.
 */
const menuLines = (item: PublicMenuItem): RowLines => {
  const [second, third] = [item.description, item.info || item.allergens].filter((line): line is string => Boolean(line));
  return third ? [item.name, second!, third] : second ? [item.name, second] : [item.name];
};

type GuestLink = { label: string; href: string; target: string; icon: string };

/** Writes a stored phone number for reading, such as `+49 30 12345678`; the server passes it, so no page script grows. */
export type PhoneFormat = (stored: string) => string;

/** Words of a link to a place on a map: a site plan, directions, an address, a map service. */
const PLACE = /\b(?:lageplan|anfahrt|wegbeschreibung|adresse|standort|stadtplan|maps?|address|directions|location|openstreetmap)\b/i;

/**
 * A link's quiet sign by its kind: phone, mail, a place (a site plan or map, by its label or its address), a page on
 * this Cloud, or the web. Venue stores a link as its label and address only, so these are the kinds there are.
 */
export const linkIcon = (href: string, label = "") =>
  href.startsWith("tel:")
    ? "phone"
    : href.startsWith("mailto:")
      ? "mail"
      : PLACE.test(label) || PLACE.test(href.replace(/[/._?=&-]+/g, " "))
        ? "map-pin"
        : href.startsWith("/")
          ? "link"
          : "world";

/**
 * What a link row names under its label: a path on this Cloud as it is; a web page by its site, with its one path step
 * where it has exactly one, because that names an account (`instagram.example/campuscafenord`); a mail address; a phone
 * number written for reading where the server can.
 */
export const linkTarget = (href: string, phone?: PhoneFormat): string => {
  if (href.startsWith("/")) return href;
  const url = new URL(href);
  if (url.protocol === "http:" || url.protocol === "https:") {
    const steps = url.pathname.split("/").filter(Boolean);
    return steps.length === 1 ? `${url.host}/${steps[0]}` : url.host;
  }
  const address = decodeURIComponent(url.pathname);
  return url.protocol === "tel:" && phone ? phone(address) : address;
};

/** The section's links that visitors can follow, by the rule that saving a section enforces. */
const guestLinks = (section: PublicSection, phone?: PhoneFormat): GuestLink[] =>
  sectionList(section, "links").flatMap((raw) => {
    const link = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const href = typeof link.href === "string" ? publicLinkHref(link.href) : null;
    if (!href) return [];
    const target = linkTarget(href, phone);
    const label = typeof link.label === "string" && link.label.trim() ? link.label.trim() : target;
    return [{ label, href, target, icon: linkIcon(href, label) }];
  });

/** One section as guests see it, in the admin's order. */
const GuestSection = (props: { section: PublicSection; color: string; phone?: PhoneFormat }) => (
  <Switch>
    <Match when={props.section.kind === "notice"}>
      <Notice tone="warn" title={props.section.title}>
        {sectionText(props.section, "text") || sectionText(props.section, "markdown")}
      </Notice>
    </Match>
    <Match when={props.section.kind === "menu"}>
      {(() => {
        const items = menuItems(props.section);
        // when one item has a picture, every row leads with one (or the menu's sign), so the text edge never jumps
        const pictures = items.some((item) => item.image);
        // the rows stand in the reading measure, so the prices end with the text, not at the column's edge
        // k2b-ui gap: Section has no `lines` (or List `divided`): rule 9 takes the quiet line between a section's rows,
        // which the mockup draws between dishes and between links; and Row has no `wrap` for a three-line row, which cuts
        // its title with "…" where the mockup wraps a long dish name
        return (
          <Section icon="tools-kitchen-2" color={props.color} title={props.section.title} count={items.length} measure>
            <For each={items}>
              {(item) => (
                <Row
                  lines={menuLines(item)}
                  strong
                  mark={pictures ? { icon: "tools-kitchen-2", color: props.color, image: item.image ?? undefined } : undefined}
                  end={item.price ? <Text weight="medium">{item.price}</Text> : undefined}
                />
              )}
            </For>
          </Section>
        );
      })()}
    </Match>
    <Match when={props.section.kind === "markdown"}>
      <Section icon="align-left" color={props.color} title={props.section.title} measure>
        <Prose markdown={sectionText(props.section, "markdown")} />
      </Section>
    </Match>
    <Match when={props.section.kind === "links"}>
      {/* each link leads with its sign on a quiet square (a Mark without a colour) and ends with the way on */}
      <Section icon="link" color={props.color} title={props.section.title} measure>
        <For each={guestLinks(props.section, props.phone)}>
          {(link) => (
            <Row
              mark={{ icon: link.icon }}
              strong
              lines={[link.label, link.target]}
              href={link.href}
              end={<Icon name="chevron-right" tone="subtle" />}
            />
          )}
        </For>
      </Section>
    </Match>
  </Switch>
);

type Window = { startTime: string; endTime: string; note: string | null };
type DayRow = { key: string; weekday: number; name: string; windows: Window[]; today: boolean; closedToday: boolean };

/**
 * The week's regular hours on one scale, today in the app's tint. Today's exception stands in today's row: a closure
 * reads "Closed" in warn, a special opening shows its own window.
 */
const Hours = (props: { status: PublicStatus; t: VenueMessages; locale: string }) => {
  const rules = () => props.status.openingRules;
  const todayWeekday = () => new Date(`${props.status.now.date}T12:00:00Z`).getUTCDay();
  const special = (): Window | undefined => {
    const exception = props.status.now.exception;
    return exception?.kind === "open" && exception.startTime && exception.endTime
      ? { startTime: exception.startTime, endTime: exception.endTime, note: null }
      : undefined;
  };
  const windowsOf = (weekday: number): Window[] => {
    const today = special();
    if (today && weekday === todayWeekday()) return [today];
    return rules()
      .filter((rule: OpeningRule) => rule.weekday === weekday)
      .sort((a, b) => a.startTime.localeCompare(b.startTime));
  };
  const from = () => Math.min(6, ...[...rules(), ...(special() ? [special()!] : [])].map((rule) => Math.floor(hours(rule.startTime))));
  const rows = (): DayRow[] =>
    WEEK.map((weekday) => ({
      key: String(weekday),
      weekday,
      name: new Intl.DateTimeFormat(props.locale, { weekday: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2026, 0, 4 + weekday))),
      windows: windowsOf(weekday),
      today: weekday === todayWeekday(),
      closedToday: weekday === todayWeekday() && props.status.now.exception?.kind === "closed",
    }));
  const words = (row: DayRow) => row.windows.map((window) => formatClockRange(window.startTime, window.endTime));
  // k2b-ui gap: Table has no way to leave out its head row (the mockup's week needs none: day, bar and times say
  // themselves), and neither Table nor RangeBar draws the scale's axis (6 · 12 · 18 · 24) under a column of bars: until
  // then the head row, with the scale in the bar column's title
  return (
    <Section icon="clock" color={props.status.venue.accentColor} title={props.t.guestHours}>
      <Table
        label={props.t.guestHours}
        rows={rows()}
        rowKey={(row) => row.key}
        current={rows().find((row) => row.today)?.key}
        columns={[
          {
            title: props.t.guestDay,
            width: { fixed: 112 },
            cell: (row) => {
              const notes = row.windows.flatMap((window) => (window.note ? [window.note] : [])).join(" · ");
              return notes ? { lines: [row.name, notes] } : row.name;
            },
          },
          {
            title: props.t.guestScale({ from: from(), to: 24 }),
            // each window of the day on the one track, a break as the gap between them; a closed day keeps an empty track;
            // the bars take the page's accent, today's the strongest
            cell: (row) => (
              <RangeBar
                ranges={row.closedToday ? [] : row.windows.map((window) => ({ from: hours(window.startTime), to: hours(window.endTime) }))}
                domain={[from(), 24]}
                decorative
              />
            ),
          },
          {
            title: props.t.guestTimes,
            width: { fixed: 112 },
            align: "end",
            cell: (row) =>
              row.closedToday ? (
                <Text tone="warn" weight="medium">
                  {props.t.closed}
                </Text>
              ) : row.windows.length === 0 ? (
                <Text muted>{props.t.closed}</Text>
              ) : words(row).length > 1 ? (
                { lines: words(row) as [string, string] }
              ) : (
                words(row)[0]!
              ),
          },
        ]}
      />
    </Section>
  );
};

/** Closed days and special openings from tomorrow on: today stands in the hero only, so nothing is said twice. */
const ChangedHours = (props: { status: PublicStatus; t: VenueMessages; locale: string }) => {
  const changes = () => props.status.upcomingExceptions.filter((exception) => exception.date > props.status.now.date);
  // each day: its date, then its state as a dot and its words, with the reason under them
  // k2b-ui gap: Section has no quiet note at the end of its head (Group's `meta`), where the mockup says "nächste 30
  // Tage": until then the sentence under the head; Chip `status` has no neutral state, the grey dot of a special
  // opening: until then `ok`; a Facts value keeps one line, so the reason stands as its `hint` under the words instead
  // of after them; and Facts stacks its labels in a narrow column, where the mockup keeps the date on the left at 390
  return (
    <Show when={changes().length > 0}>
      <Section
        icon="calendar-event"
        color={props.status.venue.accentColor}
        title={props.t.guestChangedHours}
        count={changes().length}
        summary={props.t.guestChangedHoursWindow}
      >
        <Facts
          items={changes().map((exception) => ({
            label: formatDateKey(exception.date, props.locale, { weekday: "short", day: "numeric", month: "short" }),
            value: (
              <Chip status={exception.kind === "closed" ? "warn" : "ok"} quiet>
                {exception.kind === "closed"
                  ? props.t.closed
                  : exception.startTime && exception.endTime
                    ? formatClockRange(exception.startTime, exception.endTime)
                    : props.t.specialOpeningKind}
              </Chip>
            ),
            // the reason under the words, where it wraps whole (a value of Facts keeps one line)
            hint: exception.note ?? undefined,
          }))}
        />
      </Section>
    </Show>
  );
};

/** Openings staffing adds, for venues whose shifts open them. */
const StaffedOpenings = (props: { status: PublicStatus; t: VenueMessages; locale: string }) => (
  <Show when={props.status.upcomingOpenings.length > 0}>
    <Section
      icon="users"
      color={props.status.venue.accentColor}
      title={props.t.upcomingStaffedOpenings}
      count={props.status.upcomingOpenings.length}
    >
      <Facts
        items={props.status.upcomingOpenings.map((opening) => ({
          label: formatVenueDay(opening.startsAt, props.status.venue.timezone, props.locale),
          value: formatVenueTimeRange(opening.startsAt, opening.endsAt, props.status.venue.timezone, props.locale),
        }))}
      />
    </Section>
  </Show>
);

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

/** The statement of now, in the main column under the head; without a banner above it, on a tint of the venue's colour. */
const HeroBand = (props: { hero: Hero; tinted: boolean }) => (
  // k2b-ui gap: G4 hero 30/34 (TI): until then the lead type, the largest v2 offers; the hero's room comes with it (the
  // mockup: about 20 px above, 24 below, the next line close under the figure), where Band has its fixed 12 px and 8 px
  <Band tone={props.tinted ? "app" : undefined}>
    <Inline>
      <Text type="lead" weight="strong" tone={props.hero.open ? "app" : undefined}>
        {props.hero.figure}
      </Text>
      <Show when={props.hero.beside}>{(beside) => <Text type="lead">{beside()}</Text>}</Show>
    </Inline>
    <Show when={props.hero.why}>
      {(why) => (
        <Text tone={why().tone} weight="medium">
          {why().text}
        </Text>
      )}
    </Show>
    <Show when={props.hero.next}>{(next) => <Text muted>{next()}</Text>}</Show>
  </Band>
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
 * leaves the app's), two columns where the sections need room beside the hours.
 */
export const GuestPage = (props: GuestPageProps): JSX.Element => {
  const locale = useLocale();
  const t = () => venueMessages.resolve([locale()]).t;
  const status = () => props.status;
  const color = () => status().venue.accentColor;
  const hero = () => heroOf(status(), t(), locale());
  const regular = () => status().venue.openMode !== "staffed" && status().openingRules.length > 0;
  const facts = () => (
    <>
      <Show when={regular()}>
        <Hours status={status()} t={t()} locale={locale()} />
      </Show>
      <ChangedHours status={status()} t={t()} locale={locale()} />
      <StaffedOpenings status={status()} t={t()} locale={locale()} />
    </>
  );
  const description = () => (
    <Show when={status().venue.description}>
      {(text) => (
        <Band>
          <Text type="body">{text()}</Text>
        </Band>
      )}
    </Show>
  );
  return (
    <Workspace
      accent={color()}
      head={<Head status={status()} feedbackUrl={status().venue.feedbackEnabled ? props.feedbackUrl : undefined} t={t()} />}
    >
      <Pane label={status().venue.name}>
        {/* the venue's banner across both columns, under the head; without one nothing stands here */}
        <Cover src={status().venue.bannerBase64 ?? undefined} alt="" />
        <Show
          when={status().sections.length > 0}
          fallback={
            <>
              <HeroBand hero={hero()} tinted={!status().venue.bannerBase64} />
              {description()}
              {facts()}
            </>
          }
        >
          <Pane.Split>
            <Pane label={t().today}>
              <HeroBand hero={hero()} tinted={!status().venue.bannerBase64} />
              {description()}
              <For each={status().sections}>{(section) => <GuestSection section={section} color={color()} phone={props.phone} />}</For>
            </Pane>
            <Pane side label={t().guestHours} width={{ fixed: 360 }}>
              {facts()}
            </Pane>
          </Pane.Split>
        </Show>
      </Pane>
    </Workspace>
  );
};

/** The same page for every unknown or switched-off venue, so it reveals nothing. */
export const GuestUnavailable = (): JSX.Element => {
  const locale = useLocale();
  const t = () => venueMessages.resolve([locale()]).t;
  return (
    <Workspace>
      <Pane label={t().publicUnavailable} center>
        <Empty icon="building-store" text={t().guestPageUnavailable} action={{ label: t().guestOpenVenues, href: "/app/venue" }} />
      </Pane>
    </Workspace>
  );
};
