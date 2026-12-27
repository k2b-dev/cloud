import { createMemo, createUniqueId, For, Index, type JSX, Show } from "solid-js";
import { curve, type Point } from "./curve";
import { createMotion } from "./motion";

/**
 * PORT of the approved mockup cloud-dev/u2-tools-mockup v1, screen speedtest (MOCKUP-PORT STANDARD): the mockup's
 * own markup, styled by `speedtest.port.css` under `.spd`. This module draws only: what behaves (the start, the
 * choices, the copy, the notices) comes in as slots, built with @k2b/ui.
 */

/** A calm value of the course, and whether it belongs to the ramp-up. */
export type Sample = { x: number; y: number; ramp: boolean };

/** One scale up to 10 Gbit/s, logarithmic, so the arc never falls while the speed rises. */
const share = (speed: number | null) => (speed === null ? 0 : Math.min(1, Math.log10(1 + Math.max(0, speed)) / 4));

/**
 * A semicircle from the left to the right end, filled up to `share`, with the reading inside it. The reading is an
 * output that is not announced: the statement above says what happens, and the number moves too often to be read out.
 */
const Gauge = (props: { share: number; text: string; unit?: string; name: string; label: string }) => {
  const end = () => {
    const angle = Math.PI * (1 - props.share);
    return `${(120 + 90 * Math.cos(angle)).toFixed(2)} ${(130 - 90 * Math.sin(angle)).toFixed(2)}`;
  };
  return (
    <output class="spd-gauge" aria-live="off">
      <svg viewBox="0 0 240 150" role="img" aria-label={props.name}>
        <path class="spd-track" d="M30 130 A90 90 0 0 1 210 130" />
        <Show when={props.share > 0}>
          <path class="spd-arc" d={`M30 130 A90 90 0 0 1 ${end()}`} />
        </Show>
        <Show
          when={props.unit}
          fallback={
            <text class="spd-value" x="120" y="112" text-anchor="middle">
              {props.text}
            </text>
          }
        >
          {(unit) => (
            // a figure with its unit keeps one width, so more or fewer digits move nothing
            <foreignObject x="0" y="72" width="240" height="52">
              <div class="spd-reading">
                <span class="spd-value">{props.text}</span>
                <span class="spd-ms">{unit()}</span>
              </div>
            </foreignObject>
          )}
        </Show>
        <text class="spd-unit" x="120" y="134" text-anchor="middle">
          {props.label}
        </text>
      </svg>
    </output>
  );
};

/** One figure of the strip: its sign and name, the value with its unit, and what it means. */
export type SpeedtestFigure = {
  icon: string;
  label: string;
  value: string;
  /** Room the value keeps, so that what follows it stays in place while it changes. */
  width?: string;
  unit: string;
  note: string;
};

