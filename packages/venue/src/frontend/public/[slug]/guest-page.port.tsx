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
 * PORT of the approved mockup cloud-dev/w5-rest v1, page 1 (MOCKUP-PORT STANDARD, 29.11.): the guest page's content as
 * the mockup's own markup, styled by `styles/guest-page.port.css` under `.venue-guest`. The page places it in a
 * `Canvas`; the frame around it (MinimalLayout measure, Workspace accent, head, Cover) stays @k2b/ui. It reads without
 * a script: every part renders on the server.
 */

/** The hero's three lines: the statement (in the venue's ink while open), today's exception, and what comes next. */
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

/** A section head: its tinted sign, its title with the count on the same line, and a quiet note at its end. */
const SectionHead = (props: { icon: string; title: string; count?: number; note?: string }) => (
  <div class="vg-shead">
    <span class="vg-mark" aria-hidden="true">
      <i class={`ti ti-${props.icon}`} />
    </span>
    <h2>
      {props.title}
      <Show when={props.count !== undefined}>
        {" "}
        <em>{props.count}</em>
      </Show>
    </h2>
    <Show when={props.note}>{(note) => <span class="vg-note">{note()}</span>}</Show>
  </div>
);

/** Renders a section's Markdown as reading text (the page passes @k2b/ui's `Prose`, which owns safe Markdown). */
export type ProseOf = (markdown: string) => JSX.Element;

/** One section as guests see it, in the admin's order. */
const GuestSection = (props: { section: PublicSection; phone?: PhoneFormat; prose: ProseOf }) => {
  const kind = () => props.section.kind;
  return (
    <>
      <Show when={kind() === "notice"}>
        <div class="vg-ntc" role="note">
          <i class="ti ti-alert-triangle vg-sign" aria-hidden="true" />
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
              <div class="vg-measure">
                <SectionHead icon="tools-kitchen-2" title={props.section.title} count={items.length} />
                <ul class="vg-rows">
                  <For each={items}>
                    {(item) => (
                      <li class="vg-r">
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
                          <div class="vg-t1">{item.name}</div>
                          <Show when={item.description}>{(text) => <div class="vg-t2">{text()}</div>}</Show>
                          <Show when={item.info || item.allergens}>{(text) => <div class="vg-t3">{text()}</div>}</Show>
                        </div>
                        <Show when={item.price}>{(price) => <div class="vg-end">{price()}</div>}</Show>
                      </li>
                    )}
                  </For>
                </ul>
              </div>
            </section>
          );
        })()}
      </Show>
      <Show when={kind() === "markdown"}>
        <section class="vg-sec" aria-label={props.section.title}>
          <SectionHead icon="align-left" title={props.section.title} />
          {props.prose(sectionText(props.section, "markdown"))}
        </section>
      </Show>
      <Show when={kind() === "links"}>
        <section class="vg-sec" aria-label={props.section.title}>
          <div class="vg-measure">
            <SectionHead icon="link" title={props.section.title} />
            <ul class="vg-rows">
              <For each={guestLinks(props.section, props.phone)}>
                {(link) => (
                  <li>
                    <a class="vg-r vg-link" href={link.href}>
                      <span class="vg-mark vg-n" aria-hidden="true">
                        <i class={`ti ti-${link.icon}`} />
                      </span>
                      <div class="vg-txt">
                        <div class="vg-t1">{link.label}</div>
                        <div class="vg-t2">{link.target}</div>
                      </div>
                      <i class="ti ti-chevron-right vg-end" aria-hidden="true" />
                    </a>
                  </li>
                )}
              </For>
            </ul>
          </div>
        </section>
      </Show>
    </>
  );
};

type Window = { startTime: string; endTime: string; note: string | null };
type DayRow = { weekday: number; name: string; windows: Window[]; today: boolean; closedToday: boolean };

/**
 * The week's regular hours on one scale with no head row: each day, its windows as bars (a break is the gap between
 * them, a closed day an empty track) and in words; today tinted, its bars the strongest; the scale's axis under the
 * bars. Today's exception stands in today's row: a closure reads "Closed" in warn, a special opening shows its window.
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
  const rows = (): DayRow[] =>
    WEEK.map((weekday) => ({
      weekday,
      name: new Intl.DateTimeFormat(props.locale, { weekday: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2026, 0, 4 + weekday))),
      windows: windowsOf(weekday),
      today: weekday === todayWeekday(),
      closedToday: weekday === todayWeekday() && props.status.now.exception?.kind === "closed",
    }));
  return (
    <section class="vg-sec" aria-label={props.t.guestHours}>
      <SectionHead icon="clock" title={props.t.guestHours} />
      <ul class="vg-hours">
        <For each={rows()}>
          {(row) => {
            const notes = row.windows.flatMap((window) => (window.note ? [window.note] : [])).join(" · ");
            const words = row.windows.map((window) => formatClockRange(window.startTime, window.endTime));
            return (
              <li
                class={classes("vg-hr", row.today && "vg-today", words.length > 1 && !row.closedToday && "vg-split2")}
                aria-current={row.today ? "date" : undefined}
              >
                <span class="vg-d">
                  {row.name}
                  <Show when={notes}>
                    <small>{notes}</small>
                  </Show>
                </span>
                {/* the words beside the track say it all; the track is for the eye */}
                <span class="vg-range" aria-hidden="true">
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
                <Show when={!row.closedToday} fallback={<span class="vg-v vg-warn">{props.t.closed}</span>}>
                  <Show when={words.length > 0} fallback={<span class="vg-v vg-off">{props.t.closed}</span>}>
                    <span class="vg-v">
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
              </li>
            );
          }}
        </For>
      </ul>
      <div class="vg-axis" aria-hidden="true">
        <i />
        <div class="vg-sc">
          <For each={ticks()}>{(hour) => <span style={{ left: `${at(hour).toFixed(2)}%` }}>{hour}</span>}</For>
        </div>
        <i />
      </div>
    </section>
  );
};

