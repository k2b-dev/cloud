import { For, type JSX, Show } from "solid-js";
import {
  type OpeningRule,
  type PublicMenuItem,
  PublicMenuItemSchema,
  type PublicSection,
  type PublicStatus,
  publicLinkHref,
} from "../../../contracts";
import type { VenueMessages } from "../../../messages";
import { formatClockRange, formatDateKey, formatVenueDay, formatVenueTimeRange } from "../../../time-format";

/**
 * PORT of the approved mockup cloud-dev/core-besucherseiten-v2 v3, motif 26 (MOCKUP-PORT STANDARD): the guest page's
 * content as the mockup's own markup, styled by `styles/guest-page.port.css` under `.venue-guest`. It stands in the
 * column of the Empfang frame (`MinimalLayout reception`), which draws the venue's plate (sign, name, "Rate") above it
 * and the quiet footer below. It reads without a script: every part renders on the server.
 */

/** The status's three lines: the statement (in the venue's ink while open), today's exception, and what comes next. */
export type Hero = { figure: string; open?: boolean; beside?: string; why?: { text: string; tone: "warn" | "app" }; next?: string };

/** Writes a stored phone number for reading, such as `+49 30 12345678`; the server passes it, so no page script grows. */
export type PhoneFormat = (stored: string) => string;

/** A class list from its parts, without the empty ones, so the server writes exactly the classes that apply. */
const classes = (...parts: (string | false)[]) => parts.filter(Boolean).join(" ");

/** Weekdays in visitor order: Monday first, Sunday last. */
const WEEK = [1, 2, 3, 4, 5, 6, 0] as const;

/** Hours of a clock time such as `17:30` (17.5); `24:00` is the end of the day. */
const hours = (time: string) => Number(time.slice(0, 2)) + Number(time.slice(3, 5)) / 60;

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

type GuestLink = { label: string; href: string; target: string; icon: string };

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

/**
 * A section head: its title in the row's weight on a line of its own, an optional quiet sign before it and the count
 * or a quiet note after it, on the title's baseline.
 */
const SectionHead = (props: { icon?: string; title: string; count?: number | string }) => (
  <h2 class="vg-head">
    <Show when={props.icon}>{(icon) => <i class={`ti ti-${icon()}`} aria-hidden="true" />}</Show>
    <span class="vg-title">{props.title}</span>
    <Show when={props.count !== undefined}>
      <span class="vg-count">{props.count}</span>
    </Show>
  </h2>
);

/** Renders a section's Markdown as reading text (the page passes @k2b/ui's `Prose`, which owns safe Markdown). */
export type ProseOf = (markdown: string) => JSX.Element;

/** A notice, a menu or a text, as guests see it in the main column, in the admin's order. */
const GuestSection = (props: { section: PublicSection; prose: ProseOf }) => {
  const kind = () => props.section.kind;
  return (
    <>
      <Show when={kind() === "notice"}>
        <div class="vg-note" role="note">
          <i class="ti ti-alert-triangle" aria-hidden="true" />
          <div>
            <b>{props.section.title}</b>
            <p>{sectionText(props.section, "text") || sectionText(props.section, "markdown")}</p>
          </div>
        </div>
      </Show>
      <Show when={kind() === "menu"}>
        {(() => {
          const items = menuItems(props.section);
          // when one item has a picture, every row leads with one (or the menu's sign), so the text edge never jumps
          const pictures = items.some((item) => item.image);
          return (
            <section class="vg-sec" aria-label={props.section.title}>
              <SectionHead icon="tools-kitchen-2" title={props.section.title} count={items.length} />
              <ul class="vg-menu">
                <For each={items}>
                  {(item) => (
                    <li class={classes("vg-mr", pictures && "vg-pic")}>
                      <Show when={pictures}>
                        <Show
                          when={item.image}
                          fallback={
                            <span class="vg-thumb vg-ph" aria-hidden="true">
                              <i class="ti ti-tools-kitchen-2" />
                            </span>
                          }
                        >
                          {(image) => (
                            <span class="vg-thumb">
                              <img src={image()} alt="" />
                            </span>
                          )}
                        </Show>
                      </Show>
                      <div class="vg-txt">
                        <div class="vg-n">{item.name}</div>
                        <Show when={item.description}>{(text) => <div class="vg-d">{text()}</div>}</Show>
                        <Show when={item.info || item.allergens}>{(text) => <div class="vg-d">{text()}</div>}</Show>
                      </div>
                      <Show when={item.price}>{(price) => <div class="vg-p">{price()}</div>}</Show>
                    </li>
                  )}
                </For>
              </ul>
            </section>
          );
        })()}
      </Show>
      <Show when={kind() === "markdown"}>
        <section class="vg-sec" aria-label={props.section.title}>
          <SectionHead icon="align-left" title={props.section.title} />
          <div class="vg-prose">{props.prose(sectionText(props.section, "markdown"))}</div>
        </section>
      </Show>
    </>
  );
};

