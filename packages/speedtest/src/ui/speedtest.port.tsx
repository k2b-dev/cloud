import { For, type JSX, Show } from "solid-js";

/**
 * PORT of the approved mockup cloud-dev/u2-tools-mockup v1, screen speedtest (MOCKUP-PORT STANDARD): the mockup's
 * own markup, styled by `speedtest.port.css` under `.spd`. This module draws only: what behaves (the start, the
 * choices, the copy, the notices) comes in as slots, built with @k2b/ui.
 */

export type Sample = { x: number; y: number };

/** A semicircle from the left to the right end, filled up to `value` of `max`, with the reading inside it. */
const Gauge = (props: { value: number; max: number; text: string; label: string }) => {
  const share = () => Math.max(0, Math.min(1, props.max > 0 ? props.value / props.max : 0));
  const end = () => {
    const angle = Math.PI * (1 - share());
    return `${(120 + 90 * Math.cos(angle)).toFixed(2)} ${(130 - 90 * Math.sin(angle)).toFixed(2)}`;
  };
  return (
    <div class="spd-gauge">
      <svg viewBox="0 0 240 150" role="img" aria-label={`${props.text} ${props.label}`}>
        <path class="spd-track" d="M30 130 A90 90 0 0 1 210 130" />
        <Show when={share() > 0}>
          <path class="spd-arc" d={`M30 130 A90 90 0 0 1 ${end()}`} />
        </Show>
        <text class="spd-value" x="120" y="112" text-anchor="middle">
          {props.text}
        </text>
        <text class="spd-unit" x="120" y="134" text-anchor="middle">
          {props.label}
        </text>
      </svg>
    </div>
  );
};

/**
 * Text of a command or a terminal that breaks only between its words: each word stands whole in a span of its own
 * (a browser also breaks after a hyphen, which would split "--mode"); spaces and line ends stay as written.
 */
const Words = (props: { text: string }) => (
  <For each={props.text.split(/(\s+)/)}>{(part) => (/^\s*$/.test(part) ? part : <span class="spd-w">{part}</span>)}</For>
);

/** One figure of the strip: its sign and name, the value with its unit, and what it means. */
export type SpeedtestFigure = { icon: string; label: string; value: string; unit: string; note: string };

/** A line through its samples; a gap longer than `maxGap` seconds (a phase boundary) breaks it. */
const lines = (samples: readonly Sample[], x: (value: number) => number, y: (value: number) => number, maxGap: number) => {
  const parts: string[][] = [];
  let last: Sample | undefined;
  for (const sample of [...samples].sort((a, b) => a.x - b.x)) {
    if (!last || sample.x - last.x > maxGap) parts.push([]);
    parts.at(-1)!.push(`${x(sample.x).toFixed(1)},${y(sample.y).toFixed(1)}`);
    last = sample;
  }
  return parts.filter((part) => part.length > 1).map((part) => part.join(" "));
};

/** The throughput over time: download, upload and their ramp-up, on three quiet grid lines. */
const Course = (props: {
  download: readonly Sample[];
  upload: readonly Sample[];
  ramp: readonly Sample[];
  seconds: number;
  ceiling: number;
  start: string;
  end: string;
  label: string;
  empty: string;
}) => {
  const x = (value: number) => (props.seconds > 0 ? (value / props.seconds) * 800 : 0);
  const y = (value: number) => 150 - (props.ceiling > 0 ? (value / props.ceiling) * 130 : 0);
  const has = () => props.download.length + props.upload.length + props.ramp.length > 0;
  return (
    <div class="spd-course">
      <svg viewBox="0 0 800 160" preserveAspectRatio="none" role="img" aria-label={props.label}>
        <g class="spd-grid">
          <line x1="0" y1="20" x2="800" y2="20" />
          <line x1="0" y1="85" x2="800" y2="85" />
          <line x1="0" y1="150" x2="800" y2="150" />
        </g>
        <For each={lines(props.ramp, x, y, 0.6)}>{(points) => <polyline class="spd-ramp" points={points} />}</For>
        <For each={lines(props.download, x, y, 0.6)}>{(points) => <polyline class="spd-down" points={points} />}</For>
        <For each={lines(props.upload, x, y, 0.6)}>{(points) => <polyline class="spd-up" points={points} />}</For>
      </svg>
      <Show when={!has()}>
        <p class="spd-empty">{props.empty}</p>
      </Show>
      <div class="spd-axis" aria-hidden="true">
        <span>{props.start}</span>
        <span>{props.end}</span>
      </div>
    </div>
  );
};

