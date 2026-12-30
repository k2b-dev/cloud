import { createSignal, createUniqueId, type JSX, onCleanup, onMount, Show } from "solid-js";
import { ButtonPart, type ButtonProps } from "./button";
import { Icon } from "./marks";
import { safeProps } from "./safe-props";
import { tipText } from "./tips";

type TileContent = {
  /** Visible title. A button or link also includes its visible description in its name. */
  label: string;
  /** A short sentence below the title. */
  description?: string;
  /**
   * The other sentence `description` can show, such as when an option below changes what the choice does: the tile keeps
   * the height of the longer one, so nothing below it moves. Only the sentence shown is heard.
   */
  reserve?: string;
  disabled?: boolean;
} & (
  | { icon?: string; visual?: never; picture?: never }
  | {
      icon?: never;
      /** A decorative preview in place of the symbol. */
      visual: JSX.Element;
      picture?: never;
    }
  | {
      icon?: never;
      visual?: never;
      /**
       * A picture above the words, drawn from `Picture`, for a difference that people have to understand before they
       * choose. Screen readers do not hear it. In a group every tile has one, or none has.
       */
      picture: JSX.Element;
    }
);

type TileAction = {
  type?: "button";
  labelHidden?: never;
  checked?: never;
  onChange?: never;
} & (
  | { href: string; onNavigate?: ButtonProps["onNavigate"]; current?: boolean; pressed?: never; onClick?: never }
  | { href?: never; onNavigate?: never; current?: never; pressed?: boolean; onClick: NonNullable<ButtonProps["onClick"]> }
);

type TileSelection<T extends string> = {
  checked: boolean;
  href?: never;
  onNavigate?: never;
  onClick?: never;
} & (
  | { labelHidden?: false }
  /** Choose a picture itself. Keep the label as the name of the native input. */
  | { labelHidden: true; visual: JSX.Element; picture?: never; description?: never }
) &
  (
    | { type: "radio"; name: string; value: T; onChange: (value: T) => void }
    | { type: "checkbox"; name?: string; value?: string; onChange: (checked: boolean) => void }
  );

/** One tile. The surrounding screen owns the layout and any confirmation step. */
export type TileButtonProps<T extends string = string> = TileContent & (TileAction | TileSelection<T>);

/** The same for the parts that draw a tile, whose content may change from one form to another. */
type TileFace = Pick<TileContent, "label" | "description" | "reserve" | "disabled"> & {
  icon?: string;
  visual?: JSX.Element;
  picture?: JSX.Element;
};

const TileWords = (props: { content: TileFace; descriptionId?: string; lines?: JSX.Element }) => (
  <>
    <Show when={props.content.picture}>
      {(picture) => (
        <span class="k2-tile-button-picture" aria-hidden="true">
          <span class="k2-tile-button-scene">{picture()}</span>
        </span>
      )}
    </Show>
    <Show
      when={props.content.icon}
      fallback={
        <Show when={props.content.visual}>
          {(visual) => (
            <span class="k2-tile-button-visual" aria-hidden="true">
              {visual()}
            </span>
          )}
        </Show>
      }
    >
      {(icon) => <Icon name={icon()} />}
    </Show>
    <span class="k2-tile-button-copy">
      <span class="k2-tile-button-title">{props.content.label}</span>
      {props.lines}
      <Show when={props.content.description}>
        {(text) => (
          <span class="k2-tile-button-description" id={props.descriptionId} data-other={props.content.reserve}>
            <Show when={props.content.reserve} fallback={text()}>
              <span>{text()}</span>
            </Show>
          </span>
        )}
      </Show>
    </span>
  </>
);

/** A native input and its visible indication, shared by Choice and TileButton. */
export const ChoiceMark = (props: { checkbox?: boolean; checked: boolean; children: JSX.Element }) => (
  <span class="k2-mark">
    {props.children}
    <Show when={props.checkbox} fallback={<span class="k2-radio" data-checked={props.checked ? "" : undefined} data-k2-mark="" />}>
      <span class="k2-check" data-checked={props.checked ? "" : undefined} data-k2-mark="">
        <Show when={props.checked}>
          <Icon name="check" />
        </Show>
      </span>
    </Show>
  </span>
);

