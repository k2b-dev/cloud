import { For, type JSX, Show } from "solid-js";

/**
 * PORT of the approved mockup cloud-dev/settings-headings-study v2, variant `ob` ("Übersicht B · Deine nächsten
 * Schichten", MOCKUP-PORT STANDARD, 29.11.): the overview's content as the mockup's own markup, styled by
 * `styles/venue-overview.port.css` under `.venue-overview`. The screen places it in a `Canvas` inside its `Pane`; the
 * faces, the create button and the empty states come from @k2b/ui and stand in its slots.
 */

/** A venue's sign: its symbol on a tint of its colour, as the sidebar shows it. */
export type PortSign = { icon: string; color: string };

export type PortShift = {
  id: string;
  href: string;
  /** "20:00–00:00", in the venue's time zone. */
  time: string;
  title: string;
  venue: string;
  sign: PortSign;
  /** The people along, as faces; nothing when the person works alone. */
  faces?: JSX.Element;
};

export type PortDay = { key: string; name: string; date: string; shifts: PortShift[] };

export type PortVenue = { id: string; href: string; name: string; sign: PortSign; open: boolean; state: string };

/** The symbol on its tint; the name always stands beside it, so it is decoration. */
const Sign = (props: { sign: PortSign; size: 22 | 24 }) => (
  <span class="vo-sq" data-size={props.size} style={{ "--vo-c": props.sign.color }} aria-hidden="true">
    <i class={`ti ti-${props.sign.icon}`} />
  </span>
);

/** A quiet way further, such as "Weitere Schichten bei Kellerbar" or "Weitere Standorte". */
export type PortLink = { label: string; href: string };

export const VenueOverviewPort = (props: {
  title: string;
  /** "5 Schichten in den nächsten 14 Tagen, an 4 Standorten"; nothing when there is no shift. */
  sub?: string;
  days: PortDay[];
  /** Stands where the days stand while there are none. */
  noShifts?: JSX.Element;
  moreShifts?: PortLink;
  venuesTitle: string;
  create: JSX.Element;
  venues: PortVenue[];
  /** Stands where the venues stand while there are none. */
  noVenues?: JSX.Element;
  moreVenues?: PortLink;
}) => (
  <div class="venue-overview">
    <div class="vo-agenda">
      <h1>{props.title}</h1>
      <Show when={props.sub}>{(sub) => <p class="vo-sub">{sub()}</p>}</Show>
      <Show when={props.days.length > 0} fallback={props.noShifts}>
        <For each={props.days}>
          {(day) => (
            <section class="vo-day" aria-label={day.name}>
              <div class="vo-d">
                <b>{day.name}</b>
                <small>{day.date}</small>
              </div>
              <ul>
                <For each={day.shifts}>
                  {(shift) => (
                    <li>
                      <a class="vo-shift" href={shift.href}>
                        <span class="vo-t">{shift.time}</span>
                        <Sign sign={shift.sign} size={22} />
                        <b>{shift.title}</b>
                        <small>{shift.venue}</small>
                        <Show when={shift.faces}>
                          <span class="vo-who">{shift.faces}</span>
                        </Show>
                      </a>
                    </li>
                  )}
                </For>
              </ul>
            </section>
          )}
        </For>
        <Show when={props.moreShifts}>
          {(more) => (
            <a class="vo-more" href={more().href}>
              {more().label}
              <i class="ti ti-chevron-right" aria-hidden="true" />
            </a>
          )}
        </Show>
      </Show>
      <section aria-labelledby="vo-venues-title">
        <div class="vo-sect">
          <h2 id="vo-venues-title">{props.venuesTitle}</h2>
          {props.create}
        </div>
        <Show when={props.venues.length > 0} fallback={props.noVenues}>
          <ul class="vo-vlist">
            <For each={props.venues}>
              {(venue) => (
                <li>
                  <a class="vo-vrow" href={venue.href}>
                    <Sign sign={venue.sign} size={24} />
                    <b>{venue.name}</b>
                    <small>
                      <span class="vo-dot" data-open={venue.open ? "" : undefined} aria-hidden="true" />
                      {venue.state}
                    </small>
                  </a>
                </li>
              )}
            </For>
          </ul>
          <Show when={props.moreVenues}>
            {(more) => (
              <a class="vo-more" href={more().href}>
                {more().label}
                <i class="ti ti-chevron-right" aria-hidden="true" />
              </a>
            )}
          </Show>
        </Show>
      </section>
    </div>
  </div>
);
