import { createMemo, type JSX, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { Button } from "../actions/Button";
import { type InlineStateAction, StateAction } from "../internal/state-action";
import { StateSentence } from "../internal/state-sentence";
import { useUiMessages } from "../intl/messages";
import { Paper } from "./Paper";

export type PlaceholderAlign = "center" | "left";
export type PlaceholderSurface = "none" | "paper";
export type PlaceholderState = "empty" | "no-results" | "no-access" | "loading" | "error";
/** `compact` stacks inside a section, `inline` is one row in a list or sidebar, `panel` fills a work area. */
export type PlaceholderVariant = "compact" | "inline" | "panel";

export type PlaceholderProps = {
  title?: JSX.Element;
  /** Use a heading when the state names its pane or section. */
  titleLevel?: 2 | 3 | 4;
  /** A shared Illustration in the free space of a page, pane or section. Replaces the icon. */
  illustration?: JSX.Element;
  icon?: string;
  action?: JSX.Element;
  align?: PlaceholderAlign;
  surface?: PlaceholderSurface;
  state?: PlaceholderState;
  variant?: PlaceholderVariant;
  class?: string;
} & (
  | { description?: JSX.Element; inlineAction?: never; onRetry?: () => void }
  /** One underlined action at the last `{action}` in the description or after the sentence. */
  | { description: string; inlineAction: InlineStateAction | undefined; onRetry?: never }
);

export default function Placeholder(props: PlaceholderProps): JSX.Element {
  const messages = useUiMessages();
  const inline = createMemo(() => {
    const action = props.inlineAction;
    return action && { action, text: props.description };
  });
  const align = () => props.align ?? "center";
  const state = () => props.state ?? "empty";
  const variant = () => props.variant ?? "compact";
  const icon = () =>
    props.icon ??
    (state() === "loading"
      ? "ti ti-loader-2"
      : state() === "error"
        ? "ti ti-alert-circle"
        : state() === "no-results"
          ? "ti ti-search-off"
          : state() === "no-access"
            ? "ti ti-lock"
            : undefined);

  return (
    <Dynamic
      component={props.surface === "paper" ? Paper : "div"}
      class={`k2b-placeholder ${props.class ?? ""}`}
      data-align={align()}
      data-state={state()}
      data-surface={props.surface ?? "none"}
      data-variant={variant()}
      role={state() === "error" ? "alert" : state() === "loading" ? "status" : undefined}
      aria-live={state() === "loading" ? "polite" : undefined}
      aria-busy={state() === "loading" ? "true" : undefined}
    >
      {props.illustration ?? (
        <Show when={icon()}>
          {(iconClass) => (
            // Quiet states share the chip; loading and error keep the same icon box without it.
            <span
              class={
                ["empty", "no-results", "no-access"].includes(state()) && variant() !== "inline"
                  ? "k2b-placeholder__icon k2b-icon-tile"
                  : "k2b-placeholder__icon"
              }
            >
              <i class={iconClass()} aria-hidden="true" />
            </span>
          )}
        </Show>
      )}
      <Show when={props.title}>
        {(title) => (
          <Dynamic component={props.titleLevel ? `h${props.titleLevel}` : "p"} class="k2b-placeholder__title">
            {title()}
          </Dynamic>
        )}
      </Show>
      <Show
        when={inline()}
        fallback={<Show when={props.description}>{(text) => <div class="k2b-placeholder__description">{text()}</div>}</Show>}
      >
        {(sentence) => (
          <div class="k2b-placeholder__description">
            <StateSentence text={sentence().text}>
              <StateAction action={sentence().action} />
            </StateSentence>
          </div>
        )}
      </Show>
      <Show when={props.action || (state() === "error" && props.onRetry)}>
        <div class="k2b-placeholder__action">
          {props.action}
          <Show when={state() === "error" && props.onRetry}>
            <Button type="button" size="sm" variant="secondary" onClick={() => props.onRetry?.()}>
              {messages().tryAgain}
            </Button>
          </Show>
        </div>
      </Show>
    </Dynamic>
  );
}