/** Choice supplies its own form input so group validation and reset stay in one place. */
export const TileOption = (props: {
  content: TileFace;
  labelHidden?: boolean;
  checkbox?: boolean;
  checked: boolean;
  /** An option that cannot be chosen, with its reason among the `lines`: its parts are dimmed one by one, not the tile. */
  unavailable?: boolean;
  /** What a `Choice` shows under and beside the title in place of the `description`. */
  lines?: (descriptionId: string) => JSX.Element;
  input: (descriptionId: string) => JSX.Element;
}) => {
  const descriptionId = createUniqueId();
  // WebKit does not match :focus-visible on a radio that an arrow key moved to, so the tile notes the key itself
  const [keyed, setKeyed] = createSignal(false);
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: ChoiceMark contains the native input.
    <label
      class="k2-tile-button"
      data-keyed={keyed() ? "" : undefined}
      onKeyUp={() => setKeyed(true)}
      onFocusOut={() => setKeyed(false)}
      data-k2-part="TileButton"
      data-label-hidden={props.labelHidden ? "" : undefined}
      data-k2-tip={props.labelHidden ? tipText(props.content.label) : undefined}
      data-checked={props.checked ? "" : undefined}
      data-disabled={props.content.disabled ? "" : undefined}
      data-unavailable={props.unavailable ? "" : undefined}
    >
      <TileWords content={props.content} descriptionId={descriptionId} lines={props.lines?.(descriptionId)} />
      <ChoiceMark checked={props.checked} checkbox={props.checkbox}>
        {props.input(descriptionId)}
      </ChoiceMark>
    </label>
  );
};

// Home and End walk the native group in its current order, including reordered tiles.
// Arrow keys, Space and the single Tab stop belong to the browser.
const radios = (input: HTMLInputElement) => {
  const root = input.getRootNode();
  if (!(root instanceof Document || root instanceof ShadowRoot)) return [];
  return [...root.querySelectorAll<HTMLInputElement>('input[type="radio"]')].filter(
    (other) => other.name === input.name && other.form === input.form,
  );
};

/** Button by default, link with href. Radio tiles with the same name share a native group. */
export function TileButton<T extends string = string>(incoming: TileButtonProps<T>): JSX.Element {
  const props = safeProps(incoming);
  if (props.type === "radio" || props.type === "checkbox") {
    let input: HTMLInputElement | undefined;
    onMount(() => {
      const form = input?.form;
      if (!form) return;
      // Form reset restores defaultChecked after the reset event. Reflect the caller's current selection.
      const sync = () =>
        queueMicrotask(() => {
          if (input?.isConnected) input.checked = props.checked === true;
        });
      form.addEventListener("reset", sync);
      onCleanup(() => form.removeEventListener("reset", sync));
    });
    return (
      <TileOption
        content={props}
        labelHidden={props.labelHidden}
        checkbox={props.type === "checkbox"}
        checked={props.checked}
        input={(descriptionId) => (
          <input
            ref={input}
            class="k2-mark-input"
            type={props.type}
            name={props.name}
            value={props.value}
            disabled={props.disabled}
            checked={props.checked}
            aria-label={props.label}
            aria-describedby={props.description ? descriptionId : undefined}
            onKeyDown={(event) => {
              if (props.type !== "radio" || (event.key !== "Home" && event.key !== "End")) return;
              const group = radios(event.currentTarget).filter((other) => !other.matches(":disabled") && other.getClientRects().length);
              const target = event.key === "Home" ? group[0] : group.at(-1);
              if (!target) return;
              event.preventDefault();
              target.focus();
              target.click();
            }}
            onChange={(event) => {
              const control = event.currentTarget;
              if (props.type === "checkbox") props.onChange(control.checked);
              else if (control.checked) props.onChange(props.value);
              if (control.checked === props.checked) return;
              // If the caller declined the change, put the native selection back as well.
              control.checked = props.checked;
              if (props.type === "radio" && !props.checked) {
                const previous = radios(control).find((other) => other.closest("label.k2-tile-button[data-checked]"));
                if (previous) previous.checked = true;
              }
            }}
          />
        )}
      />
    );
  }
  return (
    <ButtonPart
      tile={{ current: props.current }}
      href={props.href}
      onNavigate={props.onNavigate}
      onClick={props.onClick}
      pressed={props.pressed}
      disabled={props.disabled}
    >
      <TileWords content={props} />
    </ButtonPart>
  );
}
