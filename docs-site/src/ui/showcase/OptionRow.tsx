import { Check, Input, Slider } from "@k2b/ui/v2";
import { For, type JSX, Match, Switch } from "solid-js";
import type { Value } from "./code/template";
import type { Option } from "./options";

type RowProps = { option: Option; value: Value; onChange: (value: Value) => void };

const Choices = (props: RowProps & { values: { value: string; label: string; shown?: JSX.Element }[]; icons?: boolean }) => (
  <div class="ui-demo__pick" data-icons={props.icons ? "" : undefined} role="radiogroup" aria-label={props.option.label}>
    <For each={props.values}>
      {(choice) => (
        <label title={props.icons ? choice.label : undefined}>
          <input
            type="radio"
            name={`option-${props.option.name}`}
            checked={props.value === choice.value}
            onChange={() => props.onChange(choice.value)}
            aria-label={choice.label}
          />
          <span>{choice.shown ?? choice.label}</span>
        </label>
      )}
    </For>
  </div>
);

/** The control for one option, by its kind. */
export function OptionRow(props: RowProps) {
  const of = <K extends Option["kind"]>(kind: K) =>
    props.option.kind === kind ? (props.option as Extract<Option, { kind: K }>) : undefined;
  return (
    <Switch>
      <Match when={of("switch")}>
        <div class="k2-ui ui-demo__option" data-switch="" title={props.option.help}>
          <Check switch label={props.option.label} checked={props.value === true} onChange={props.onChange} />
        </div>
      </Match>
      <Match when={props.option.kind !== "switch"}>
        <div class="ui-demo__option">
          <span class="ui-demo__name" title={props.option.help}>
            {props.option.label}
          </span>
          <Switch>
            <Match when={of("text")}>
              <div class="k2-ui">
                <Input label={props.option.label} value={String(props.value)} onInput={props.onChange} autocomplete="off" />
              </div>
            </Match>
            <Match when={of("number")}>
              {(option) => (
                <div class="k2-ui">
                  <Slider
                    label={option().label}
                    value={Number(props.value)}
                    min={option().min}
                    max={option().max}
                    step={option().step}
                    onChange={props.onChange}
                  />
                </div>
              )}
            </Match>
            <Match when={of("pick")}>{(option) => <Choices {...props} values={option().values} />}</Match>
            <Match when={of("icon")}>
              {(option) => (
                <Choices
                  {...props}
                  icons
                  values={option().values.map((icon) => ({
                    value: icon,
                    label: icon || "No icon",
                    shown: <i class={`ti ti-${icon || "ban"}`} aria-hidden="true" />,
                  }))}
                />
              )}
            </Match>
          </Switch>
        </div>
      </Match>
    </Switch>
  );
}
