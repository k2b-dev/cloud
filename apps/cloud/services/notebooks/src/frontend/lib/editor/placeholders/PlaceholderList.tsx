import { isComposingKey } from "@k2b/stdlib/browser";
import { useLocale } from "@k2b/ui";
import { Button, Canvas, Input } from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import {
  PLACEHOLDER_MAX_DAYS,
  PLACEHOLDER_NAMES,
  type Placeholder,
  type PlaceholderContext,
  placeholderSource,
  placeholderText,
} from "../../../../lib/placeholders";
import { PROPOSED_DAYS, placeholderIcon, placeholderLabel, placeholderMessages } from "./words";

/** The clock, zone and language of this browser, as the server has them for the same person. */
export const browserContext = (locale: string, author: string): PlaceholderContext => ({
  now: new Date(),
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  locale,
  author,
});

/** The placeholders with what they say today. The strip of a template inserts from it, a press on a label changes that one. */
export function PlaceholderList(props: {
  author: string;
  /** The label that was pressed; without one the list inserts. */
  current?: Placeholder;
  onPick: (placeholder: Placeholder) => void;
  onRemove?: () => void;
}) {
  const locale = useLocale();
  const t = createMemo(() => placeholderMessages.resolve([locale()]).t);
  const now = browserContext(locale(), props.author);
  const [days, setDays] = createSignal(String(props.current?.days || PROPOSED_DAYS));
  const [invalid, setInvalid] = createSignal(false);
  const number = () => {
    const typed = days().trim().replace("−", "-");
    return /^[+-]?\d{1,4}$/.test(typed) ? Number(typed) : undefined;
  };
  const pickDays = () => {
    const count = number();
    if (count === undefined) return setInvalid(true);
    props.onPick({ name: "date", days: count });
  };
  const chosen = (placeholder: Placeholder) => !!props.current && placeholderSource(props.current) === placeholderSource(placeholder);
  const title = () => (props.current ? t().changePlaceholder : t().filledIn);
  const entry = (placeholder: Placeholder) => (
    <li>
      <button
        type="button"
        class="nb-placeholder-entry"
        aria-current={chosen(placeholder) ? "true" : undefined}
        onClick={() => props.onPick(placeholder)}
      >
        <i class={`ti ti-${chosen(placeholder) ? "check" : placeholderIcon(placeholder)}`} aria-hidden="true" />
        <span class="nb-nm">{placeholderLabel(placeholder, locale())}</span>
        <small>{placeholderText(placeholder, now)}</small>
      </button>
    </li>
  );
  return (
    <Canvas label={title()}>
      <div class="nb-panel nb-placeholders">
        <h4>{title()}</h4>
        <ul>
          {entry({ name: "date", days: 0 })}
          <li class="nb-placeholder-days">
            <i class="ti ti-calendar-plus" aria-hidden="true" />
            <span aria-hidden="true">{t().dateAnd}</span>
            <Input
              label={`${t().dateAnd} ${t().days}`}
              value={days()}
              invalid={invalid()}
              describedBy="nb-placeholder-days-hint"
              align="end"
              onInput={(value) => {
                setDays(value);
                setInvalid(false);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || isComposingKey(event)) return;
                event.preventDefault();
                pickDays();
              }}
            />
            <span aria-hidden="true">{t().days}</span>
            <Button onClick={pickDays}>{props.current ? t().change : t().insert}</Button>
            <p id="nb-placeholder-days-hint" class={invalid() ? "nb-placeholder-invalid" : "nb-sr"} role={invalid() ? "alert" : undefined}>
              {invalid() ? t().daysInvalid({ max: PLACEHOLDER_MAX_DAYS }) : t().daysHint}
            </p>
          </li>
          <For each={PLACEHOLDER_NAMES.filter((name) => name !== "date")}>{(name) => entry({ name, days: 0 })}</For>
        </ul>
        <Show when={props.onRemove}>
          <button type="button" class="nb-placeholder-entry" data-remove="" onClick={() => props.onRemove?.()}>
            <i class="ti ti-trash" aria-hidden="true" />
            <span class="nb-nm">{t().remove}</span>
          </button>
        </Show>
      </div>
    </Canvas>
  );
}
