import { For, Index, type JSX, children as resolveChildren, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { DefaultIllustration } from "../internal/illustration";
import { motifFor } from "../internal/motif-for";
import { type InlineStateAction, StateAction } from "../internal/state-action";
import { StateSentence } from "../internal/state-sentence";
import { useUiMessages } from "../intl/messages";
import { ActionButton } from "./button";
import { custom, Icon } from "./marks";
import type { Action } from "./types";

// The three states every place that shows data has, in the place where the data will stand (design guide "Zustände"):
// empty, loading and failed. None draws a box; each stands where the list, the table or the content would stand, so
// the head and the status row above it never move.

export type EmptyProps = {
  /** One sentence that says what is the matter: "Noch keine Einlieferung." is not "Keine Treffer mit diesem Filter." */
  text: string;
  /**
   * The motif above the sentence, an `Illustration` that names the situation: `search` for no match, `filter` for a
   * filter that hides everything, `done` for finished work, `inbox` only for messages. `welcome`, the first entry of a
   * place, when not set. In a menu, a list of suggestions or a sidebar the state is one quiet line without a motif.
   */
  illustration?: JSX.Element;
  /**
   * What is the matter, in two to five words above the sentence, such as "Dieser Ordner ist leer"; a heading for
   * assistive technology. The sentence then says what a person can do or expect.
   */
  title?: string;
  /**
   * The title's heading level: 2 (the default) where the state fills a page under its head, 3 where it fills a column
   * under a heading of level 2.
   */
  titleLevel?: 2 | 3 | 4;
  /** Underlined words at the last `{action}` in the translated text, or after it if omitted. */
  inlineAction?: InlineStateAction;
  /**
   * The way out, such as "Einlieferung erfassen" or "Filter zurücksetzen". With `floats` it is the page's main action
   * that `Workspace`'s `primary` repeats: on the phone the floating button stands for it and it leaves here (one main
   * action per screen), as `Button floats` leaves a head.
   */
  action?: Action & { floats?: boolean };
  /** A second, quieter way out after the first, such as "Ganzes Notizbuch zeigen"; a text button. */
  secondary?: Action;
  /**
   * The state is all its place holds, such as a panel page whose content the state replaced: the motif, the sentence
   * and the ways out stand in the middle of the whole free place, across and in the height (approved 06.12.). It
   * grows in a column of full height; the place grows with taller content, so nothing is cut away above. In a page-high
   * `Canvas` it keeps the motif at full size.
   */
  fill?: boolean;
  /** One quiet line without a motif, where content stays in sight: a calendar that keeps its empty days. */
  quiet?: boolean;
  /**
   * @deprecated Nothing draws the icon any more: it only chooses the motif that fits it. Pass an `illustration`, or
   * leave both out.
   */
  icon?: string;
  /** @deprecated `bad` chooses the motif `error`. Data that failed to load is `Failed`. */
  tone?: "bad" | "warn" | "app";
};

/** `Empty` around a picture it is given (internal): a part that draws one motif only loads no other. */
export const EmptyFrame = (props: Omit<EmptyProps, "illustration" | "icon" | "tone"> & { picture: JSX.Element }) => (
  <div class="k2-state" data-k2-part="Empty" data-fill={props.fill ? "" : undefined} data-quiet={props.quiet ? "" : undefined}>
    {!props.quiet && props.picture}
    {props.title && (
      <Dynamic component={`h${props.titleLevel ?? 2}`} class="k2-state-title">
        {props.title}
      </Dynamic>
    )}
    <span class="k2-state-text">
      <Show when={props.inlineAction} fallback={props.text}>
        {(action) => (
          <StateSentence text={props.text}>
            <StateAction action={action()} />
          </StateSentence>
        )}
      </Show>
    </span>
    <Show when={props.action || props.secondary}>
      <span class="k2-state-ways">
        <Show when={props.action}>{(action) => <ActionButton action={action()} floats={action().floats} />}</Show>
        <Show when={props.secondary}>{(secondary) => <ActionButton action={secondary()} variant="text" />}</Show>
      </span>
    </Show>
  </div>
);

/**
 * Nothing here: a motif, one sentence and a way out in the middle of the free place, without a box. The way out is part
 * of the sentence, underlined (`inlineAction`). A second button stands after the first, quieter; the first stays first,
 * so it is the one a focus that comes to the state reaches.
 */
export const Empty = (props: EmptyProps) => (
  // the illustration is read once, in one place (it is JSX); the stylesheet sees it through `:has(> .k2-ill)`
  <EmptyFrame {...props} picture={props.illustration ?? <DefaultIllustration name={motifFor(props.icon, props.tone)} />} />
);

/** One quiet line in the middle of a menu or a list of suggestions that found nothing (internal). */
export const QuietState = (props: { text: string }) => (
  <div class="k2-state" data-k2-part="Empty" data-quiet="">
    <span class="k2-state-text">{props.text}</span>
  </div>
);

// `Done` and `Failed` have modules of their own (see done.tsx, failed.tsx): each loads only with its island.
export { Done, type DoneProps } from "./done";
export { Failed, type FailedProps } from "./failed";

export type LoadingProps = {
  /** How many rows hold the place; 3 when not set. Give as many as usually come, so nothing moves when they arrive. */
  rows?: number;
  /**
   * The same one, two or three text slots as `Row.lines`. For wrapping, give each slot's visual line count at wide
   * and narrow (below 1024 px) widths: `{ wide: [1, 1], narrow: [1, 2] }` reserves a wrapped second line on the phone.
   * These counts describe the expected result; unknown text cannot be measured before it arrives.
   */
  lines?:
    | 1
    | 2
    | 3
    | { wide: readonly [number]; narrow: readonly [number] }
    | { wide: readonly [number, number]; narrow: readonly [number, number] }
    | { wide: readonly [number, number, number]; narrow: readonly [number, number, number] };
  /** Match the row's icon, mark or avatar. Use "timeline" for the lines and connected markers of a virtual Digest.Event. */
  lead?: "icon" | "mark" | "avatar" | "timeline";
  /**
   * Reserve `Row.action`, including its own line on the phone: `"icon"` for a button with a symbol, `true` for words
   * alone. The symbol takes part in the line its button shares with the title.
   */
  action?: boolean | "icon";
  /**
   * Reserve what `Row.end` holds after the action: `"text"` for words, such as "Joined", or `"button"` for one icon
   * button, such as a "…" menu. Words share the title's baseline, so a row with them has its title lower than one
   * without; leave it out and that line moves when the rows arrive.
   */
  end?: "text" | "button";
  /** Reserve the quiet time at the end of the title. */
  time?: boolean;
  /** Reserve marks beside the last text line; `"chip"` shares a status chip's baseline. */
  marks?: boolean | "chip";
  /**
   * Rows in each group, instead of `rows`: `[2, 3]` reserves two `ListGroup` heads and five rows.
   * Use `{ rows: 2, head: "section" }` for a `Section` date head, its rows and its bottom spacing and line.
   */
  groups?: readonly (number | { rows: number; head: "section" })[];
};

/**
 * Loading: square placeholders in the heights of the real rows, so nothing moves when the data arrives. It stands
 * where the `List` will stand; a `Table` takes `loading` itself and keeps its head. For a drawing, such as a chart,
 * it stands inside the drawing's `Canvas` (with a `height`) and is one placeholder as high as it, like `Empty` and
 * `Failed` there. Assistive technology hears
 * "Wird geladen…" (in the language of the page) from a status line; the placeholders themselves are hidden from it.
 */
/** `Loading` without its parts, for the primitives that draw it themselves: their islands keep no parts they never use. */
export const LoadingRows = (props: LoadingProps & { selection?: boolean }) => {
  // Use the event's own grid and rail. Neither its interactive controls nor its list semantics belong to a placeholder.
  const rows = (count: number) =>
    props.lead === "timeline" ? (
      <Index each={Array.from({ length: count })}>
        {(_, index) => (
          <div
            class="k2-event"
            data-timeline=""
            data-virtual-event=""
            data-connected={index + 1 < count ? "" : undefined}
            aria-hidden="true"
          >
            <div class="k2-row" data-activity="" data-lead="">
              <span class="k2-row-lead">
                <span class="k2-av">
                  <span class="k2-skel" />
                </span>
              </span>
              <span class="k2-row-l1">
                <span class="k2-skel" />
              </span>
              <span class="k2-row-l2">
                <span class="k2-skel" />
              </span>
            </div>
          </div>
        )}
      </Index>
    ) : (
      <PlaceholderRows
        rows={count}
        lines={props.lines ?? 1}
        lead={props.lead}
        selection={props.selection}
        action={props.action}
        end={props.end}
        time={props.time}
        marks={props.marks}
      />
    );
  return (
    <div class="k2-list k2-loading" data-k2-part="Loading">
      <LoadingStatus />
      <For each={props.groups ?? [props.rows ?? 3]}>
        {(group) =>
          typeof group === "number" ? (
            <>
              <Show when={props.groups}>
                <div class="k2-list-group" aria-hidden="true">
                  <span class="k2-skel">{"\u00a0"}</span>
                </div>
              </Show>
              {rows(group)}
            </>
          ) : (
            <div class="k2-sec" aria-hidden="true">
              <div class="k2-sh">
                <h3>
                  <span class="k2-skel">{"\u00a0"}</span>
                </h3>
              </div>
              <div class="k2-list">{rows(group.rows)}</div>
            </div>
          )
        }
      </For>
    </div>
  );
};

/** The words "loading" for assistive technology only (internal: `Loading` and a loading `Table`). */
export const LoadingStatus = () => {
  const t = useUiMessages();
  return (
    <span class="k2-hidden-text" role="status">
      {t().loading}
    </span>
  );
};

/**
 * A value as it is, or on its way (internal: `Facts`, `Cells.Cell` and `Figures`). The value stands in one place
 * in both states, resolved once: a node made once (a link a screen builds) is never moved between two places (#5710).
 * While `loading`, a value that is there (a refresh) keeps its exact room unseen and out of reach under a quiet bar
 * (its lines, chips and wrapping), and a value not there yet is a bar of one line, so nothing moves when it comes;
 * assistive technology hears "loading" at its place.
 */
export const HeldValue = (props: {
  loading?: boolean;
  /** `false`: no words for assistive technology, for a second line of the same value (a cell's meta). */
  said?: boolean;
  /** The value counts as not there yet although it renders something, such as an empty figure with a target. */
  empty?: boolean;
  children?: JSX.Element;
}) => {
  const t = useUiMessages();
  const held = resolveChildren(() => props.children);
  const holds = () => {
    const value = held();
    return (
      !props.empty &&
      value !== undefined &&
      value !== null &&
      value !== false &&
      value !== "" &&
      !(Array.isArray(value) && value.length === 0)
    );
  };
  return (
    <>
      {/* one place for the value in both states; unseen while loading, so the bar lies over its first line */}
      <span class="k2-held" aria-hidden={props.loading && holds() ? "true" : undefined}>
        {/* an empty value with a target is only its bar while loading: taken out and put back in the same place */}
        {props.loading && props.empty ? undefined : held()}
      </span>
      <Show when={props.loading}>
        <span class="k2-skel" data-over={holds() ? "" : undefined} aria-hidden="true" />
        <Show when={props.said !== false}>
          <span class="k2-hidden-text">{t().loading}</span>
        </Show>
      </Show>
    </>
  );
};

/** Rows in the shape of `Row` (internal to `Loading`, also used by a loading table's phone list). */
export const PlaceholderRows = (
  props: Pick<LoadingProps, "lead" | "action" | "end" | "time"> & {
    rows: number;
    lines: NonNullable<LoadingProps["lines"]>;
    /** The phone table always shows its selection box, even before a row is selected. */
    selection?: boolean;
    /** A table's single-row call already knows its marks: keep their layout unseen beneath the bar. */
    marks?: LoadingProps["marks"] | (() => JSX.Element);
  },
) => {
  const lead = () => (props.selection && props.lead !== "mark" ? undefined : props.lead);
  const wide = () => (typeof props.lines === "number" ? Array.from({ length: props.lines }, () => 1) : props.lines.wide);
  const narrow = () => (typeof props.lines === "number" ? wide() : props.lines.narrow);
  const bar = (line: number) => (
    <span
      class="k2-skel"
      style={custom({ "--k2-loading-wide": String(wide()[line] ?? 1), "--k2-loading-narrow": String(narrow()[line] ?? 1) })}
    >
      {"\u00a0"}
    </span>
  );
  return (
    <Index each={Array.from({ length: Math.max(0, props.rows) })}>
      {() => (
        <div
          class="k2-row"
          data-lines={String(wide().length)}
          data-action={props.action ? "" : undefined}
          data-end={props.action || props.end ? "" : undefined}
          data-marks={props.marks ? "" : undefined}
          data-time={props.time ? "" : undefined}
          data-lead={lead() || props.selection ? "" : undefined}
          data-select={props.selection ? "" : undefined}
          data-selecting={props.selection ? "" : undefined}
          data-mark={lead() === "mark" ? "" : undefined}
          data-avatar={lead() === "avatar" ? "" : undefined}
          aria-hidden="true"
        >
          <span class="k2-row-lead">
            <Show when={lead() === "icon"}>
              <span class="k2-icon">
                <span class="k2-skel">{"\u00a0"}</span>
              </span>
            </Show>
            <Show when={lead() === "mark" || lead() === "avatar"}>
              <span class={lead() === "mark" ? "k2-mk" : "k2-av"}>
                <span class="k2-skel" />
              </span>
            </Show>
            <Show when={props.selection}>
              <span class="k2-mark">
                <span class="k2-skel" />
              </span>
            </Show>
          </span>
          <For each={(["k2-row-l1", "k2-row-l2", "k2-row-l3"] as const).slice(0, wide().length)}>
            {(line, index) => (
              <span class={line}>
                <Show when={index() === 0} fallback={bar(index())}>
                  <span class="k2-row-title">{bar(index())}</span>
                </Show>
              </span>
            )}
          </For>
          <Show when={props.time}>
            <span class="k2-row-time">
              <span class="k2-skel">{"\u00a0"}</span>
            </span>
          </Show>
          <Show when={props.action || props.end}>
            <span class="k2-row-end">
              <Show when={props.action}>
                <span class="k2-btn" data-variant="secondary">
                  {/* the real symbol's box and font baseline, unseen */}
                  <Show when={props.action === "icon"}>
                    <Icon name="point" />
                  </Show>
                  <span class="k2-skel">{"\u00a0"}</span>
                </span>
              </Show>
              <Show when={props.end === "text"}>
                <span class="k2-text k2-t-meta">
                  <span class="k2-skel">{"\u00a0"}</span>
                </span>
              </Show>
              <Show when={props.end === "button"}>
                <span class="k2-btn" data-variant="ghost" data-icon-only="">
                  <span class="k2-skel">{"\u00a0"}</span>
                </span>
              </Show>
            </span>
          </Show>
          <Show when={props.marks}>
            <span class="k2-row-marks">
              <Show
                when={typeof props.marks === "function" ? props.marks : undefined}
                fallback={
                  <Show when={props.marks === "chip"} fallback={<span class="k2-skel">{"\u00a0"}</span>}>
                    {/* The status dot supplies the chip's first flex baseline, including WebKit's half pixels. */}
                    <span class="k2-chip">
                      <span class="k2-dot" />
                      <span class="k2-chip-text">
                        <span class="k2-skel">{"\u00a0"}</span>
                      </span>
                    </span>
                  </Show>
                }
              >
                {(marks) => (
                  <>
                    <span class="k2-held" aria-hidden="true" inert>
                      {marks()()}
                    </span>
                    <span class="k2-skel" data-over="" />
                  </>
                )}
              </Show>
            </span>
          </Show>
        </div>
      )}
    </Index>
  );
};