/** The whole measurement as drawn: its statement, the gauge with its choice, the facts, the four figures, the course and the terminal. */
export const SpeedtestView = (props: {
  /** A failure or a limit, with its reason: above everything. */
  notice?: JSX.Element;
  /** What happens now; the live region of the measurement. */
  lead: string;
  /** While a test runs, the time left: it stays whole beside the phase, also on the phone. */
  left?: string;
  serverLabel: string;
  server: string;
  /** The mode's limit while idle or done, the time left while running. */
  note: string;
  /** The start, where the host has no head of its own for it. */
  start?: JSX.Element;
  gauge: { value: number; max: number; text: string; label: string };
  /** The choice of the duration. */
  mode: JSX.Element;
  modeNote: string;
  facts: { title: string; items: readonly { label: string; value: string }[] };
  /** Notes about the data, and the host's own. */
  notes: JSX.Element;
  figures: readonly SpeedtestFigure[];
  course: {
    title: string;
    hint: string;
    label: string;
    empty: string;
    download: readonly Sample[];
    upload: readonly Sample[];
    ramp: readonly Sample[];
    seconds: number;
    ceiling: number;
    start: string;
    end: string;
  };
  terminal: {
    title: string;
    hint: string;
    label: string;
    text: string;
    /** The JSON switch and the copy of the result. */
    actions: JSX.Element;
    /** The choice of the runtime, under the terminal. */
    run: JSX.Element;
    /** The command for that runtime, with its copy. */
    command: { label: string; text: string; copy: JSX.Element };
  };
}) => (
  <div class="spd" data-port="">
    <div class="spd-in" data-scroll-preserve="speedtest">
      {props.notice}
      <div class="spd-line">
        <span class="spd-lead" role="status">
          <span class="spd-phase">{props.lead}</span>
          <Show when={props.left}>
            {(left) => (
              <span class="spd-left">
                <span aria-hidden="true"> · </span>
                {left()}
              </span>
            )}
          </Show>
        </span>
        <span class="spd-server">
          {props.serverLabel} <b>{props.server}</b>
        </span>
        <span class="spd-sp" />
        <span class="spd-note">{props.note}</span>
        <Show when={props.start}>
          <span class="spd-start">{props.start}</span>
        </Show>
      </div>
      <div class="spd-split">
        <div class="spd-side">
          <div class="spd-meas">
            <Gauge {...props.gauge} />
            {props.mode}
            <p class="spd-tiny">{props.modeNote}</p>
          </div>
          <section class="spd-part">
            <h3>{props.facts.title}</h3>
            <dl class="spd-kv">
              <For each={props.facts.items}>
                {(item) => (
                  <>
                    <dt>{item.label}</dt>
                    <dd>{item.value}</dd>
                  </>
                )}
              </For>
            </dl>
          </section>
          <div class="spd-part spd-notes">{props.notes}</div>
        </div>
        <div class="spd-main">
          <dl class="spd-figs">
            <For each={props.figures}>
              {(figure) => (
                <div>
                  <dt>
                    <i class={`ti ti-${figure.icon}`} aria-hidden="true" />
                    {figure.label}
                  </dt>
                  <dd>
                    {figure.value} <small>{figure.unit}</small>
                  </dd>
                  <p>{figure.note}</p>
                </div>
              )}
            </For>
          </dl>
          <section class="spd-block">
            <h3>
              <span class="spd-title">{props.course.title}</span>
              <em>{props.course.hint}</em>
            </h3>
            <Course {...props.course} />
          </section>
          <section class="spd-block">
            <h3>
              <span class="spd-title">{props.terminal.title}</span>
              <em>{props.terminal.hint}</em>
              <span class="spd-end">{props.terminal.actions}</span>
            </h3>
            {/* the terminal scrolls by keyboard too */}
            <div class="spd-term" role="group" tabIndex={0} aria-label={props.terminal.label}>
              <pre>
                <Words text={props.terminal.text} />
              </pre>
            </div>
            <div class="spd-run">
              {props.terminal.run}
              {/* a command breaks only between its words, never inside a path or an address */}
              <dl class="spd-cmd">
                <dt>{props.terminal.command.label}</dt>
                <dd>
                  <code>
                    <Words text={props.terminal.command.text} />
                  </code>
                  {props.terminal.command.copy}
                </dd>
              </dl>
            </div>
          </section>
        </div>
      </div>
    </div>
  </div>
);