/** The throughput over time: download, upload and their ramp-up, on three quiet grid lines. */
const Course = (props: {
  download: readonly Sample[];
  upload: readonly Sample[];
  seconds: number;
  ceiling: number;
  /** The second the lines are drawn up to; `null` draws all of them. */
  reveal: number | null;
  start: string;
  end: string;
  label: string;
  empty: string;
}) => {
  const clip = createUniqueId();
  const x = (value: number) => (props.seconds > 0 ? (value / props.seconds) * 800 : 0);
  // While the height still grows to its new step, it never falls below what keeps a drawn point inside the plot.
  const height = createMemo(() => {
    const drawn = [...props.download, ...props.upload].filter((sample) => props.reveal === null || sample.x <= props.reveal + 0.5);
    return Math.max(props.ceiling, ...drawn.map((sample) => sample.y / 1.1));
  });
  const y = (value: number) => 150 - (height() > 0 ? (value / height()) * 130 : 0);
  /** The ramp-up and the measured part of one phase: one curve, cut at its first measured point. */
  const lines = (samples: readonly Sample[]) => {
    const points = samples.map((sample): Point => [x(sample.x), y(sample.y)]);
    const measured = samples.findIndex((sample) => !sample.ramp);
    return measured < 0 ? { ramp: curve(points), measured: "" } : { ramp: curve(points, 0, measured), measured: curve(points, measured) };
  };
  const download = createMemo(() => lines(props.download));
  const upload = createMemo(() => lines(props.upload));
  const has = () => props.download.length + props.upload.length > 0;
  return (
    <div class="spd-course">
      <svg viewBox="0 0 800 160" preserveAspectRatio="none" role="img" aria-label={props.label}>
        <clipPath id={clip}>
          <rect x="0" y="0" width={props.reveal === null ? 810 : x(props.reveal)} height="160" />
        </clipPath>
        <g class="spd-grid">
          <line x1="0" y1="20" x2="800" y2="20" />
          <line x1="0" y1="85" x2="800" y2="85" />
          <line x1="0" y1="150" x2="800" y2="150" />
        </g>
        <g clip-path={props.reveal === null ? undefined : `url(#${clip})`}>
          <For each={[download().ramp, upload().ramp].filter(Boolean)}>{(d) => <path class="spd-ramp" d={d} />}</For>
          <Show when={download().measured}>{(d) => <path class="spd-down" d={d()} />}</Show>
          <Show when={upload().measured}>{(d) => <path class="spd-up" d={d()} />}</Show>
        </g>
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
  /**
   * `speed` is the gauge's Mbit/s, `null` while it shows the ping or nothing: the arc stays empty then. A `unit`
   * stands beside the figure.
   */
  gauge: { speed: number | null; text: string; label: string; unit?: string };
  /** A speed on its way to the next one. */
  running: (value: number) => string;
  /** Whether the arc, the number and the course glide to new values; otherwise they stand at once. */
  glide: boolean;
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
    seconds: number;
    ceiling: number;
    start: string;
    end: string;
  };
  terminal: {
    title: string;
    hint: string;
    /** The command and its output: @k2b/ui's `Code terminal`, whose button copies the command. */
    code: JSX.Element;
    /** The JSON switch and the copy of the result. */
    actions: JSX.Element;
    /** Under the terminal, quiet: the runtime the command is for (the terminal's first line). */
    run: JSX.Element;
  };
}) => {
  const target = createMemo(() => ({
    share: share(props.gauge.speed),
    speed: props.gauge.speed,
    ceiling: props.course.ceiling,
    seconds: Math.max(0, props.course.download.at(-1)?.x ?? 0, props.course.upload.at(-1)?.x ?? 0),
    glide: props.glide,
  }));
  const motion = createMotion(target);
  const moving = () => motion.speed();
  return (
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
          <span class="spd-note">{props.note}</span>
          <Show when={props.start}>
            <span class="spd-start">{props.start}</span>
          </Show>
        </div>
        <div class="spd-split">
          <div class="spd-side">
            <div class="spd-meas">
              <Gauge
                share={motion.share()}
                text={moving() === null ? props.gauge.text : props.running(moving()!)}
                unit={moving() === null ? props.gauge.unit : undefined}
                // the name says where the number is heading, not every step on the way
                name={[props.gauge.text, props.gauge.unit, props.gauge.label].filter(Boolean).join(" ")}
                label={props.gauge.label}
              />
              {props.mode}
              <p class="spd-tiny">{props.modeNote}</p>
            </div>
            <section class="spd-part">
              <h3>{props.facts.title}</h3>
              <dl class="spd-kv">
                {/* by place: a new value changes its text and leaves every element where it is */}
                <Index each={props.facts.items}>
                  {(item) => (
                    <>
                      <dt>{item().label}</dt>
                      <dd>{item().value}</dd>
                    </>
                  )}
                </Index>
              </dl>
            </section>
            <div class="spd-part spd-notes">{props.notes}</div>
          </div>
          <div class="spd-main">
            <dl class="spd-figs">
              <Index each={props.figures}>
                {(figure) => (
                  <div>
                    <dt>
                      <i class={`ti ti-${figure().icon}`} aria-hidden="true" />
                      {figure().label}
                    </dt>
                    <dd>
                      <span class="spd-fig" style={{ "min-width": figure().width }}>
                        {figure().value}
                      </span>{" "}
                      <small>{figure().unit}</small>
                    </dd>
                    <p>{figure().note}</p>
                  </div>
                )}
              </Index>
            </dl>
            <section class="spd-block">
              <h3>
                <span class="spd-title">{props.course.title}</span>
                <em>{props.course.hint}</em>
              </h3>
              <Course {...props.course} ceiling={motion.ceiling()} reveal={motion.reveal()} />
            </section>
            <section class="spd-block">
              <h3>
                <span class="spd-title">{props.terminal.title}</span>
                <em>
                  {/* a flag such as `--json` never breaks at its hyphens */}
                  <For each={props.terminal.hint.split(/(--[a-z]+)/)}>
                    {(part) => (part.startsWith("--") ? <span class="spd-flag">{part}</span> : part)}
                  </For>
                </em>
                <span class="spd-end">{props.terminal.actions}</span>
              </h3>
              {props.terminal.code}
              <div class="spd-run">{props.terminal.run}</div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
};
