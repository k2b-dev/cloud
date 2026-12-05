import { createEffect, For, type JSX, on, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { useUiMessages } from "../intl/messages";
import { announce } from "./announce";
import { linkOr } from "./link";
import { Spark, type SparkProps } from "./marks";
import { safeProps } from "./safe-props";
import { PlaceholderValue } from "./states";
import type { OnNavigate, Status } from "./types";

/** One figure beside the main one, such as "Läufe 3.482". */
export type Figure = {
  /** What it counts, such as "Apps online". */
  label: string;
  /** The figure, such as "10" or "3 warten". */
  value: string | number;
  /** The number's target. Leave out for a state or a target already shown on this page. */
  href?: string;
  onNavigate?: OnNavigate;
  /** Quiet words after the value, such as "von 12" or "p95 4,2 s". */
  unit?: string;
  /** The value in the colour of its state with its dot, such as "3 warten" in `warn`; the words carry the meaning. */
  status?: Status;
  /** A quiet way to the things it counts after the value, such as "prüfen". */
  link?: { label: string; href: string; onNavigate?: OnNavigate };
  /** A figure for wide panes only, such as "Logeinträge 9.120": it leaves in a pane narrower than 1180 px. */
  wide?: boolean;
};

export type FigureListProps = {
  /** Up to three figures, each with its label. */
  figures: readonly Figure[];
  /** What the figures are about, for assistive technology, such as "Kennzahlen". */
  label?: string;
  /** The values are on their way: a quiet bar on each value, while the labels stay (as `Figures loading`). */
  loading?: boolean;
};

/** A number, or with a target a quiet link with "›" whose name says what it counts. */
const NumberValue = (props: { value: string | number; href?: string; onNavigate?: OnNavigate; label: string }) => (
  <Show when={props.href !== undefined} fallback={props.value}>
    <Dynamic
      component={linkOr(props.href, "span")}
      class="k2-number-link"
      href={props.href}
      onNavigate={props.onNavigate}
      aria-label={`${props.label}: ${props.value}`}
    >
      <span class="k2-number-link-value">{props.value}</span>
      <span aria-hidden="true">›</span>
    </Dynamic>
  </Show>
);

/**
 * A value as it is, or on its way: the bar of `PlaceholderValue` over it, while what it holds (a link too) keeps its
 * room unseen and out of reach, so setting or clearing `loading` moves nothing. A value not there yet (`empty`, such as
 * "") is a short bar of its line, also when it has a target.
 */
const Loaded = (props: { loading?: boolean; said?: boolean; empty?: boolean; children: JSX.Element }) => (
  <Show when={props.loading} fallback={props.children}>
    <PlaceholderValue said={props.said}>{props.empty ? undefined : props.children}</PlaceholderValue>
  </Show>
);

/**
 * A refresh that starts once the figures are shown, such as after a person changed a filter, is said once in the
 * page's polite region ("Konten: Wird geladen…"), which stands outside the busy figures. Figures that come loading
 * with the page, and each value, are not said; their places say "Wird geladen…" where a person reads them.
 */
const useRefreshNews = (loading: () => boolean | undefined, label: () => string | undefined) => {
  const t = useUiMessages();
  createEffect(
    on(
      () => loading() === true,
      (now, was) => {
        if (now && !was) announce(label() ? `${label()}: ${t().loading}` : t().loading);
      },
      { defer: true },
    ),
  );
};

/**
 * The figures at the end of a statement, each with its label above its value and a line between them: on their own
 * (`FigureList`) for a statement that a screen ported from its mockup draws itself (its own main figure and words), at
 * the end of its row; `Figures` puts the same definitions beside its main figure and says its refresh itself.
 */
const FigureDefinitions = (props: FigureListProps) => (
  <dl class="k2-figures-list" data-k2-part="Figures.List" aria-label={props.label} aria-busy={props.loading ? "true" : undefined}>
    <For each={props.figures}>
      {(figure) => (
        <div class="k2-figure" data-wide={figure.wide ? "" : undefined}>
          <dt>{figure.label}</dt>
          <dd data-status={figure.status}>
            <b>
              <Loaded loading={props.loading} empty={figure.value === ""}>
                <NumberValue
                  value={figure.value}
                  href={figure.status ? undefined : figure.href}
                  onNavigate={figure.onNavigate}
                  label={figure.label}
                />
              </Loaded>
            </b>
            <Show when={figure.unit}>
              <span class="k2-figure-unit">{figure.unit}</span>
            </Show>
            <Show when={figure.href !== undefined ? undefined : figure.link}>
              {(link) => (
                <Dynamic component={linkOr(link().href, "span")} class="k2-figure-link" href={link().href} onNavigate={link().onNavigate}>
                  {link().label}
                  <span aria-hidden="true"> ›</span>
                </Dynamic>
              )}
            </Show>
          </dd>
        </div>
      )}
    </For>
  </dl>
);

export type FiguresProps = {
  /** The main figure, such as 311. */
  value: string | number;
  /** The main number's target, unless its content already stands on this page. */
  href?: string;
  onNavigate?: OnNavigate;
  /** What the main figure counts, under it, such as "Serverfehler". */
  label: string;
  /**
   * A quiet line under the label, such as "0,68 % von 45.530 Anfragen". `""` is a line not there yet: it keeps its
   * one line (a short bar while `loading`); only a missing `meta` leaves the line out.
   */
  meta?: string;
  /** The main figure in the ink of the app, for a figure that is the page's own subject, such as its accounts. */
  tone?: "app";
  /**
   * A short history of the main figure as bars beside it, with what they count (`label`, such as "Serverfehler je
   * Stunde") between their first and last time under them (`from` "Fr. 15:00", `to` "jetzt"); on the phone only the
   * times. `status` colours the bars by the state they count.
   */
  trend?: SparkProps & { from: string; to: string; status?: Status };
  /** Up to three figures beside it, each with its label; in a pane under 600 px in equal columns under it, without the `wide` ones. */
  figures?: readonly Figure[];
  /**
   * The figures are on their way: a quiet bar lies on each value and on the quiet line, while the labels stay. A value
   * that is there (a refresh) keeps its exact room unseen under the bar, and so do its unit, its state's dot and the
   * short history; a value not there yet is a short bar of one line. So setting or clearing it moves nothing; values
   * that come or change are text like any other and may take more room. Assistive
   * technology finds "Wird geladen…" at each value, and a refresh that starts once the figures are shown is said once
   * ("Konten: Wird geladen…"); figures that come loading with the page are not said.
   */
  loading?: boolean;
};

/**
 * The head of a page that answers a question with a number: how many server errors, how many accounts. One main figure
 * with its label and a quiet line under it, optionally its short history beside it and up to three figures at the end,
 * in a band from edge to edge. Only where the figure answers the question the page is for; never as decoration.
 */
const FiguresBand = (incoming: FiguresProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  useRefreshNews(
    () => props.loading,
    () => props.label,
  );
  return (
    <section class="k2-figures" data-k2-part="Figures" aria-label={props.label} aria-busy={props.loading ? "true" : undefined}>
      <div class="k2-figures-main">
        <span class="k2-figures-words">
          <span class="k2-figures-value k2-t-figure" data-tone={props.tone}>
            <Loaded loading={props.loading} empty={props.value === ""}>
              <NumberValue value={props.value} href={props.href} onNavigate={props.onNavigate} label={props.label} />
            </Loaded>
          </span>
          <span class="k2-figures-label">{props.label}</span>
          {/* a quiet line not there yet ("") keeps its one line */}
          <Show when={props.meta !== undefined}>
            <span class="k2-figures-meta">
              <Loaded loading={props.loading} said={false} empty={props.meta === ""}>
                {props.meta}
              </Loaded>
            </span>
          </Show>
        </span>
        <Show when={props.trend}>
          {(trend) => (
            <span class="k2-figures-trend" data-status={trend().status}>
              <Spark values={trend().values} label={trend().label} max={trend().max} />
              <span class="k2-figures-span" aria-hidden="true">
                <span>{trend().from}</span>
                <span class="k2-figures-what">{trend().label}</span>
                <span>{trend().to}</span>
              </span>
            </span>
          )}
        </Show>
      </div>
      <Show when={props.figures?.length}>
        <FigureDefinitions figures={props.figures ?? []} loading={props.loading} />
      </Show>
    </section>
  );
};

const FigureList = (props: FigureListProps) => {
  useRefreshNews(
    () => props.loading,
    () => props.label,
  );
  return <FigureDefinitions {...props} />;
};

/** The figures head, and with `Figures.List` its figures alone for a statement a ported screen draws itself. */
export const Figures = Object.assign(FiguresBand, { List: FigureList });