/** A links section in the side column: each link a row with its sign on a quiet square, its target and a chevron. */
const LinksSection = (props: { section: PublicSection; phone?: PhoneFormat }) => (
  <section class="vg-sec" aria-label={props.section.title}>
    <SectionHead icon="link" title={props.section.title} />
    <ul class="vg-links">
      <For each={guestLinks(props.section, props.phone)}>
        {(link) => (
          <li>
            <a class="vg-row" href={link.href}>
              <span class="vg-mark" aria-hidden="true">
                <i class={`ti ti-${link.icon}`} />
              </span>
              <span class="vg-txt">
                <span class="vg-n">{link.label}</span>
                <span class="vg-d">{link.target}</span>
              </span>
              <i class="ti ti-chevron-right vg-go" aria-hidden="true" />
            </a>
          </li>
        )}
      </For>
    </ul>
  </section>
);

type Window = { startTime: string; endTime: string; note: string | null };
type DayRow = { name: string; long: string; windows: Window[]; today: boolean; closedToday: boolean };

/**
 * The words of a day's windows: one window in full (`08:00–15:00`); several on full hours in short on one line
 * (`08–15, 17–20`), as the mockup writes them; several with minutes one under the other.
 */
const dayWords = (windows: readonly Window[]): string[] =>
  windows.length > 1 && windows.every((window) => window.startTime.endsWith(":00") && window.endTime.endsWith(":00"))
    ? [windows.map((window) => formatClockRange(window.startTime.slice(0, 2), window.endTime.slice(0, 2))).join(", ")]
    : windows.map((window) => formatClockRange(window.startTime, window.endTime));

