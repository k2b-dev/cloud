import { Chip, Spark, type State } from "@k2b/ui/v2";
import { For, type JSX, Show } from "solid-js";
import { formatDescriptionChange, formatDescriptionNumber } from "../descriptions/format";
import { filledRows } from "./description";
import { blockWords } from "./messages";
import type { Block } from "./schema";

/**
 * Key figures and details as the approved search mockup draws them (cloud-dev/v2-global-search v9): the figures in
 * one framed strip with a hairline between them, the details in a framed panel with its title, a label column and a
 * hairline between the rows. Markup and classes are the mockup's (styles/blocks-panels.port.css) on the v2 tokens and
 * type roles; a result in the conversation, a search preview and a dashboard widget draw them alike.
 */

type Leaf<K extends Block["kind"]> = Extract<Block, { kind: K }>;
type Stat = Leaf<"Stats">["items"][number];
type DetailRow = Leaf<"Detail">["items"][number];

/**
 * The colour of a figure's state: the chip of its sign, or without a sign its value (as the search mockup's open
 * amount). A negative figure's value reads red.
 */
const figureTone = (stat: Stat): "blue" | "ok" | "warn" | "bad" | "zinc" | undefined =>
  stat.tone === "red" ? "bad" : stat.tone === "amber" ? "warn" : stat.tone === "emerald" ? "ok" : stat.tone;
const valueState = (stat: Stat) =>
  (typeof stat.value === "number" ? stat.value < 0 : /^\s*[-−]\s*\d/.test(stat.value ?? ""))
    ? "bad"
    : stat.icon
      ? undefined
      : figureTone(stat);

/** The change as shown: one decimal of a percent or of a percentage point, signed with a true minus sign. */
const changeText = (delta: NonNullable<Stat["delta"]>, locale: string): string => {
  const value = Math.round(delta.value * 1000) / 1000 || 0;
  const number = new Intl.NumberFormat(locale, {
    ...(delta.unit === "points" ? {} : { style: "percent" as const }),
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
    signDisplay: "exceptZero",
  }).format(delta.unit === "points" ? value * 100 : value);
  return `${number}${delta.unit === "points" ? ` ${blockWords(locale).points}` : ""}`.replace("-", "−");
};

const changeTone = (delta: NonNullable<Stat["delta"]>): "ok" | "bad" | undefined => {
  const value = Math.round(delta.value * 1000) / 1000;
  return !delta.better || value === 0 ? undefined : value > 0 === (delta.better === "up") ? "ok" : "bad";
};

/** Key figures in one framed strip: label, value in the lead role, and one quiet line under it. */
export function StatsPanel(props: { block: Leaf<"Stats">; locale: string }): JSX.Element {
  const words = () => blockWords(props.locale);
  const shown = (stat: Stat) =>
    stat.value === null
      ? "—"
      : typeof stat.value === "number"
        ? formatDescriptionNumber(stat.value, stat.format, props.locale)
        : stat.value;
  return (
    <dl class="cb-panels cb-stats" aria-label={words().kindFigures}>
      <For each={props.block.items}>
        {(stat) => (
          <div class="cb-stat">
            <dt class="l">
              <Show when={stat.icon}>
                {(icon) => (
                  <span class="chip" data-tone={figureTone(stat) ?? "zinc"} aria-hidden="true">
                    <i class={icon()} />
                  </span>
                )}
              </Show>
              {stat.label}
            </dt>
            <dd class="v" data-state={valueState(stat)}>
              {shown(stat)}
            </dd>
            <Show when={stat.delta}>
              {(delta) => (
                <dd class="o" data-state={changeTone(delta())}>
                  {changeText(delta(), props.locale)}
                  <Show when={stat.compare}>
                    {(compare) => ` · ${compare().label} ${formatDescriptionNumber(compare().value, stat.format, props.locale)}`}
                  </Show>
                </dd>
              )}
            </Show>
            <Show when={!stat.delta && stat.compare}>
              {(compare) => (
                <dd class="o">
                  {compare().label} {formatDescriptionNumber(compare().value, stat.format, props.locale)}
                </dd>
              )}
            </Show>
            <Show when={stat.note}>{(note) => <dd class="o">{note()}</dd>}</Show>
            <Show when={stat.trend && stat.trend.length > 1 ? stat.trend : undefined}>
              {(trend) => (
                <dd class="t">
                  <Spark values={trend()} label={`${stat.label}: ${trend().join(", ")}`} />
                </dd>
              )}
            </Show>
          </div>
        )}
      </For>
    </dl>
  );
}

const STATES: Record<string, State> = {
  ok: "ok",
  warning: "warn",
  error: "bad",
  degraded: "warn",
  running: "running",
  info: "neutral",
  neutral: "neutral",
};

/** Details in a framed panel: its title, then one row per field with the label in its column and the value beside it. */
export function DetailPanel(props: { block: Leaf<"Detail">; locale: string; host: string }): JSX.Element {
  const words = () => blockWords(props.locale);
  // A number with a format reads as key figures and tables show it; without one it stays as the app wrote it.
  const value = (value: unknown, format: DetailRow["format"]) =>
    typeof value === "boolean"
      ? value
        ? words().yes
        : words().no
      : typeof value === "number" && format
        ? formatDescriptionNumber(value, format, props.locale)
        : value === null || value === undefined
          ? ""
          : String(value);
  // A changed number reads in one format; when both sides would read alike, both show more digits.
  const shown = (row: DetailRow): [string, string] =>
    typeof row.before === "number" && typeof row.value === "number" && row.format
      ? formatDescriptionChange(row.before, row.value, row.format, props.locale)
      : [value(row.before, row.format), value(row.value, row.format)];
  return (
    // The search preview (v9) lines its rows and strikes an earlier value through; a conversation (v24) keeps its rows
    // apart by their height and names an earlier value quietly after the new one.
    <section class="cb-panels cb-pn" data-host={props.host} aria-label={props.block.title}>
      <h4 class="ph">{props.block.title}</h4>
      <dl class="cb-det">
        <For each={filledRows(props.block.items)}>
          {(row) => {
            const state = () => (row.type === "status" && typeof row.value === "string" ? row.states?.[row.value] : undefined);
            const changed = () => row.before !== undefined && row.before !== null;
            // a state that changed names its earlier state by its label too
            const before = () =>
              row.type === "status" && typeof row.before === "string" ? (row.states?.[row.before]?.label ?? row.before) : shown(row)[0];
            return (
              <div>
                <dt>{row.label}</dt>
                <dd data-number={typeof row.value === "number" ? "" : undefined}>
                  <Show when={changed() && props.host === "preview"}>
                    <span class="cb-sr">{words().before}:</span>
                    <s>{shown(row)[0]}</s>
                  </Show>
                  <Show when={state()} fallback={shown(row)[1]}>
                    {(found) => <Chip status={STATES[found().tone] ?? "neutral"}>{found().label}</Chip>}
                  </Show>
                  <Show when={changed() && props.host !== "preview"}>
                    <small>
                      {words().before} {before()}
                    </small>
                  </Show>
                </dd>
              </div>
            );
          }}
        </For>
      </dl>
    </section>
  );
}
