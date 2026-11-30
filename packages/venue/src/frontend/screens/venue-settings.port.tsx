import { For, type JSX, Show } from "solid-js";

/**
 * PORT of the approved mockup cloud-dev/v2-taste-study v2, screen b ("Standorte › Standorteinstellungen › Zeiten und
 * Schichten", target `venue-new`, approved 27.11.; MOCKUP-PORT STANDARD, 29.11.): the settings' object head and the
 * schedule tab as the mockup's own markup, styled by `styles/venue-settings.port.css` under `.venue-settings`. The
 * screen places each part in a `Canvas` inside its `Pane`; the buttons, menus and empty states come from @k2b/ui and
 * stand in its slots.
 */

export type PortSign = { icon: string; color?: string };

/** The symbol on a tint of its colour; the name always stands beside it, so it is decoration. */
const Mark = (props: { sign: PortSign; size: 28 | 40 }) => (
  <span class="vs-mark" data-size={props.size} style={{ "--vs-c": props.sign.color }} aria-hidden="true">
    <i class={`ti ti-${props.sign.icon}`} />
  </span>
);

/** One fact of the head: its label above, its value; `dot` marks open (green) or closed (grey). */
export type PortFact = { label: string; value: string; dot?: "open" | "closed" };
export type PortTab = { label: string; href: string; current: boolean };

/** The head of the settings: the venue's mark, name and line, its facts, and the areas as tabs under them. */
export const SettingsHeadPort = (props: {
  sign: PortSign;
  name: string;
  meta?: string;
  facts: PortFact[];
  tabsLabel: string;
  tabs: PortTab[];
}) => (
  <div class="venue-settings">
    <header class="vs-ohead">
      <div class="vs-orow">
        <Mark sign={props.sign} size={40} />
        <div class="vs-oname">
          <h1>{props.name}</h1>
          <Show when={props.meta}>{(meta) => <p class="vs-ometa">{meta()}</p>}</Show>
        </div>
        <dl class="vs-facts">
          <For each={props.facts}>
            {(fact) => (
              <div>
                <dt>{fact.label}</dt>
                <dd>
                  <Show when={fact.dot}>{(dot) => <span class="vs-dot" data-open={dot() === "open" ? "" : undefined} />}</Show>
                  {fact.value}
                </dd>
              </div>
            )}
          </For>
        </dl>
      </div>
      <nav class="vs-tabs" aria-label={props.tabsLabel}>
        <For each={props.tabs}>
          {(tab) => (
            <a href={tab.href} aria-current={tab.current ? "page" : undefined}>
              {tab.label}
            </a>
          )}
        </For>
      </nav>
    </header>
  </div>
);

/** A section of the schedule: its title with the count after it, the line that says what it holds, its one action. */
export const SchedulePort = (props: { children: JSX.Element }) => (
  <div class="venue-settings">
    <div class="vs-body">{props.children}</div>
  </div>
);

export const SectionPort = (props: { title: string; count?: string; desc?: string; action?: JSX.Element; children: JSX.Element }) => (
  <section class="vs-sec" aria-label={props.title}>
    <div class="vs-shead">
      <div class="vs-tt">
        <h2>
          {props.title}
          <Show when={props.count}>
            <em>{props.count}</em>
          </Show>
        </h2>
        <Show when={props.desc}>{(desc) => <p class="vs-desc">{desc()}</p>}</Show>
      </div>
      {props.action}
    </div>
    <div class="vs-content">{props.children}</div>
  </section>
);

/** One opening of the week: the day (only on its first opening), the times, its bar on the day's scale. */
export type PortWeekRow = {
  key: string;
  day?: string;
  today?: string;
  time: string;
  /** Where the bar stands on the scale from 06:00 to 24:00, in per cent; none for a closed day. */
  bar?: { left: number; width: number; today: boolean };
  menu?: JSX.Element;
};

/** The week as bars on one scale (mockup .wk): who reads it sees the open hours at a glance, a closed day quiet. */
export const WeekPort = (props: { label: string; scale: string[]; rows: PortWeekRow[]; hints: string[] }) => (
  <>
    <div class="vs-wk vs-wk-head" aria-hidden="true">
      <span />
      <span />
      <span class="vs-scale">
        <For each={props.scale}>{(mark) => <span>{mark}</span>}</For>
      </span>
      <span />
    </div>
    <ul class="vs-rows" aria-label={props.label}>
      <For each={props.rows}>
        {(row) => (
          <li class="vs-wk" data-closed={row.bar ? undefined : ""}>
            <span class="vs-d">
              {row.day}
              <Show when={row.today}>
                {(today) => (
                  <span class="vs-badge" data-tone="app">
                    {today()}
                  </span>
                )}
              </Show>
            </span>
            <span class="vs-t">{row.time}</span>
            <span class="vs-track" aria-hidden="true">
              <Show when={row.bar}>
                {(bar) => <i data-today={bar().today ? "" : undefined} style={{ left: `${bar().left}%`, width: `${bar().width}%` }} />}
              </Show>
            </span>
            <span class="vs-end">{row.menu}</span>
          </li>
        )}
      </For>
    </ul>
    <For each={props.hints}>{(hint) => <p class="vs-hint">{hint}</p>}</For>
  </>
);

/** A day that differs: its date as a tile, its name and line, what it is as a badge, its menu. */
export type PortException = {
  key: string;
  month: string;
  day: string;
  name: string;
  meta: string;
  badge: string;
  tone?: "app";
  menu: JSX.Element;
};

export const ExceptionsPort = (props: { label: string; rows: PortException[] }) => (
  <ul class="vs-rows" aria-label={props.label}>
    <For each={props.rows}>
      {(row) => (
        <li class="vs-r">
          <span class="vs-datetile" aria-hidden="true">
            <small>{row.month}</small>
            <b>{row.day}</b>
          </span>
          <div class="vs-main">
            <span class="vs-nm">{row.name}</span>
            <span class="vs-meta">{row.meta}</span>
          </div>
          <div class="vs-end">
            <span class="vs-badge" data-tone={row.tone}>
              {row.badge}
            </span>
            {row.menu}
          </div>
        </li>
      )}
    </For>
  </ul>
);

/** A shift: its mark, name, when (weekday and times), the people it needs, its menu; a paused one says so. */
export type PortShift = {
  key: string;
  sign: PortSign;
  name: string;
  day: string;
  time: string;
  need: string;
  paused?: string;
  menu: JSX.Element;
};

export const ShiftsPort = (props: { label: string; columns: { shift: string; when: string; need: string }; rows: PortShift[] }) => (
  <>
    <div class="vs-shiftrow vs-shiftrow-head" aria-hidden="true">
      <span />
      <span>{props.columns.shift}</span>
      <span>{props.columns.when}</span>
      <span>{props.columns.need}</span>
      <span />
    </div>
    <ul class="vs-rows" aria-label={props.label}>
      <For each={props.rows}>
        {(row) => (
          <li class="vs-shiftrow" data-paused={row.paused ? "" : undefined}>
            <Mark sign={row.sign} size={28} />
            <span class="vs-nm">
              {row.name}
              <Show when={row.paused}>{(paused) => <span class="vs-badge">{paused()}</span>}</Show>
            </span>
            <span class="vs-when">
              <b>{row.day}</b>
              {row.time}
            </span>
            <span class="vs-need">{row.need}</span>
            <span class="vs-end">{row.menu}</span>
          </li>
        )}
      </For>
    </ul>
  </>
);