/**
 * The week's regular hours on one scale with no head row: each day by its short name, its windows as bars (a break is
 * the gap between them, a closed day an empty track) and in words; today tinted; the scale's axis under the bars.
 * Today's exception stands in today's row: a closure reads "Closed" in warn, a special opening shows its window.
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
  // the scale starts at 6, or earlier for a venue that opens before
  const from = () => Math.min(6, ...[...rules(), ...(special() ? [special()!] : [])].map((rule) => Math.floor(hours(rule.startTime))));
  const at = (hour: number) => ((hour - from()) / (24 - from())) * 100;
  const ticks = () => [from(), ...[12, 18].filter((hour) => hour - from() >= 3), 24];
  const day = (weekday: number, style: "short" | "long") =>
    new Intl.DateTimeFormat(props.locale, { weekday: style, timeZone: "UTC" }).format(new Date(Date.UTC(2026, 0, 4 + weekday)));
  const rows = (): DayRow[] =>
    WEEK.map((weekday) => ({
      // "Mo", as the mockup writes it: the short name without its dot
      name: day(weekday, "short").replace(/\.$/, ""),
      long: day(weekday, "long"),
      windows: windowsOf(weekday),
      today: weekday === todayWeekday(),
      closedToday: weekday === todayWeekday() && props.status.now.exception?.kind === "closed",
    }));
  return (
    <section class="vg-sec" aria-label={props.t.guestHours}>
      <SectionHead title={props.t.guestHours} />
      <ul class="vg-hours">
        <For each={rows()}>
          {(row) => {
            const notes = row.windows.flatMap((window) => (window.note ? [window.note] : [])).join(" · ");
            const words = dayWords(row.windows);
            return (
              <li class={classes("vg-hr", row.today && "vg-today")} aria-current={row.today ? "date" : undefined}>
                <abbr class="vg-day" title={row.long}>
                  {row.name}
                </abbr>
                {/* the words beside the track say it all; the track is for the eye */}
                <span class="vg-bar" aria-hidden="true">
                  <Show when={!row.closedToday}>
                    <For each={row.windows}>
                      {(window) => (
                        <i
                          style={{
                            left: `${at(hours(window.startTime)).toFixed(2)}%`,
                            right: `${(100 - at(hours(window.endTime))).toFixed(2)}%`,
                          }}
                        />
                      )}
                    </For>
                  </Show>
                </span>
                <Show when={!row.closedToday} fallback={<span class="vg-t vg-warn">{props.t.closed}</span>}>
                  <Show when={words.length > 0} fallback={<span class="vg-t vg-off">{props.t.closed}</span>}>
                    <span class="vg-t">
                      <For each={words}>
                        {(word, index) => (
                          <>
                            <Show when={index() > 0}>
                              <br />
                            </Show>
                            {word}
                          </>
                        )}
                      </For>
                    </span>
                  </Show>
                </Show>
                <Show when={notes}>
                  <small class="vg-hnote">{notes}</small>
                </Show>
              </li>
            );
          }}
        </For>
      </ul>
      <div class="vg-scale" aria-hidden="true">
        <i />
        <div class="vg-ticks">
          <For each={ticks()}>{(hour) => <span style={{ left: `${at(hour).toFixed(2)}%` }}>{hour}</span>}</For>
        </div>
        <i />
      </div>
    </section>
  );
};

/**
 * Closed days and special openings from tomorrow on: today stands in the status only, so nothing is said twice. Each
 * day: its date, then its state (a closure in warn) and its reason after it.
 */
const ChangedHours = (props: { status: PublicStatus; t: VenueMessages; locale: string }) => {
  const changes = () => props.status.upcomingExceptions.filter((exception) => exception.date > props.status.now.date);
  return (
    <Show when={changes().length > 0}>
      <section class="vg-sec" aria-label={props.t.guestChangedHours}>
        <SectionHead title={props.t.guestChangedHours} count={props.t.guestChangedHoursWindow} />
        <ul class="vg-chg">
          <For each={changes()}>
            {(exception) => (
              <li class="vg-cr">
                <span class="vg-date">
                  {formatDateKey(exception.date, props.locale, { weekday: "short", day: "numeric", month: "short" })}
                </span>
                <span class="vg-what">
                  <Show
                    when={exception.kind === "closed"}
                    fallback={
                      exception.startTime && exception.endTime
                        ? formatClockRange(exception.startTime, exception.endTime)
                        : props.t.specialOpeningKind
                    }
                  >
                    <b>{props.t.closed}</b>
                  </Show>
                  <Show when={exception.note}>{(note) => ` · ${note()}`}</Show>
                </span>
              </li>
            )}
          </For>
        </ul>
      </section>
    </Show>
  );
};

/** Openings staffing adds, for venues whose shifts open them, as rows like the changed hours. */
const StaffedOpenings = (props: { status: PublicStatus; t: VenueMessages; locale: string }) => (
  <Show when={props.status.upcomingOpenings.length > 0}>
    <section class="vg-sec" aria-label={props.t.upcomingStaffedOpenings}>
      <SectionHead title={props.t.upcomingStaffedOpenings} count={props.status.upcomingOpenings.length} />
      <ul class="vg-chg">
        <For each={props.status.upcomingOpenings}>
          {(opening) => (
            <li class="vg-cr">
              <span class="vg-date">{formatVenueDay(opening.startsAt, props.status.venue.timezone, props.locale)}</span>
              <span class="vg-what">
                {formatVenueTimeRange(opening.startsAt, opening.endsAt, props.status.venue.timezone, props.locale)}
              </span>
            </li>
          )}
        </For>
      </ul>
    </section>
  </Show>
);