/**
 * Closed days and special openings from tomorrow on: today stands in the hero only, so nothing is said twice. Each day:
 * its date, then its state with a dot (warn for a closure, grey for a special opening) and its reason after it.
 */
const ChangedHours = (props: { status: PublicStatus; t: VenueMessages; locale: string }) => {
  const changes = () => props.status.upcomingExceptions.filter((exception) => exception.date > props.status.now.date);
  return (
    <Show when={changes().length > 0}>
      <section class="vg-sec" aria-label={props.t.guestChangedHours}>
        <SectionHead
          icon="calendar-event"
          title={props.t.guestChangedHours}
          count={changes().length}
          note={props.t.guestChangedHoursWindow}
        />
        <ul class="vg-chg">
          <For each={changes()}>
            {(exception) => (
              <li class="vg-cr">
                <span class="vg-d">
                  {formatDateKey(exception.date, props.locale, { weekday: "short", day: "numeric", month: "short" })}
                </span>
                <span class="vg-v">
                  <span class={classes("vg-dot", exception.kind === "closed" && "vg-warn")} />
                  <span class="vg-why-text">
                    <b>
                      {exception.kind === "closed"
                        ? props.t.closed
                        : exception.startTime && exception.endTime
                          ? formatClockRange(exception.startTime, exception.endTime)
                          : props.t.specialOpeningKind}
                    </b>
                    <Show when={exception.note}>{(note) => ` · ${note()}`}</Show>
                  </span>
                </span>
              </li>
            )}
          </For>
        </ul>
      </section>
    </Show>
  );
};

/** Openings staffing adds, for venues whose shifts open them, in the changed hours' rows. */
const StaffedOpenings = (props: { status: PublicStatus; t: VenueMessages; locale: string }) => (
  <Show when={props.status.upcomingOpenings.length > 0}>
    <section class="vg-sec" aria-label={props.t.upcomingStaffedOpenings}>
      <SectionHead icon="users" title={props.t.upcomingStaffedOpenings} count={props.status.upcomingOpenings.length} />
      <ul class="vg-chg">
        <For each={props.status.upcomingOpenings}>
          {(opening) => (
            <li class="vg-cr">
              <span class="vg-d">{formatVenueDay(opening.startsAt, props.status.venue.timezone, props.locale)}</span>
              <span class="vg-v">
                <b>{formatVenueTimeRange(opening.startsAt, opening.endsAt, props.status.venue.timezone, props.locale)}</b>
              </span>
            </li>
          )}
        </For>
      </ul>
    </section>
  </Show>
);

/** The statement of now; without a banner above it, on a tint of the venue's colour. */
const HeroBlock = (props: { hero: Hero; tinted: boolean }) => (
  <div class={classes("vg-hero", props.tinted && "vg-tinted")}>
    <p class="vg-now">
      <span class={classes("vg-figure", !props.hero.open && "vg-neutral")}>{props.hero.figure}</span>
      <Show when={props.hero.beside}>{(beside) => <span class="vg-until">{beside()}</span>}</Show>
    </p>
    <Show when={props.hero.why}>
      {(why) => (
        <p class={classes("vg-why", why().tone === "app" && "vg-app")}>
          <span class={`vg-dot vg-${why().tone}`} />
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

/**
 * The page's content: the hero, the venue's description and sections in the admin's order, and beside them the week's
 * hours and the changed hours (under them on the phone). Without sections the hours follow the hero in one column.
 */
export const GuestBody = (props: GuestBodyProps): JSX.Element => {
  const status = () => props.status;
  const regular = () => status().venue.openMode !== "staffed" && status().openingRules.length > 0;
  const changed = () => status().upcomingExceptions.some((exception) => exception.date > status().now.date);
  const facts = () => regular() || changed() || status().upcomingOpenings.length > 0;
  const sections = () => status().sections.length > 0;
  const factsBlock = () => (
    <>
      <Show when={regular()}>
        <Hours status={status()} t={props.t} locale={props.locale} />
      </Show>
      <ChangedHours status={status()} t={props.t} locale={props.locale} />
      <StaffedOpenings status={status()} t={props.t} locale={props.locale} />
    </>
  );
  return (
    <div class="venue-guest">
      <div class={classes("vg-split", (!sections() || !facts()) && "vg-one")}>
        <div class="vg-main">
          <HeroBlock hero={props.hero} tinted={!status().venue.bannerBase64} />
          <Show when={status().venue.description}>
            {(text) => (
              <div class="vg-sec">
                <p class="vg-desc">{text()}</p>
              </div>
            )}
          </Show>
          <Show when={sections()} fallback={factsBlock()}>
            <For each={status().sections}>{(section) => <GuestSection section={section} phone={props.phone} prose={props.prose} />}</For>
          </Show>
        </div>
        <Show when={sections() && facts()}>
          <div class="vg-side">{factsBlock()}</div>
        </Show>
      </div>
    </div>
  );
};