/** The statement of now on a tint of the venue's colour: the state large, its time beside it, then what comes next. */
const StatusBlock = (props: { hero: Hero }) => (
  <div class="vg-status">
    <p class="vg-big">
      <span class={classes("vg-figure", !props.hero.open && "vg-neutral")}>{props.hero.figure}</span>
      <Show when={props.hero.beside}>{(beside) => <span class="vg-until">{beside()}</span>}</Show>
    </p>
    <Show when={props.hero.why}>
      {(why) => (
        <p class={`vg-why vg-${why().tone}`}>
          <span class="vg-dot" />
          {why().text}
        </p>
      )}
    </Show>
    <Show when={props.hero.next}>{(next) => <p class="vg-next">{next()}</p>}</Show>
  </div>
);

export type GuestBodyProps = {
  status: PublicStatus;
  hero: Hero;
  t: VenueMessages;
  locale: string;
  phone?: PhoneFormat;
  prose: ProseOf;
};

/** Whether the side column has something to show: the week, changed hours, staffed openings or links. */
export const guestHasSide = (status: PublicStatus) =>
  (status.venue.openMode !== "staffed" && status.openingRules.length > 0) ||
  status.upcomingExceptions.some((exception) => exception.date > status.now.date) ||
  status.upcomingOpenings.length > 0 ||
  status.sections.some((section) => section.kind === "links");

/**
 * The page's content: the venue's name for assistive technology (the plate above says it to the eye), the status, the
 * description and the notices, menus and texts in the admin's order; beside them the week, the changed hours and the
 * links (under them on the phone). Without anything for the side the main column stands alone.
 */
export const GuestBody = (props: GuestBodyProps): JSX.Element => {
  const status = () => props.status;
  const regular = () => status().venue.openMode !== "staffed" && status().openingRules.length > 0;
  return (
    <div class="venue-guest">
      <h1 class="vg-sr">{status().venue.name}</h1>
      <div class={classes("vg-split", !guestHasSide(status()) && "vg-one")}>
        <div class="vg-main">
          <StatusBlock hero={props.hero} />
          <Show when={status().venue.description}>{(text) => <p class="vg-desc">{text()}</p>}</Show>
          <For each={status().sections.filter((section) => section.kind !== "links")}>
            {(section) => <GuestSection section={section} prose={props.prose} />}
          </For>
        </div>
        <Show when={guestHasSide(status())}>
          <div class="vg-side">
            <Show when={regular()}>
              <Hours status={status()} t={props.t} locale={props.locale} />
            </Show>
            <ChangedHours status={status()} t={props.t} locale={props.locale} />
            <StaffedOpenings status={status()} t={props.t} locale={props.locale} />
            <For each={status().sections.filter((section) => section.kind === "links")}>
              {(section) => <LinksSection section={section} phone={props.phone} />}
            </For>
          </div>
        </Show>
      </div>
    </div>
  );
};

/**
 * The page that reveals nothing (mockup motif 23): a quiet sign, the title, one sentence and the way to Venues across
 * the column (the page passes the @k2b/ui button).
 */
export const GuestGone = (props: { title: string; text: string; action: JSX.Element }): JSX.Element => (
  <div class="venue-guest vg-gone">
    <span class="vg-gone-mark" aria-hidden="true">
      <i class="ti ti-building-store" />
    </span>
    <h1>{props.title}</h1>
    <p class="vg-lede">{props.text}</p>
    <div class="vg-wide">{props.action}</div>
  </div>
);
