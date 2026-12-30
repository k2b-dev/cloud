import { isComposingKey } from "@k2b/stdlib/browser";
import {
  createComputed,
  createContext,
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  createUniqueId,
  For,
  type JSX,
  on,
  onCleanup,
  onMount,
  children as resolveChildren,
  Show,
  untrack,
  useContext,
} from "solid-js";
import { Dynamic, isServer } from "solid-js/web";
import { dateInputWeekday, formatDateInput, parseDateInput } from "../inputs/date-input";
import { dateKey, isCalendarDay, isDateKey } from "../inputs/date-picker";
import { KeyedFor } from "../internal/keyed-for";
import { noteTouch } from "../internal/last-touch";
import { createHandover, reportValidity } from "../internal/typed-validity";
import { useLocale } from "../intl/locale";
import { useUiMessages } from "../intl/messages";
import { addressKey, scanAddresses } from "./addresses";
import { useCode } from "./behavior/code";
import { useRating } from "./behavior/controls";
import { useFilePick } from "./behavior/files";
import { useListbox } from "./behavior/lists";
import { usePopover } from "./behavior/overlays";
import { colorCode, useColor, useRange } from "./behavior/pickers";
import { type ChoiceItem, useCombobox } from "./behavior/select";
import { hourCycleOf, readTime, timeExample } from "./behavior/time-text";
import { useTip } from "./behavior/tip";
import { ActionButton, Button } from "./button";

export type { ChoiceEnd, ChoiceLine } from "./choice-lines";

import { type ChoiceEnd, ChoiceEnds, type ChoiceLine, ChoiceLines, detailed, lineIds } from "./choice-lines";
import { useControlMessages } from "./control-messages";
import { useDateMessages } from "./date-messages";
import { DatePicker } from "./date-picker";
import { Ends } from "./ends";
import type { LookupFace, LookupItem } from "./list-query";
import type { LookupLoad, LookupResolve } from "./lookup-search";
import { Avatar, Chip, custom, Icon, Mark, type MarkProps } from "./marks";
import { PageLayer } from "./page-layer";
import { type DataColor, dataColorOf } from "./palette";
import { useDataColorNames } from "./palette-names";
import { useRevealMessages } from "./reveal-messages";
import { safeProps } from "./safe-props";
import { SelectSearch } from "./select-search";
import { ChosenFace, formInputStyle, SelectEntries, selectedWords, selectValues, whenIdle } from "./select-values";
import { useSettingMessages } from "./setting-messages";
import { ChoiceMark, TileOption } from "./tile-button";
import { tipText } from "./tips";
import { textEdge } from "./tokens";
import type { Action, Person } from "./types";

export type FieldIds = {
  /** The id of the one control the label names. */
  control: string;
  /** The id of the label line, when the field has a label. */
  label?: string;
  invalid: boolean;
  required: boolean;
  name?: string;
  /** The id of the hint or error, while there is one. */
  described?: string;
  /** A control of several choices (Check, Choice) makes the field a named group instead of a labelled control. */
  group: () => void;
  /**
   * A control with its own id (Select, DateInput) is named by the label line through `aria-labelledby`, so the
   * label line points at no id with `for`; a press on the label line calls `focus`, as a label does for its control.
   */
  named: (focus: () => void) => void;
  /** A native control with an authored id keeps the label association before hydration too. */
  labelFor?: (id: () => string) => void;
  /** A typed control says here why it refused its text, once the page asked (`createTypedFields`). */
  refusal?: (said: () => Refusal | undefined) => void;
  /** What an empty part of a `DateTimeInput` says while the other part is filled in: no save may take it for "no moment". */
  missing?: () => string | undefined;
};
/**
 * Why a field refused its text. Once the text is corrected the words are `settled`: they leave but keep their room, or
 * the button would move away from under the pointer that is about to press it.
 */
type Refusal = { words: string; settled: boolean };
/** The field around a control (internal to v2): a `Field`, or a cell of a `RowBox` that names its control the same way. */
export const FieldContext = createContext<FieldIds>();

export type FieldProps = {
  /** The question above the control; omit it when the control names itself, such as a consent Check. */
  label?: JSX.Element;
  /** Plain text for the title hint when `label` is inline content; a string label supplies its own hint. */
  labelText?: string;
  /** The name the value is sent under; the control inside takes it. */
  name?: string;
  /** A quiet hint under the control. */
  hint?: string;
  /** The error at the field; it replaces the hint and marks the control. */
  error?: string;
  /** "Optional" or a unit, quiet at the end of the label line. */
  optional?: string;
  /**
   * The control tells the browser and assistive technology that a value is required. A touch workspace
   * also shows the localized word "Required" beside the label.
   */
  required?: boolean;
  /**
   * One quiet deed for this field at the end of its label line, such as "Reset to default": a text button of
   * the label line's 20 px, so the field keeps its height with and without it. It takes the place of `optional`. With
   * `href` it is a way elsewhere, such as "Forgot password?", and reads as a link, in the link colour.
   */
  action?: Action;
  /** One control such as `Input`, `Select`, `DateInput`, `TimeInput`, `Choice`, `Rating`, `TagsInput`, `ImageInput`, `CodeInput`, `CodeField`, `Slider`, `SignatureInput` or `ColorInput`. */
  children: JSX.Element;
};

/**
 * A field: an optional label of 20 px (at most two lines), the control of 36 px, a hint or error under it.
 * Long names wrap and end in an ellipsis; the complete label stays the control’s name.
 * String labels supply their title hint; pass `labelText` for inline content.
 */
export const Field = /* @__PURE__ */ Object.assign((props: FieldProps) => <FieldFrame field={props} />, {
  /** Fields share label bottoms and control starts, with hints below; independent stacked fields on the phone. */
  Row: (props: {
    /** A trailing action aligned with the controls, such as removing this row. */
    end?: JSX.Element;
    /**
     * Two fields whose values are short, such as a name and an interval: they stay side by side on the phone too, so a
     * dialog is not longer than its sheet. Not with `end`.
     */
    pair?: boolean;
    /** The `Field`s side by side. */
    children: JSX.Element;
  }) => (
    <div class="k2-frow" data-k2-part="Field.Row" data-pair={props.pair ? "" : undefined}>
      <Show when={props.end} fallback={props.children}>
        {(end) => (
          <>
            <div class="k2-frow">{props.children}</div>
            <div class="k2-frow-end">{end()}</div>
          </>
        )}
      </Show>
    </div>
  ),
  /**
   * A form whose labels stand in one column of 132 px beside their controls, as a dialog's form reads: the controls
   * start on one edge, a hint or error stands under its control. By its own width, not the window's: narrower than
   * 428 px it stacks its fields as `Field`s stand anywhere. A control that names itself (`Check`) stands under the
   * controls. A `Dialog` around it is 560 px wide instead of 480.
   */
  Beside: (props: {
    /** The `Field`s, one under the other. */
    children: JSX.Element;
  }) => (
    <div class="k2-fbeside" data-k2-part="Field.Beside">
      {props.children}
    </div>
  ),
  /**
   * Fields that depend on a choice share one place: every version is laid out and the tallest gives the height, so a
   * dialog and its buttons stay where they are when the choice changes. Only the version shown is seen, reached by Tab,
   * heard and part of the form: a required field in another one holds nothing up, and its value is not sent. The others
   * keep what was typed in them. Stands in a form or as a cell of a `Field.Row`. Not with `end`: put `Field.Swap` below
   * that row, or the button in a row of its own.
   */
  Swap: <Version extends string>(props: {
    /** The version that shows, usually the value of the `Choice` above. */
    shown: NoInfer<Version>;
    /** Each version with its `Field`s, `Field.Row`s or `Text`. */
    versions: Record<Version, JSX.Element>;
    /** The version whose length is not known before, such as a `List` of what was found: it scrolls in the room of the others. */
    scroll?: NoInfer<Version>;
  }) => {
    const versions = createMemo(() => Object.entries<JSX.Element>(props.versions));
    return (
      <div class="k2-fswap" data-k2-part="Field.Swap">
        <For each={versions()}>
          {([version, content]) => (
            // a disabled group takes its fields out of the form (`inert` does not), and v2.css hides the version in it
            <fieldset role="none" disabled={version !== props.shown}>
              <div class="k2-fswap-version" data-scroll={version === props.scroll ? "" : undefined}>
                {content}
              </div>
            </fieldset>
          )}
        </For>
      </div>
    );
  },
});

export type SettingProps = Omit<FieldProps, "optional" | "label"> & {
  /** The name of the setting. */
  label: JSX.Element;
  /**
   * The value before an unsaved change, such as "12 hours": the setting then says "Changed · previously 12 hours" below
   * its control, so a page that saves as a whole shows what will change.
   */
  was?: string;
  /** Keep a short control right-aligned in the space it needs. */
  compact?: boolean;
  /**
   * One quiet deed for this setting, such as "Reset to default" while the value differs from its default: a
   * text button at the end of the name's line, as `Field action` has it. The value's column keeps its place, so the
   * deed coming or going moves nothing.
   */
  action?: Action;
};

/**
 * One setting of a settings page: its name and a quiet hint on the left, the control beside them in a column of
 * 300 px, so the values stand in one line down the page and are read at a glance. On a narrow column the control
 * goes under the name. The control is the same as in a `Field`: `Input`, `Select`, `DateInput`, `TimeInput`, `Check` or `Choice`.
 */
export const Setting = (props: SettingProps) => {
  const t = useSettingMessages();
  // a changed setting says what it was below its control (inside the content, so the control keeps its place); made
  // here, so a page with plain fields loads neither the chip nor the catalog
  return (
    <FieldFrame
      field={props}
      setting
      was={
        <Show when={props.was}>
          {(before) => (
            <span class="k2-field-was">
              <Chip yours>{t().changedFrom({ value: before() })}</Chip>
            </span>
          )}
        </Show>
      }
    />
  );
};

const FieldFrame = (frame: {
  field: FieldProps & { compact?: boolean; was?: string; action?: Action };
  setting?: boolean;
  was?: JSX.Element;
}) => {
  const props = frame.field;
  const words = useUiMessages();
  const labelText = () => {
    if (props.labelText !== undefined) return props.labelText;
    const value = labelContent();
    return typeof value === "string" ? value : undefined;
  };
  const control = createUniqueId();
  const label = createUniqueId();
  const message = createUniqueId();
  const labelContent = resolveChildren(() => props.label);
  const hasLabel = () => labelContent.toArray().some((value) => value !== "");
  // The control is made before the label line, so the field knows whether it labels one control or names a group; the
  // order is the same on the server and in the browser.
  let grouped = false;
  let named: (() => void) | undefined;
  let nativeId: (() => string) | undefined;
  const [refusals, setRefusals] = createSignal<readonly (() => Refusal | undefined)[]>([]);
  const refusal = (settled: boolean) =>
    refusals()
      .map((said) => said())
      .find((said) => said?.settled === settled)?.words;
  const error = () => refusal(false) ?? props.error;
  /** The words of a corrected text, which only hold their room. */
  const held = () => (error() ? undefined : refusal(true));
  const content = (
    <FieldContext.Provider
      value={{
        control,
        get label() {
          return hasLabel() ? label : undefined;
        },
        get invalid() {
          // a control marks text it refused itself: beside a wrong day, the time of a `DateTimeInput` is right
          return !!props.error;
        },
        get required() {
          return props.required === true;
        },
        get name() {
          return props.name;
        },
        get described() {
          return error() || props.hint ? message : undefined;
        },
        group: () => {
          grouped = true;
        },
        named: (focus) => {
          named = focus;
        },
        labelFor: (id) => {
          nativeId = id;
        },
        refusal: (said) => {
          setRefusals((now) => [...now, said]);
          onCleanup(() => setRefusals((now) => now.filter((other) => other !== said)));
        },
      }}
    >
      {props.children}
    </FieldContext.Provider>
  );
  // made only where it stands: made ahead, a field without a label took a hydration key for a line the server never
  // sent, and the browser looked for it
  const labelLine = () => (
    <>
      <span class="k2-field-name">{labelContent()}</span>
      <Show when={props.required}>
        {/* The control carries required. Keep this visual cue out of the label's text, even without touch styles. */}
        <span class="k2-field-required" aria-hidden="true" data-text={words().required} />
      </Show>
      <Show when={props.optional && !props.action}>
        <span class="k2-field-optional">{props.optional}</span>
      </Show>
    </>
  );
  const messageLine = (
    <Show when={error() || props.hint || held()}>
      <span
        class="k2-field-message"
        id={message}
        data-error={error() ? "" : undefined}
        // the hint an error replaces keeps its room, so nothing under the field moves when a save fails
        data-hint={error() ? props.hint : undefined}
        data-held={held()}
        role={error() ? "alert" : undefined}
      >
        {/* an error carries its sign before its words, never its colour alone */}
        <Show when={error()} fallback={held() ? <span>{props.hint}</span> : props.hint}>
          <Icon name="alert-circle" />
          <span>{error()}</span>
        </Show>
      </span>
    </Show>
  );
  const part = frame.setting ? "Setting" : "Field";
  const setting = frame.setting ? "" : undefined;
  // the deed stands beside the name, never in it: a button inside a <label> would be pressed with it. It comes before
  // the control, as it stands, so Tab reaches the name's deed and then the value (the grid places both)
  const deed = (
    <Show when={hasLabel() && props.action}>
      {(action) => (
        <span class="k2-field-action">
          <ActionButton action={action()} variant="text" />
        </span>
      )}
    </Show>
  );
  const was = frame.was;
  // A group of choices is named by its label line; one control is labelled by it.
  return grouped || named ? (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: only labelled fields carry a group role and its accessible name.
    <div
      class="k2-field"
      data-k2-part={part}
      data-setting={setting}
      data-compact={frame.setting && props.compact ? "" : undefined}
      data-action={hasLabel() && props.action ? "" : undefined}
      data-unlabelled={hasLabel() ? undefined : ""}
      data-was={props.was ? "" : undefined}
      role={grouped && hasLabel() ? "group" : undefined}
      aria-labelledby={grouped && hasLabel() ? label : undefined}
    >
      <Show when={hasLabel()}>
        {/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: a pointer shortcut like a native label's; the control it names is the keyboard target. A <label for> would press the button and open its list. */}
        <span class="k2-field-label" id={label} title={labelText()} onClick={() => grouped || named?.()}>
          {labelLine()}
        </span>
      </Show>
      {deed}
      {content}
      {was}
      {messageLine}
    </div>
  ) : (
    <div
      class="k2-field"
      data-k2-part={part}
      data-setting={setting}
      data-compact={frame.setting && props.compact ? "" : undefined}
      data-action={hasLabel() && props.action ? "" : undefined}
      data-unlabelled={hasLabel() ? undefined : ""}
      data-was={props.was ? "" : undefined}
    >
      <Show when={hasLabel()}>
        <label class="k2-field-label" id={label} for={nativeId?.() ?? control} title={labelText()}>
          {labelLine()}
        </label>
      </Show>
      {deed}
      {content}
      {was}
      {messageLine}
    </div>
  );
};

/** The field around a control, if any: its ids, its name and whether it is required. */
export const useField = () => useContext(FieldContext);

type InputBase = {
  /** Native control id for a separate label. Inside a Field its generated id wins. */
  id?: string;
  /** A problem and its explanation when a record column supplies its own label and error. */
  invalid?: boolean;
  describedBy?: string;
  /** A changed value accepted with Enter or by leaving the control (native change). */
  onCommit?: (value: string) => void;
  /**
   * A value usually read as it stands: plain text, with a light surface and a pencil under the pointer (on touch the
   * pencil always shows) and the ordinary field on focus. Its text never moves.
   */
  variant?: "subtle";
  /** The text in the field. */
  value?: string;
  /** A quiet example while the field is empty. */
  placeholder?: string;
  /**
   * The kind of text, which picks the phone's keyboard; `text` when not set. The search of a head is `HeadSearch`,
   * which brings its symbol, "/" and its words along. A plain `search` in a head keeps its field from 1024 px; on the
   * phone, where the other head actions hide, it stands as its symbol, and a tap goes into the field, which opens over
   * the head while it has the focus and folds back, its words kept, when the focus leaves or on Escape (unless
   * `onKeyDown` takes Escape itself with `preventDefault`). Where a host offers the
   * page's search in a bar of its own (`data-k2-host-search` on the v2 scope, as the Cloud shell's phone bar does),
   * the folded search leaves the head and the order of the Tab key on the phone, and the host focuses it; a head with
   * a path then opens it over the content's first row.
   */
  type?: "text" | "email" | "number" | "search" | "tel" | "url" | "password";
  /** An amount at the end of the field, with tabular figures; pair with `end` for its unit. */
  align?: "end";
  /**
   * The one amount a dialog or form is for, such as the sum of a payment: its value in 24 px figures at the end of a
   * field of 48 px (as `align="end"`), its `end` (a unit such as "€") quiet beside it. One per dialog; every other
   * field, other amounts too, keeps its size. A field of several lines ignores it.
   */
  amount?: boolean;
  /** A Tabler icon before the text, such as `search`. */
  icon?: string;
  /** A code value, such as a key, a token or an ID: the text in the monospace font, each character as wide as the next. */
  mono?: boolean;
  /**
   * With `type="password"`: an eye at the end that shows the value as text and hides it again. It keeps its name
   * ("Show password") and tells with `aria-pressed` whether the value shows; while it shows, the browser checks no
   * spelling, so the value goes to no spelling service, and no keyboard corrects or capitalises it, also in a form that
   * asks for autocorrect. Each field starts hidden.
   */
  reveal?: boolean;
  /** A text of several lines: it shows `rows` lines at least and grows with its words up to ten lines, then scrolls. */
  multiline?: boolean;
  /** The lines a multi-line field shows at least; 3 (80 px) when not set. */
  rows?: number;
  /**
   * With `multiline`: the field keeps its `rows` and scrolls inside instead of growing, so nothing below it moves while
   * a person writes, such as a short note in a dialog.
   */
  still?: boolean;
  /** The smallest number a `number` field takes. */
  min?: number;
  /** The largest number a `number` field takes. */
  max?: number;
  /** The name the value is sent under in a form; the field's name by default. */
  name?: string;
  /** The `id` of the form the value is sent with, when the field does not stand inside it (a form of the server). */
  form?: string;
  /**
   * The field takes the focus as the page opens, already in the server's markup: only for the one field a page is for,
   * such as the code to enter on a page of its own; never in a dialog or beside other content.
   */
  autofocus?: boolean;
  /** A name when the input stands without a Field, such as a search in a head. */
  label?: string;
  /** Called with the new text on every change. */
  onInput?: (value: string) => void;
  /**
   * A key in the field, such as Enter to search or Escape to clear; the handler may call `preventDefault`. While
   * `isComposingKey(event)` (`@k2b/stdlib/browser`) is true the key belongs to an input method (Japanese, Chinese, …):
   * Enter then confirms the characters and must not search.
   */
  onKeyDown?: (event: KeyboardEvent) => void;
  /**
   * The text field itself, to focus it (`input.focus()`) or select its text: `let input; <Input ref={input} />` or a
   * function that takes it.
   */
  ref?: HTMLInputElement | HTMLTextAreaElement | ((element: HTMLInputElement | HTMLTextAreaElement) => void);
  /** At the end inside the field: a quiet unit, a symbol, or a ghost icon button such as the filter of a search. */
  end?: JSX.Element;
  /** The value cannot be changed now: a grey well; the browser leaves it out of a form that is sent. */
  disabled?: boolean;
  /**
   * What the browser and a password manager may fill in, such as `username`, `current-password`, `new-password`,
   * `one-time-code` or `off`. It stands in the server's markup, where a password manager reads it.
   */
  autocomplete?: JSX.InputHTMLAttributes<HTMLInputElement>["autocomplete"];
  /** The most characters the field takes. */
  maxLength?: number;
  /** The keyboard a phone shows, such as `numeric` for a code or `email`; the kind of text (`type`) stays. */
  inputMode?: "none" | "text" | "decimal" | "numeric" | "tel" | "search" | "email" | "url";
  /** Whether the browser marks misspelt words; `false` for names, codes, keys and addresses. */
  spellcheck?: boolean;
  /** Whether a phone's keyboard starts words or sentences with a capital; `off` for names, codes and keys. */
  autocapitalize?: "off" | "none" | "on" | "sentences" | "words" | "characters";
};

/**
 * The rows a text of several lines asks for: the lines of its value, at least its `rows` (3) and at most ten. Where
 * the browser cannot size it to its words, these rows give it its height from the server's page on, so a long value
 * does not make it grow when the page comes alive; lines that wrap are added by `followText` then.
 */
const rowsFor = (value: string | undefined, rows = 3) => Math.max(rows, Math.min(10, (value ?? "").split("\n").length));

/** Whether the browser sizes a text of several lines to its words itself (CSS `field-sizing`, as v2.css asks). */
const sizesToText = () => typeof CSS !== "undefined" && CSS.supports("field-sizing", "content");

/**
 * Where the browser cannot, the height of a text of several lines follows its words: as you type, when its value
 * changes and when its width does (the way core's textarea does it). v2.css bounds it between `rows` and ten lines.
 */
const followText = (area: HTMLTextAreaElement, value: () => string | undefined) => {
  let disposed = false;
  const fit = () => {
    // a fit queued before the field left (a dialog that closes on save) has nothing to measure any more
    if (disposed || !area.isConnected) return;
    // For the moment of measuring, the field is at its least height, and a browser would pull every scroll above it
    // back to fit; each keeps where it was (the page too).
    const scrolls: [Element, number][] = [];
    for (let node = area.parentElement; node; node = node.parentElement) if (node.scrollTop > 0) scrolls.push([node, node.scrollTop]);
    const page = document.scrollingElement;
    if (page && page.scrollTop > 0 && !scrolls.some(([node]) => node === page)) scrolls.push([page, page.scrollTop]);
    // measured from its minimum (v2.css: `rows` lines), not from its height now: `auto` would keep the rows the
    // server asked for its first value, and a field emptied later would stay that high
    area.style.height = "0px";
    area.style.height = `${area.scrollHeight}px`;
    for (const [node, top] of scrolls) node.scrollTop = top;
  };
  createEffect(on(value, () => queueMicrotask(fit)));
  area.addEventListener("input", fit);
  let width = -1;
  const sizes = new ResizeObserver(([entry]) => {
    if (!entry || entry.contentRect.width === width) return;
    width = entry.contentRect.width;
    fit();
  });
  sizes.observe(area);
  onCleanup(() => {
    disposed = true;
    area.removeEventListener("input", fit);
    sizes.disconnect();
  });
};

/** Where a search sends its text (see `InputProps.send`). */
export type InputSend = {
  /** The page the search loads, such as `/app/accounts/groups`. */
  action: string;
  /** The rest of the address that the search keeps, as name and value; the field's own name is left out. */
  params?: Iterable<readonly [string, string]>;
  /** Searches in place with the text, where JavaScript runs; without it the page loads. */
  onSearch?: (text: string) => void;
  /** Escape clears nonempty text and submits the empty search once. A key handler may prevent this. */
  clearOnEscape?: boolean;
};

export type InputProps = InputBase &
  (
    | { send?: undefined }
    | {
        /**
         * A search that reaches the server also without JavaScript (with `type="search"`): the field is its own GET
         * form, named by `label`, and Enter loads `action` with `params` (the rest of the address, such as a list's
         * filters) and the text under `name`, which it needs. Where JavaScript runs, `onSearch` takes Enter instead and
         * the page searches in place. The field keeps its place and look, also in a head and folded on the phone. Never
         * put it inside another `<form>`: forms do not nest, and the browser drops the inner one.
         */
        send: InputSend;
        /** The name the search text is sent under, such as `q`. */
        name: string;
      }
  );

/** Hands the text field to a `ref` prop; Solid turns `ref={variable}` into a function that sets the variable. */
const forwardRef = (ref: InputProps["ref"], element: HTMLInputElement | HTMLTextAreaElement) => {
  if (typeof ref === "function") ref(element);
};

/**
 * Escape in the search of a head on the phone, where the field opens over the head only while it has the focus: it
 * folds the field back and keeps its words (the browser would clear them and leave the field open). A caller that
 * takes Escape itself (`onKeyDown` calls `preventDefault`) decides alone.
 */
const foldHeadSearch = (event: KeyboardEvent & { currentTarget: HTMLInputElement }) => {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
  const place = event.currentTarget.parentElement?.parentElement;
  if (!place?.matches('[data-slot="head"] > .k2-bar > .k2-bar-end')) return;
  if (!matchMedia(`not all and (min-width: ${textEdge.phoneBelow}px)`).matches) return;
  event.preventDefault();
  event.currentTarget.blur();
};

/**
 * Whether a search is the head's search that a host's bar opens on the phone (`data-k2-host-search`): folded away,
 * it leaves the order of the Tab key, so the bar's button is its one way in; the host still focuses it. Known in the
 * browser only, after the first render, which stays the server's.
 */
const useHostedHeadSearch = (input: () => HTMLInputElement | undefined, search: () => boolean) => {
  const [hosted, setHosted] = createSignal(false);
  onMount(() => {
    const place = input()?.parentElement?.parentElement;
    if (!search() || !place?.matches('[data-k2-host-search] [data-slot="head"] > .k2-bar > .k2-bar-end')) return;
    const phone = matchMedia(`not all and (min-width: ${textEdge.phoneBelow}px)`);
    const update = () => setHosted(phone.matches);
    update();
    phone.addEventListener("change", update);
    onCleanup(() => phone.removeEventListener("change", update));
  });
  return hosted;
};

/**
 * What `HeadSearch` adds to the `Input` it places (`head-search.tsx`): the marks, handlers and `ref` of the field's
 * box, for the head's search as its symbol, its overlay, "/", its words and its held menu. It comes through this
 * context, so an `Input` elsewhere carries none of its code.
 */
export type HeadSearchKit = (props: InputProps, end: () => unknown) => JSX.HTMLAttributes<HTMLElement> | undefined;
export const HeadSearchContext = createContext<HeadSearchKit>();

/** A round text field: 36 px, 1 px edge, a blue ring on focus. In a field it takes its name and error. */
export const Input = (incoming: InputProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const field = useField();
  let input: HTMLInputElement | undefined;
  const hosted = useHostedHeadSearch(
    () => input,
    () => props.type === "search",
  );
  // a head's search takes its kit before its end is made, so a search inside that end finds it taken
  const head = props.type === "search" ? useContext(HeadSearchContext)?.(props, () => end()) : undefined;
  // the end is made once, here (reading the prop twice would make its JSX twice)
  const end = resolveChildren(() => props.end);
  const t = useRevealMessages();
  // a password's eye: the value shows as text while it is pressed
  const reveal = () => props.reveal === true && props.type === "password" && !props.multiline;
  const [shown, setShown] = createSignal(false);
  const revealed = () => reveal() && shown();
  // The browser honours `autofocus` once, for the server's markup. A field made again in the browser (an island
  // renders anew) takes the focus itself, unless the person already put it elsewhere; the page does not scroll for it.
  let control: HTMLInputElement | HTMLTextAreaElement | undefined;
  onMount(() => {
    if (!props.autofocus || !control) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== control) return;
    control.focus({ preventScroll: true });
  });
  const invalid = () => field?.invalid || props.invalid;
  const shared = () => ({
    id: field?.control ?? props.id,
    name: props.name ?? field?.name,
    form: props.form,
    // in the server's markup only: a browser that honours a late attribute itself (WebKit) would take the focus from
    // where the person put it; a field made in the browser focuses itself on mount (below)
    autofocus: isServer ? props.autofocus : undefined,
    // An empty placeholder lets CSS keep the ordinary border when there is nothing to read.
    placeholder: props.placeholder ?? (props.variant === "subtle" ? "" : undefined),
    value: props.value ?? "",
    "aria-label": field?.label ? undefined : props.label,
    "aria-invalid": invalid() ? ("true" as const) : undefined,
    "aria-describedby": [field?.described, props.describedBy].filter(Boolean).join(" ") || undefined,
    required: field?.required || undefined,
    disabled: props.disabled,
    // written as attributes, so the first markup from the server already carries them (password managers read it)
    autocomplete: props.autocomplete,
    maxlength: props.maxLength,
    inputmode: props.inputMode,
    // a password shown as text is no text to check, correct or capitalise: the browser would send it to its spelling
    // service, and a phone's keyboard (or a form's `autocorrect="on"`) would change it as it is typed
    spellcheck: revealed()
      ? ("false" as const)
      : props.spellcheck === undefined
        ? undefined
        : props.spellcheck
          ? ("true" as const)
          : ("false" as const),
    autocapitalize: revealed() ? ("off" as const) : props.autocapitalize,
    autocorrect: revealed() ? ("off" as const) : undefined,
  });
  // a search sent to the server is its own GET form, with the same class and marks, so every rule of a head holds
  const send = () => (props.type === "search" ? props.send : undefined);
  const kept = () => {
    const own = props.name ?? field?.name;
    return [...(send()?.params ?? [])].filter(([name]) => name !== own);
  };
  return (
    <Dynamic
      {...head}
      component={send() ? "form" : "span"}
      method={send() ? "get" : undefined}
      action={send()?.action}
      role={send() ? "search" : undefined}
      // two searches on a page are two landmarks; each is named by its field's label
      aria-label={send() ? props.label : undefined}
      onSubmit={(event: SubmitEvent) => {
        const search = send()?.onSearch;
        if (!search) return;
        event.preventDefault();
        search(input?.value ?? "");
      }}
      class="k2-input"
      data-k2-part="Input"
      data-variant={props.variant}
      onClick={
        props.variant === "subtle"
          ? (event: MouseEvent) => {
              if (event.target === event.currentTarget || (event.target instanceof Element && event.target.hasAttribute("data-unit")))
                control?.focus();
            }
          : undefined
      }
      data-invalid={invalid() ? "" : undefined}
      data-disabled={props.disabled ? "" : undefined}
      data-multiline={props.multiline ? (props.rows ?? 3) : undefined}
      data-still={props.multiline && props.still ? "" : undefined}
      data-align={props.amount && !props.multiline ? "end" : props.align}
      data-amount={props.amount && !props.multiline ? "" : undefined}
      data-search={props.type === "search" ? "" : undefined}
      data-mono={props.mono ? "" : undefined}
      data-reveal={reveal() ? "" : undefined}
      style={props.multiline && props.rows !== undefined ? custom({ "--k2-rows": String(props.rows) }) : undefined}
    >
      <Show when={props.icon}>{(name) => <Icon name={name()} />}</Show>
      <For each={kept()}>{([name, value]) => <input type="hidden" name={name} value={value} />}</For>
      <Show
        when={props.multiline}
        fallback={
          <input
            {...shared()}
            ref={(element) => {
              input = element;
              control = element;
              forwardRef(props.ref, element);
            }}
            tabIndex={hosted() ? -1 : undefined}
            type={revealed() ? "text" : (props.type ?? "text")}
            min={props.min}
            max={props.max}
            onInput={(event) => props.onInput?.(event.currentTarget.value)}
            onChange={(event) => props.onCommit?.(event.currentTarget.value)}
            // on the field itself, not delegated: an overlay hears Escape on its own element, before the document
            on:keydown={(event) => {
              props.onKeyDown?.(event);
              const input = event.currentTarget;
              if (event.key === "Escape" && !event.defaultPrevented && !event.isComposing && input.value && send()?.clearOnEscape) {
                event.preventDefault();
                input.value = "";
                props.onInput?.("");
                input.form?.requestSubmit();
                return;
              }
              if (props.type === "search") foldHeadSearch(event);
            }}
          />
        }
      >
        {/* A textarea's value is its text: the server sends it there, so the first render already shows it; in the browser
            the value property holds it. HTML drops one newline at the start of a textarea's text, so the server sends
            one before the value: a value that starts with a blank line keeps it. */}
        <textarea
          {...shared()}
          rows={rowsFor(props.value, props.rows)}
          ref={(element) => {
            control = element;
            forwardRef(props.ref, element);
            if (!sizesToText()) followText(element, () => props.value);
          }}
          onInput={(event) => props.onInput?.(event.currentTarget.value)}
          onChange={(event) => props.onCommit?.(event.currentTarget.value)}
          on:keydown={(event) => props.onKeyDown?.(event)}
        >
          {isServer ? `\n${props.value ?? ""}` : undefined}
        </textarea>
      </Show>
      <Show when={end() !== undefined || reveal()}>
        <span class="k2-input-end" data-unit={props.variant === "subtle" && typeof end() === "string" ? "" : undefined}>
          {/* in the server's markup already, so the field keeps its width when the page comes alive */}
          <Show when={reveal()}>
            <Button
              variant="ghost"
              icon={shown() ? "eye-off" : "eye"}
              label={t().showPassword}
              pressed={shown()}
              disabled={props.disabled}
              onClick={() => setShown((now) => !now)}
            />
          </Show>
          {end()}
        </span>
      </Show>
      <Show when={props.variant === "subtle" && !props.disabled}>
        <span class="k2-input-pencil" aria-hidden="true">
          <Icon name="pencil" />
        </span>
      </Show>
    </Dynamic>
  );
};

export type SelectOption = {
  /** The value that is sent. */
  value: string;
  /** The words shown for it. */
  label: string;
  /** A Tabler icon before the words, in the list and in the closed field, such as `arrow-up` for a high priority. */
  icon?: string;
  /** The data colour of the option: of its icon, or of a dot where it has none, such as the colour of a tag. */
  color?: string;
  /** A face before the words in place of an icon: a person's avatar or a thing's mark. */
  face?: LookupFace;
  /** One quiet line under the label in the open list; the selected field still shows only the label. */
  description?: string;
  /** Short supporting words at the end of the option, as in a MenuItem. */
  meta?: string;
  /** The option cannot be chosen now. */
  disabled?: boolean;
};

type SelectShared = {
  /** Show a settled choice like a subtle Input until hover, focus or opening. */
  variant?: "subtle";
  /** A stable id on the visible control, before and after the list behaviour loads. */
  id?: string;
  /** The name the value is sent under in a form; the field's name by default. */
  name?: string;
  /** A name for the selection when it stands without a Field. */
  label?: string;
  /**
   * The choice cannot be changed now (while saving, or a setting the person may not change): a grey well like a
   * disabled input, the chosen value still shown; it takes no focus and the browser leaves it out of a sent form. One
   * option that cannot be chosen takes `disabled` in its `SelectOption`.
   */
  disabled?: boolean;
};

export type SelectProps = SelectShared & {
  /** The options: words, or a value with its words. */
  options: readonly (string | SelectOption)[];
  /** The words while nothing is chosen, such as "Choose a customer". */
  placeholder?: string;
  /**
   * From 8 options on, the open list has a search at its top; an option with an empty value does not count. It is
   * decided when the list opens. `false` leaves it out. `true` makes the field itself the search.
   */
  search?: false;
} & (
    | {
        multiple?: false;
        /** The chosen value. With `onChange` the caller holds it; without, the selection keeps the choice itself. */
        value?: string;
        /** Called with the value a person chose. */
        onChange?: (value: string) => void;
      }
    | {
        /**
         * Several options may be chosen, for a set too long for a `Choice`: the field stays one line and shows the chosen
         * words in the order of the options, joined by commas, cut at its end; the list stays open while a person picks
         * and has a check at each chosen option. A form gets one entry per chosen value.
         */
        multiple: true;
        /** The chosen values. With `onChange` the caller holds them; without, the selection keeps them itself. */
        value?: readonly string[];
        /** Called with all chosen values after each change. */
        onChange?: (values: string[]) => void;
      }
  );

/** A `Select` whose field is a search: over `options` that are already there, or over what `load` brings. */
export type SelectSearchProps = SelectShared & {
  /** The words in the empty field say what is searched, such as "Search people". */
  placeholder: string;
  /**
   * How many options the list shows at once, at most 50: 8 for a search with `load`, 50 for a list of `options`. A line
   * says so when there are more.
   */
  limit?: number;
  /** The one line when nothing matches, such as "Nobody found". */
  noResults?: string;
  /**
   * The list opens as soon as someone enters the field, before the first letter, for a set people choose from more than
   * they search it, such as the people of a team. With `load` the first page comes with the empty text, the field has
   * the arrow of a list instead of a magnifier, and with `multiple` it stays open after a choice.
   */
  openOnFocus?: boolean;
} & (
    | {
        /** The field searches the labels and the supporting words of `options`. */
        search: true;
        /** The options: words, or a value with its words. */
        options: readonly (string | SelectOption)[];
        load?: undefined;
      }
    | {
        search?: true;
        options?: undefined;
        /**
         * Loads the matches for the typed text, the best first. Filter and limit on the server and pass `signal` to the
         * request. The field is a search, not a list: a magnifier leads it, nothing opens or loads before the first
         * letter, and a choice closes the list. With `openOnFocus` it is a list that is there at once.
         * `limit` is one more than the list shows, so it knows of more.
         */
        load: LookupLoad;
        /** The names of the chosen values, which the page already knows, so its first picture shows them. */
        known?: readonly LookupItem[];
        /** Finds the names of chosen values the page does not know. */
        resolve?: LookupResolve;
        /** Characters a search needs before it loads: 1 by default. With more, a line asks for them. Not with `openOnFocus`. */
        minChars?: number;
      }
  ) &
  (
    | {
        multiple?: false;
        /** The chosen value, or `""` for none. With `onChange` the caller holds it. */
        value?: string;
        /** Called with the value a person chose, and with `""` when they cleared it. */
        onChange?: (value: string) => void;
      }
    | {
        /** Several values may be chosen: each is a chip in the field. A list of `options` stays open. */
        multiple: true;
        /** The chosen values, in the order of their chips. With `onChange` the caller holds them. */
        value?: readonly string[];
        /** Called with all chosen values after each change. */
        onChange?: (values: string[]) => void;
      }
  );

/** The behaviour of every Select, loaded once: when the page is idle, or when someone opens one first. */
let selectLive: Promise<typeof import("./select-live")> | undefined;
const loadSelectLive = () =>
  (selectLive ??= import("./select-live").catch((error: unknown) => {
    // the next press asks again
    selectLive = undefined;
    throw error;
  }));

/**
 * The field wraps a single chosen label beside the chevron. Addresses keep their start and domain.
 * The list opens below the field with the keyboard,
 * typeahead and a check at the chosen option (the behaviour layer on the ui-sdk core). The list is at least as wide as
 * its field, and from 8 options on it has a search at its top. The value reaches a form through core's form input: sent
 * under the field's name, validated when the field is required, put back by the form's reset, with a `change` event.
 *
 * The server and the first picture draw the trigger and the form input alone; the behaviour (`select-live.tsx`) loads
 * when the page is idle and takes their place when someone opens the select. Until it is there one opening (a press,
 * Enter, Space or an arrow) waits for it, quietly busy, and Escape or leaving the trigger lets it go; other keys do
 * nothing yet. If it cannot load, the field says so and the next press asks again.
 *
 * With `search` or `load` the field itself is the search (`select-search.tsx`): people type into it, the matches stand
 * under it, and with `multiple` each chosen value is a chip in it.
 */
export const Select = (incoming: SelectProps | SelectSearchProps) => {
  if (incoming.search || "load" in incoming) return <SelectSearch select={safeProps(incoming)} field={useField()} />;
  return <SelectButton {...incoming} />;
};

const SelectButton = (incoming: SelectProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const field = useField();
  const t = useControlMessages();
  const failure = createUniqueId();
  let trigger: HTMLButtonElement | undefined;
  field?.named(() => trigger?.focus());
  const label = () => selectedWords(props, selectValues(props));
  const placeholder = () => (label() === undefined ? "" : undefined);
  const [Live, setLive] = createSignal<typeof import("./select-live").SelectLive>();
  const [pending, setPending] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  let focused = false;
  let input: HTMLInputElement | undefined;
  // the value it began with is the input's default too, which a form's reset puts back
  createRenderEffect(() => {
    const value = props.multiple ? "" : (props.value ?? "");
    if (input) input.defaultValue = value;
  });
  onMount(() => {
    noteTouch();
    whenIdle(() => void loadSelectLive().catch(() => undefined));
  });
  // A waiting opening goes with Escape anywhere, a press elsewhere or the focus moving elsewhere, also when the trigger
  // never had the focus (a mouse press does not focus a button in WebKit).
  const elsewhere = (event: Event) => {
    if (!(event.target instanceof Node && trigger?.contains(event.target))) setPending(false);
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key === "Escape") setPending(false);
  };
  createEffect(() => {
    if (!pending()) return;
    document.addEventListener("pointerdown", elsewhere, true);
    document.addEventListener("focusin", elsewhere, true);
    document.addEventListener("keydown", escape, true);
    onCleanup(() => {
      document.removeEventListener("pointerdown", elsewhere, true);
      document.removeEventListener("focusin", elsewhere, true);
      document.removeEventListener("keydown", escape, true);
    });
  });
  const open = () => {
    if (props.disabled || pending()) return;
    setFailed(false);
    setPending(true);
    loadSelectLive().then(
      (module) => {
        if (!pending()) return;
        setPending(false);
        focused = document.activeElement === trigger;
        setLive(() => module.SelectLive);
      },
      () => {
        if (!pending()) return;
        setPending(false);
        setFailed(true);
      },
    );
  };
  return (
    <Show
      when={Live()}
      fallback={
        <>
          <button
            ref={(element) => {
              trigger = element;
            }}
            type="button"
            id={props.id}
            class="k2-input"
            data-k2-part="Select"
            data-variant={props.variant}
            data-select=""
            data-multiple={props.multiple ? "" : undefined}
            data-slot="select-trigger"
            role="combobox"
            aria-haspopup="listbox"
            aria-expanded="false"
            aria-labelledby={field?.label}
            aria-label={field?.label ? undefined : props.label}
            aria-describedby={[field?.described, failed() ? failure : undefined].filter(Boolean).join(" ") || undefined}
            aria-invalid={field?.invalid ? "true" : undefined}
            aria-required={field?.required ? "true" : undefined}
            aria-busy={pending() ? "true" : undefined}
            disabled={props.disabled}
            title={failed() ? t().listFailed : undefined}
            data-placeholder={placeholder()}
            data-closed=""
            data-required={field?.required ? "" : undefined}
            data-invalid={field?.invalid ? "" : undefined}
            data-disabled={props.disabled ? "" : undefined}
            data-pending={pending() ? "" : undefined}
            data-failed={failed() ? "" : undefined}
            onClick={open}
            onFocusOut={() => setPending(false)}
            onKeyDown={(event) => {
              // a composition belongs to an input method, not to the list
              if (event.isComposing || event.keyCode === 229) return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                // Enter and Space press the button, which its click carries
                event.preventDefault();
                open();
              }
            }}
          >
            <ChosenFace select={props} chosen={selectValues(props)} />
            <span class="k2-input-value" data-placeholder={placeholder()}>
              <span data-slot="select-value" data-placeholder={placeholder()}>
                <Show when={label()} fallback={props.placeholder ?? ""}>
                  {(text) => (
                    <Show when={props.multiple} fallback={<Ends text={text()} />}>
                      {text()}
                    </Show>
                  )}
                </Show>
              </span>
            </span>
            <Icon name={failed() ? "alert-circle" : "chevron-down"} />
          </button>
          <Show when={failed()}>
            <span class="k2-hidden-text" id={failure}>
              {t().listFailed}
            </span>
          </Show>
          {/* the form input core puts beside its trigger: sent under the name, required, and reset with the form to
              the value it began with; a form that finds it empty and required focuses it, and it hands that on */}
          <Show when={props.multiple}>
            <SelectEntries name={props.name ?? field?.name} values={selectValues(props)} disabled={props.disabled} />
          </Show>
          <input
            data-slot="select-form-input"
            name={props.multiple ? undefined : (props.name ?? field?.name)}
            ref={(element) => {
              input = element;
              // with several values the entries carry the form's data; this input only holds whether any is chosen, so
              // a reset keeps the choice the label and the entries still show
              element.defaultValue = props.multiple ? selectValues(props).join(",") : (props.value ?? "");
            }}
            value={props.multiple ? selectValues(props).join(",") : (props.value ?? "")}
            required={field?.required}
            disabled={props.disabled}
            aria-hidden="true"
            tabIndex={-1}
            onFocus={() => trigger?.focus()}
            style={formInputStyle}
          />
        </>
      }
    >
      {(SelectLive) => <Dynamic component={SelectLive()} select={props} field={field} focus={focused} />}
    </Show>
  );
};

export type CodeInputProps = {
  /** The code. With `onInput` the caller holds it; without, the field keeps it. */
  value?: string;
  onInput?: (value: string) => void;
  /** The last box is filled: the whole code, such as to check it at once. */
  onComplete?: (value: string) => void;
  /** How many characters the code has, one box each (6 by default). */
  length?: number;
  /** Which characters it takes: `digits` (the default, with the number keyboard on a phone) or `alphanumeric`. */
  characters?: "digits" | "alphanumeric";
  /** The name the value is sent under in a form; the field's name by default. */
  name?: string;
  /** A name when the code stands without a Field. */
  label?: string;
  disabled?: boolean;
  /**
   * What the browser may fill in: `one-time-code` (the default) lets a phone offer the code from a message and a
   * password manager fill it; `off` for a code shown on another device, such as a pairing code.
   */
  autocomplete?: "one-time-code" | "off";
};

/**
 * A one-time or pairing code: a box per character (36 px, round like an input), one real input under them that takes
 * typing, pasting and autofill, and is what assistive technology hears and a form sends (the behaviour layer on the
 * ui-sdk core).
 */
export const CodeInput = (incoming: CodeInputProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const field = useField();
  const length = () => props.length ?? 6;
  const code = useCode(() => ({
    ...(props.onInput ? { value: props.value ?? "" } : { defaultValue: props.value ?? "" }),
    onValueChange: (next: string) => props.onInput?.(next),
    onValueCommit: (next: string) => props.onComplete?.(next),
    maxLength: length(),
    pattern: props.characters ?? "digits",
    autoComplete: props.autocomplete ?? "one-time-code",
    disabled: props.disabled,
    required: field?.required,
    name: props.name ?? field?.name,
  }));
  return (
    <code.Root
      class="k2-code"
      data-k2-part="CodeInput"
      data-invalid={field?.invalid ? "" : undefined}
      data-disabled={props.disabled ? "" : undefined}
    >
      <code.Control
        id={field?.control}
        aria-label={field?.label ? undefined : props.label}
        aria-invalid={field?.invalid ? "true" : undefined}
        aria-describedby={field?.described}
      />
      <code.Group class="k2-code-boxes">
        <For each={Array.from({ length: length() }, (_, index) => index)}>
          {(index) => (
            <code.Slot index={index} class="k2-code-box">
              {(state: { char?: string | null; hasFakeCaret?: boolean }) => (
                <>
                  {state.char ?? ""}
                  <Show when={state.hasFakeCaret}>
                    <span class="k2-code-caret" />
                  </Show>
                </>
              )}
            </code.Slot>
          )}
        </For>
      </code.Group>
    </code.Root>
  );
};

export type TagsInputProps = {
  /** The values, in their order. With `onChange` the caller holds them; without, the field keeps them. */
  value?: readonly string[];
  onChange?: (values: string[]) => void;
  /**
   * Show a check at the end of the field. With text it adds a value and stays open. A plain tag
   * stays in the input until its chip appears. With no text the check calls `onDone`.
   */
  onDone?: () => void;
  /** Values to pick from while typing; any other text becomes a value too, on Enter. */
  suggestions?: readonly string[];
  placeholder?: string;
  /** The name the values are sent under, one entry each; the field's name by default. */
  name?: string;
  /** A name when the field stands without a Field. */
  label?: string;
  disabled?: boolean;
  /**
   * `email`: e-mail addresses, as the To of a message. A comma, a semicolon or a new line ends an address too, a
   * paste of several becomes several chips (`Name <address>` and `"Berg, Anna" <address>` as well), and a text that is
   * no address stays in the field with a sentence why, and keeps the form from being sent. A value is the address in
   * the form it was given (`Name <address>`); the same address twice, in any case, is one chip. The phone shows its
   * keyboard for addresses.
   */
  type?: "email";
  /** How many values the field takes; more are not added, and a sentence says so. With `email` 200 (one To of Mail). */
  max?: number;
};

/**
 * Several short values, such as domains or server addresses: each a chip with its remove button, typed into the field
 * after them; Enter adds the text, Backspace in an empty field takes the last chip back (the behaviour layer on the
 * ui-sdk core). The field grows by a line when the chips need one.
 */
export const TagsInput = (incoming: TagsInputProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const field = useField();
  const t = useControlMessages();
  const [own, setOwn] = createSignal<string[]>([...(props.value ?? [])]);
  const values = () => (props.onChange ? [...(props.value ?? [])] : own());
  const email = () => props.type === "email";
  // Hold a draft for address parsing and for the move from the input to its check button.
  const [query, setQuery] = createSignal("");
  let composing = false;
  // What the field says under its chips: a text that is no address (it keeps the form from being sent) and values it
  // left out over `max`, each a sentence of its own; and what assistive technology hears of a change.
  const [refused, setRefused] = createSignal<string>();
  const [overflow, setOverflow] = createSignal<string>();
  const [heard, setHeard] = createSignal("");
  const rejected = () => refused() !== undefined;
  const noticeId = createUniqueId();
  // a status says each change, also the same words twice: it is emptied first, so the new words are a change
  const say = (words: string) => {
    setHeard("");
    queueMicrotask(() => setHeard(words));
  };
  const max = () => props.max ?? (email() ? 200 : Number.POSITIVE_INFINITY);
  const keyOf = (value: string) => (email() ? addressKey(value) : value);
  // the values as the field holds them: trimmed, each once, at most `max` (for every kind of value)
  const commit = (next: string[]) => {
    const seen = new Set<string>();
    const clean = next
      .map((value) => value.trim())
      .filter((value) => {
        const key = keyOf(value);
        if (!value || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    const kept = clean.slice(0, max());
    const left = clean.length - kept.length;
    setOverflow(left > 0 ? (email() ? t().tooManyAddresses({ max: max(), left }) : t().tooManyValues({ max: max(), left })) : undefined);
    if (email() && kept.length < values().length) say(t().addressesRemoved({ count: values().length - kept.length }));
    else if (email() && kept.length > values().length) say(t().addressesAdded({ count: kept.length - values().length }));
    setOwn(kept);
    props.onChange?.(kept);
  };
  // The addresses in a text become chips. While typing (not `final`) only entries a separator closed are taken, and
  // a text with no address yet is left as it is typed; Enter, a paste and leaving the field take the last entry too,
  // and what is no address then stays in the field with a sentence why.
  const take = (text: string, final: boolean) => {
    const { found, rest } = scanAddresses(text, { final });
    if (!found.length && !final) {
      setQuery(text);
      setRefused(undefined);
      return;
    }
    if (found.length) commit([...values(), ...found]);
    setQuery(rest);
    // cut by characters, so a long text never ends in half an emoji
    const letters = Array.from(rest);
    const shown = letters.length > 60 ? `${letters.slice(0, 59).join("")}…` : rest;
    setRefused(final && rest ? t().notAnAddress({ text: shown }) : undefined);
  };
  // A multiple combobox toggles a matching option on Enter. Only offer additions, even when a suggestion is a chip.
  const matchKey = (value: string) => keyOf(value.trim()).toLowerCase();
  const selected = createMemo(() => new Set(values().map(matchKey)));
  // A controlled editor can decline a change or accept it after a request. Only the matching chip
  // confirms this draft. Further typing cancels the link so a late response cannot erase newer text.
  // Only a newly confirmed chip can use the caller's normalised spacing and Unicode spelling.
  // Keep the original text sent to onChange and the ordinary rules for repeats and addresses.
  const confirmationKey = (key: string) => key.replace(/\s+/gu, " ").normalize("NFC");
  let proposed: string | undefined;
  createRenderEffect(
    on(selected, (keys, previous) => {
      if (!proposed) return;
      for (const key of keys) {
        if (previous?.has(key) || confirmationKey(key) !== proposed) continue;
        proposed = undefined;
        setQuery("");
        return;
      }
    }),
  );
  const changeTags = (next: string[]) => {
    const added = next.at(-1);
    if (added && next.length > values().length) {
      // A repeat keeps the original chip, including its spelling.
      const key = matchKey(added);
      if (selected().has(key)) return setQuery("");
      if (props.onDone && query()) proposed = confirmationKey(key);
    }
    commit(next);
  };
  const items = (): ChoiceItem[] =>
    [...new Set(props.suggestions)].filter((value) => !selected().has(matchKey(value))).map((value) => ({ value, label: value }));
  // the core's input owns its id, so the field's label names it through aria-labelledby; a press on the label focuses it
  let input: HTMLInputElement | undefined;
  field?.named(() => input?.focus());
  // a refused text keeps the form from being sent, with the field's own sentence as the reason
  createRenderEffect(() => {
    // read before the input is there too, so the effect follows the sentence from the start
    const reason = refused() ?? "";
    input?.setCustomValidity(reason);
  });
  // Without `onChange` the given values are where a form's reset returns to. The values are held here for every kind
  // (core only shows them), so `max` holds for what core keeps too, and the field puts them back itself.
  const initial = [...(props.value ?? [])];
  let chips: HTMLElement | undefined;
  const ours = (event: Event) => event.target instanceof HTMLFormElement && !!chips && event.target.contains(chips);
  const onReset = (event: Event) => {
    if (props.onChange || !ours(event)) return;
    setOwn(initial);
    setQuery("");
    setRefused(undefined);
    setOverflow(undefined);
  };
  // Sending while the focus is still in the field takes the typed addresses first, as leaving it would; a text that
  // is no address then keeps the form from being sent, with its sentence.
  const onSubmit = (event: Event) => {
    if (!email() || !ours(event) || !query().trim()) return;
    take(query(), true);
    if (!rejected()) return;
    event.preventDefault();
    event.stopPropagation();
    input?.reportValidity();
  };
  // leaving the field and its suggestions takes the last entry, as Enter does (a press outside too: core keeps the text)
  const onLeave = (event: FocusEvent) => {
    const to = event.relatedTarget;
    const list = input?.getAttribute("aria-controls");
    const popup = list ? document.getElementById(list) : null;
    if (to instanceof Node && (chips?.contains(to) || popup?.contains(to))) return;
    if (query().trim()) take(query(), true);
  };
  const finish = () => {
    if (props.disabled || composing) return;
    const text = query().trim();
    if (!text) return props.onDone?.();
    if (email()) take(text, true);
    else changeTags([...values(), text]);
    input?.focus({ preventScroll: true });
  };
  onMount(() => {
    document.addEventListener("reset", onReset);
    document.addEventListener("submit", onSubmit, true);
    onCleanup(() => {
      document.removeEventListener("reset", onReset);
      document.removeEventListener("submit", onSubmit, true);
    });
  });
  const combo = useCombobox(() => ({
    items: items(),
    multiple: true as const,
    allowCustomValue: true,
    // the values are held here: a paste adds several at once, and `max` leaves nothing in core that does not show
    value: values(),
    // typing: a separator turns the addresses before it into chips; anything else is typed on, and the sentence of a
    // refused text goes while it is fixed
    ...(email() || props.onDone
      ? {
          query: query(),
          // Core skips onValueChange for an exact repeat, so let it clear that query itself.
          keepQuery: email() ? !values().includes(query().trim()) : !selected().has(matchKey(query())),
          onQueryChange: (next: string, { reason }: { reason: string }) => {
            if (!email()) {
              // The list closes before Tab or a pointer press can reach the check. Keep the text for that press.
              if (reason === "input-change" || reason === "item-press" || reason === "escape-key" || reason === "reset") {
                proposed = undefined;
                setQuery(next);
              }
              return;
            }
            if (/[,;\n]/.test(next)) return take(next, false);
            setQuery(next);
            if (rejected()) setRefused(undefined);
          },
        }
      : {}),
    onValueChange: (next: string[]) => {
      if (!email()) return changeTags(next);
      // Enter commits the typed text: as addresses, the rest stays in the field
      const added = next.filter((value) => !values().includes(value));
      if (next.length < values().length || !added.length) return commit(next);
      take(added.join(", "), true);
    },
    disabled: props.disabled,
    required: field?.required,
    name: props.name ?? field?.name,
  }));
  return (
    <>
      <combo.Chips
        ref={(element: HTMLElement) => {
          chips = element;
          if (email()) element.addEventListener("focusout", onLeave);
        }}
        class="k2-input"
        data-k2-part="TagsInput"
        data-tags=""
        data-with-end={props.onDone ? "" : undefined}
        aria-labelledby={field?.label}
        data-invalid={field?.invalid ? "" : undefined}
        data-disabled={props.disabled ? "" : undefined}
      >
        <For each={values()}>
          {(value) => (
            <combo.Chip class="k2-chip" value={value}>
              {value}
              <combo.ChipRemove class="k2-chip-x" value={value} aria-label={t().removeValue({ label: value })}>
                <Icon name="x" />
              </combo.ChipRemove>
            </combo.Chip>
          )}
        </For>
        <combo.Input
          ref={(element: HTMLElement) => {
            input = element as HTMLInputElement;
          }}
          placeholder={values().length ? undefined : props.placeholder}
          aria-labelledby={field?.label}
          aria-label={field?.label ? undefined : props.label}
          aria-invalid={field?.invalid || rejected() ? "true" : undefined}
          aria-describedby={[field?.described, refused() || overflow() ? noticeId : undefined].filter(Boolean).join(" ") || undefined}
          inputMode={email() ? "email" : undefined}
          autocomplete={email() ? "email" : undefined}
          onCompositionStart={() => {
            composing = true;
          }}
          onCompositionEnd={() => {
            composing = false;
          }}
          onKeyDown={(event: KeyboardEvent) => {
            if (!props.onDone || event.key !== "Enter" || isComposingKey(event) || composing) return;
            if (query().trim() || input?.getAttribute("aria-activedescendant")) return;
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) finish();
          }}
          onPaste={(event: ClipboardEvent) => {
            const text = event.clipboardData?.getData("text/plain") ?? "";
            if (!email() || !/[,;\s]/.test(text.trim()) || !input) return;
            event.preventDefault();
            // the pasted text stands where the selection was, as a plain paste would put it
            const typed = input.value;
            const from = input.selectionStart ?? typed.length;
            const to = input.selectionEnd ?? from;
            take(typed.slice(0, from) + text + typed.slice(to), true);
          }}
        />
        <Show when={props.onDone}>
          <span class="k2-input-end" onPointerDown={(event) => event.preventDefault()}>
            <Button variant="ghost" icon="check" label={t().done} disabled={props.disabled} onClick={finish} />
          </span>
        </Show>
      </combo.Chips>
      {/* why a text was not taken, under the chips; a refused text keeps the form from being sent */}
      <Show when={refused() || overflow()}>
        <span class="k2-field-message" id={noticeId} data-error={refused() ? "" : undefined}>
          {[refused(), overflow()].filter(Boolean).join(" ")}
        </span>
      </Show>
      <Show when={email()}>
        <span class="k2-hidden-text" role="status">
          {heard()}
        </span>
      </Show>
      {/* core's form input validates and resets the field; the values are sent one entry each under the name */}
      <combo.FormInput />
      <Show when={props.name ?? field?.name}>
        {(name) => <For each={values()}>{(value) => <input type="hidden" name={name()} value={value} disabled={props.disabled} />}</For>}
      </Show>
      <Show when={props.suggestions?.length}>
        <combo.Popup
          class="k2-menu"
          data-listbox=""
          sideOffset={4}
          collisionPadding={8}
          option={(item: ChoiceItem) => (
            <combo.Item class="k2-mi" value={item.value} label={item.label}>
              {item.label}
            </combo.Item>
          )}
        />
      </Show>
    </>
  );
};

export type ImageInputProps = {
  /** The address of the image (a URL or a data URL); `null` or empty for none. */
  value?: string | null;
  /** The new image, made from the picked file by `transform`, or `null` when it was removed. */
  onChange: (value: string | null) => void;
  /**
   * Turns the picked file into the value. By default a square picture of 512 px as a data URL (as for an avatar or a
   * logo); pass your own to upload the file and return its address.
   */
  transform?: (file: File) => Promise<string>;
  /** The file types to take, like the `accept` attribute; images by default. */
  accept?: string;
  /** A round preview, for a person's picture. */
  round?: boolean;
  /** The name the value is sent under in a form; the field's name by default. */
  name?: string;
  /** A name when the picker stands without a Field. */
  label?: string;
  disabled?: boolean;
};

const imageAccept = "image/jpeg,image/png,image/gif,image/webp,image/svg+xml,.jpg,.jpeg,.png,.gif,.webp,.svg";

const squareImage = async (file: File): Promise<string> => {
  const { img } = await import("../inputs/image-tools");
  return img.presets.avatar(file);
};

/**
 * An image to pick: its preview (48 px), a button to choose or change it and one to remove it; a file dropped or
 * pasted on it counts as picked (the behaviour layer on the ui-sdk core). While the file is read, the choose button
 * turns busy; a file that cannot be read says so at the field.
 */
export const ImageInput = (incoming: ImageInputProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const field = useField();
  field?.group();
  const t = useControlMessages();
  const [busy, setBusy] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const value = () => props.value || null;
  // The last pick wins: a file picked while an earlier one is still read replaces it, and the earlier one's value is
  // dropped when it arrives, so the image shown, the value sent and "Bild gewählt" all name the same file.
  let picks = 0;
  const take = async (file: File | undefined) => {
    if (!file) return;
    const mine = ++picks;
    setBusy(true);
    setFailed(false);
    try {
      const made = await (props.transform ?? squareImage)(file);
      if (mine === picks) props.onChange(made);
    } catch {
      if (mine === picks) setFailed(true);
    } finally {
      if (mine === picks) setBusy(false);
    }
  };
  // The file input only picks: it has no name, so a form never sends the file itself, and it is required only while
  // there is no image yet. What the form sends is the value, in a hidden input under the name.
  const pick = useFilePick(() => ({
    accept: props.accept ?? imageAccept,
    // not disabled while a picked file is read: a disabled input is left out of the form's checks, so a required
    // field would let the form go without its image (a second pick meanwhile replaces the first, see `take`)
    disabled: props.disabled,
    required: (field?.required && !value()) || undefined,
    onValueChange: (files: File[]) => void take(files[0]),
    onReject: () => setFailed(true),
    announcement: (change) => (change.added.length ? t().imageChosen : change.rejected.length ? t().imageFailed : null),
  }));
  const name = () => props.name ?? field?.name;
  return (
    <pick.Root
      class="k2-image"
      data-k2-part="ImageInput"
      role={field?.label ? undefined : "group"}
      aria-label={field?.label ? undefined : props.label}
    >
      <pick.Dropzone class="k2-image-preview" data-round={props.round ? "" : undefined}>
        <Show when={value()} fallback={<Icon name="photo" />}>
          {(source) => <img src={source()} alt="" />}
        </Show>
      </pick.Dropzone>
      <span class="k2-image-end">
        <pick.Trigger
          class="k2-btn"
          data-k2-part="Button"
          disabled={props.disabled}
          aria-busy={busy() ? "true" : undefined}
          data-busy={busy() ? "" : undefined}
          aria-describedby={field?.described}
        >
          <Icon name={value() ? "pencil" : "photo-plus"} />
          <span class="k2-btn-label">{value() ? t().changeImage : t().chooseImage}</span>
          <Show when={busy()}>
            <span class="k2-btn-busy" aria-hidden="true">
              <Icon name="loader-2" />
            </span>
          </Show>
        </pick.Trigger>
        <Show when={value()}>
          <Button
            danger
            variant="ghost"
            icon="trash"
            label={t().removeImage}
            disabled={props.disabled || busy()}
            onClick={() => props.onChange(null)}
          />
        </Show>
      </span>
      <pick.Input />
      <Show when={name()}>{(sent) => <input type="hidden" name={sent()} value={value() ?? ""} disabled={props.disabled} />}</Show>
      <Show when={failed()}>
        <span class="k2-image-failed" role="alert">
          {t().imageFailed}
        </span>
      </Show>
    </pick.Root>
  );
};

export type SliderProps = {
  /** The number. With `onChange` the caller holds it; without, the slider keeps it. */
  value?: number;
  /** Double-clicking the track or thumb returns to this number, within the range and on its step. */
  resetValue?: number;
  /** Called on every step of a drag or a key. */
  onChange?: (value: number) => void;
  /** Called once a drag or a key press ends, with the final number: for saving. */
  onCommit?: (value: number) => void;
  /** The smallest number (0 by default). */
  min?: number;
  /** The largest number (100 by default). */
  max?: number;
  /** The step between two numbers (1 by default). */
  step?: number;
  /** How the number reads at the end and for assistive technology, such as `{ style: "percent" }` or a unit. */
  format?: Intl.NumberFormatOptions;
  /** A unit the number format has no word for, such as `px`: it reads after the number, also for assistive technology. */
  unit?: string;
  /** The name the number is sent under in a form; the field's name by default. */
  name?: string;
  /** A name when the slider stands without a Field. */
  label?: string;
  /** The number cannot be changed now: dimmed, the value still shown. */
  disabled?: boolean;
};

/**
 * A number on a range, such as a volume, a zoom or an opacity: a track with one round thumb in the control's 36 px, the
 * number as it reads at the end. The track is filled from its start to the thumb; where 0 lies between `min` and `max`,
 * it is filled from 0 to the thumb instead, so 0 shows no fill. Arrows, Page keys, Home and End move it; a phone's screen reader adjusts it with its
 * own gestures (the behaviour layer on the ui-sdk core).
 */
export const Slider = (incoming: SliderProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const field = useField();
  const locale = useLocale();
  const initial = props.value ?? props.min ?? 0;
  const withUnit = (text: string) => (props.unit && text ? `${text} ${props.unit}` : text);
  // on both sides of 0 a value is a change in one of two directions, so the track fills from 0 (v2.css). The percent is
  // rounded as core rounds the thumb's, so at 0 nothing is left of the fill
  const zero = () => {
    const min = props.min ?? 0;
    const max = props.max ?? 100;
    return min < 0 && max > 0 ? Math.round(((0 - min) / (max - min)) * 100 * 1e4) / 1e4 : undefined;
  };
  const range = useRange(() => ({
    ...(props.onChange ? { value: props.value ?? props.min ?? 0 } : { defaultValue: props.value ?? props.min ?? 0 }),
    onValueChange: (next: number) => props.onChange?.(next),
    onValueCommit: (next: number) => props.onCommit?.(next),
    min: props.min,
    max: props.max,
    step: props.step,
    format: props.format,
    locale: locale(),
    disabled: props.disabled,
    name: props.name ?? field?.name,
    thumbInputId: field?.control,
  }));
  return (
    <range.Root
      class="k2-slider"
      data-k2-part="Slider"
      data-disabled={props.disabled ? "" : undefined}
      data-from-zero={zero() === undefined ? undefined : ""}
      style={zero() === undefined ? undefined : `--k2-slider-zero:${zero()}%`}
      aria-label={field?.label ? undefined : props.label}
      aria-labelledby={field?.label}
      aria-describedby={field?.described}
    >
      <range.Control
        class="k2-slider-control"
        onDblClick={(event: MouseEvent) => {
          const value = props.resetValue;
          if (value !== undefined) range.reset(value, event);
        }}
      >
        <range.Track class="k2-slider-track">
          <range.Indicator class="k2-slider-fill" />
        </range.Track>
        <range.Thumb
          class="k2-slider-thumb"
          input={{
            valueText: (attrs: Record<string, unknown>) => withUnit(String(attrs["aria-valuetext"] ?? attrs["aria-valuenow"] ?? "")),
            get "aria-describedby"() {
              return field?.described;
            },
            get "aria-invalid"() {
              return field?.invalid ? "true" : undefined;
            },
            // a form's reset returns a native range input to its default; the default is the slider's first value, so
            // the input, the number shown and the value sent come back together
            ref: (element: HTMLElement) => {
              (element as HTMLInputElement).defaultValue = String(initial);
            },
          }}
        />
      </range.Control>
      <range.Value class="k2-slider-value">{(state: { text?: string }) => withUnit(state.text ?? "")}</range.Value>
      <range.Input />
    </range.Root>
  );
};

export type ColorInputProps = {
  /** The colour as `#rrggbb`. With `onChange` the caller holds it; without, the picker keeps it. */
  value?: string;
  /** Called on every change, with `#rrggbb`. */
  onChange?: (value: string) => void;
  /** Called once a drag, a typed colour or a press on a swatch ends: for saving. */
  onCommit?: (value: string) => void;
  /**
   * Colours to pick at a press, such as the colours of the app's areas. A tone of the data palette (`dataColorTones`)
   * is named by its colour ("Emerald") and drawn in its light step on a dark page; an own colour may bring its name as
   * `{ value, label }`. A named swatch shows its name as a tip.
   */
  swatches?: readonly (string | { value: string; label: string })[];
  /** Keep the presets and the custom colour button on one line. The code moves into the picker. */
  compact?: boolean;
  /**
   * `false`: the colour is one of `swatches`, such as the colour of a space: only the row of swatches, one Tab stop,
   * the arrows move and Enter or Space picks; no code and no picker of an own colour.
   */
  custom?: boolean;
  /**
   * `true`: "no colour" is a choice of its own, the first of the swatches (an empty swatch with a slash), named and
   * reached by the arrows as the others. While `value` is empty or left out it is the chosen one; picking it calls
   * `onChange("")` and `onCommit("")`, and a form gets "" for the colour; a form's reset brings back the colour the
   * picker began with, or none. Beside the picker of an own colour, the code is empty and the picker's swatch shows the
   * slash while there is no colour; a code typed in becomes the colour. With `swatches`.
   */
  none?: boolean;
  /**
   * What the colour marks, shown in the chosen colour before the swatches, such as the space's `Mark` with
   * `color={value}`: the caller tints it, so it follows each pick. With `custom={false}`.
   */
  preview?: JSX.Element;
  /** The name the colour is sent under in a form; the field's name by default. */
  name?: string;
  /** A name when the picker stands without a Field. */
  label?: string;
  /** The colour cannot be changed now: dimmed, the colour still shown. */
  disabled?: boolean;
};

/** The key of "no colour" among the swatches (`ColorInput` `none`); a swatch is a colour, so none is this word. */
const NO_COLOUR = "none";
/** The opaque colour core holds to edit from while a `ColorInput` with `none` has no colour. */
const BASE_COLOUR = "#000000";
/** A swatch of a `ColorInput`: its colour, its tone of the data palette, and its name, if it has one. */
type Swatch = { value: string; palette: DataColor | undefined; label: string | undefined };

/**
 * The swatches of a colour that may be none: "no colour" first, then the colours, one row with one Tab stop; the arrows
 * move, Enter, Space or a press picks (core's listbox). No colour is this picker's choice, never a colour.
 */
const SwatchChoice = (props: {
  swatches: readonly Swatch[];
  /** The colour now, "" for none. */
  chosen: string;
  onPick: (value: string) => void;
  /** Shows a named swatch's name as the picker's tip. */
  bindTip: (item: HTMLElement, swatch: Swatch) => void;
  disabled?: boolean;
  labelledby?: string;
  label?: string;
}) => {
  const t = useControlMessages();
  const selected = () =>
    props.chosen ? (props.swatches.find((swatch) => swatch.value.toLowerCase() === props.chosen.toLowerCase())?.value ?? null) : NO_COLOUR;
  // a disabled <fieldset> around the swatches disables them as it disables the form's inputs (its legend aside), also
  // when it is switched later: a listbox is no form control, so the browser does not do it for it
  let root: HTMLElement | undefined;
  const [inDisabledFieldset, setInDisabledFieldset] = createSignal(false);
  onMount(() => {
    const element = root;
    if (!element) return;
    const check = () => {
      let off = false;
      for (let node = element.parentElement; node; node = node.parentElement)
        if (node instanceof HTMLFieldSetElement && node.disabled && !node.querySelector(":scope > legend")?.contains(element)) off = true;
      setInDisabledFieldset(off);
    };
    const observer = new MutationObserver(check);
    for (let node = element.parentElement; node; node = node.parentElement) observer.observe(node, { attributeFilter: ["disabled"] });
    check();
    onCleanup(() => observer.disconnect());
  });
  const list = useListbox(() => ({
    value: selected(),
    onValueChange: (next) => {
      if (typeof next === "string") props.onPick(next === NO_COLOUR ? "" : next);
    },
    orientation: "horizontal",
    // moving does not pick: a pick may close the panel the swatches stand on
    activation: "manual",
    disabled: props.disabled || inDisabledFieldset(),
  }));
  return (
    <list.Root
      class="k2-color-swatches"
      ref={(element: HTMLElement) => {
        root = element;
      }}
      aria-labelledby={props.labelledby}
      aria-label={props.label}
    >
      <list.Item
        class="k2-color-preset"
        data-none=""
        value={NO_COLOUR}
        label={t().noColor}
        aria-label={t().noColor}
        data-k2-tip={tipText()}
      />
      <For each={props.swatches}>
        {(swatch) => (
          <list.Item
            class="k2-color-preset"
            value={swatch.value}
            label={swatch.label ?? swatch.value}
            data-k2-data={swatch.palette}
            aria-label={swatch.label ?? t().color({ value: swatch.value })}
            style={{ "--color-picker-color": swatch.value }}
            ref={(item: HTMLElement) => props.bindTip(item, swatch)}
          />
        )}
      </For>
    </list.Root>
  );
};

/**
 * A colour: its swatch and its code (any CSS colour typed in becomes `#rrggbb` on Enter), a surface of saturation and
 * brightness and a hue slider under it, and the given swatches; arrows move each thumb (the behaviour layer on the
 * ui-sdk core).
 */
export const ColorInput = (incoming: ColorInputProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  // made once and read from here: a `Show` that read the prop again would make it again, and a hydrating browser
  // would look for nodes the server never sent
  const preview = resolveChildren(() => props.preview);
  const field = useField();
  field?.group();
  const t = useControlMessages();
  const colorNames = useDataColorNames();
  const picker = usePopover(() => ({}));
  // the code beside the swatch describes it: the swatch is named for its deed and says which colour it holds
  const code = field?.control ?? createUniqueId();
  // the colour now: the caller's while it holds it, else the picker's own; with `none`, "" is no colour, a state of this
  // picker and never a colour of core's, so core always holds an opaque colour to edit from
  const initial = props.value ?? "";
  const [own, setOwn] = createSignal(initial);
  const chosen = () => (props.onChange ? (props.value ?? "") : own());
  const none = () => props.none === true && !chosen();
  const formName = () => props.name ?? field?.name;
  const color = useColor(() => ({
    ...(props.none
      ? { value: chosen() || BASE_COLOUR }
      : props.onChange
        ? { value: props.value ?? "#000000" }
        : { defaultValue: props.value ?? "#000000" }),
    onValueChange: (next: string) => {
      setOwn(next);
      props.onChange?.(next);
    },
    onValueCommit: (next: string) => props.onCommit?.(next),
    disabled: props.disabled,
    // without a colour the form gets "" from the input below, not the colour core holds to edit from
    name: none() ? undefined : formName(),
  }));
  const pick = (next: string) => {
    setOwn(next);
    props.onChange?.(next);
    props.onCommit?.(next);
  };
  // A code typed while there is no colour: any CSS colour becomes the colour (BASE_COLOUR too, which core already holds
  // and so would not take as a change); text that is no colour empties the field again. After Enter the focus stays in
  // the code field core shows from then on.
  // Each edit is taken once: a caller may keep none (it declines, or takes the colour later), and the field then stays
  // with its text, so leaving it after Enter must not send the same colour again. A new edit may.
  let taken: string | undefined;
  const takeCode = (input: HTMLInputElement, stay: boolean) => {
    // a disabled control (or one in a disabled fieldset) takes nothing, as core's own field; and once taken the field
    // leaves, which a browser may report as leaving it
    if (!none() || props.disabled || input.matches(":disabled")) return;
    const text = input.value.trim();
    if (!text || text === taken) return;
    const next = colorCode(text);
    if (!next) {
      input.value = "";
      return;
    }
    taken = text;
    const { selectionStart, selectionEnd, selectionDirection } = input;
    pick(next);
    // after Enter the focus, the caret and the selection go on in core's field, which shows the colour from now on
    if (stay)
      queueMicrotask(() => {
        const field = document.getElementById(code);
        if (!(field instanceof HTMLInputElement) || field === input) return;
        field.focus();
        // the same text keeps its caret and selection; a colour written another way ("red" → "#ff0000") puts the
        // caret at the end of the code
        if (field.value === input.value) field.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
        else field.setSelectionRange(field.value.length, field.value.length);
      });
  };
  let element: HTMLElement | undefined;
  // a form's reset brings back the colour the picker began with (or none); core holds a value it is given and keeps it,
  // so the picker's own state takes it back here
  onMount(() => {
    const onReset = (event: Event) => {
      if (
        (props.none || props.compact) &&
        !props.onChange &&
        event.target instanceof HTMLFormElement &&
        element &&
        event.target.contains(element)
      )
        setOwn(initial);
    };
    document.addEventListener("reset", onReset);
    onCleanup(() => document.removeEventListener("reset", onReset));
  });
  // the swatches alone are the control: the field's label names them (else the picker's own name)
  const named = () => (props.custom === false || props.compact) && field?.label && !props.label;
  // each swatch with its name: a palette tone by its colour, an own colour by the name it brings, else by its code
  const swatches = createMemo(() =>
    (props.swatches ?? []).map((swatch): Swatch => {
      const value = typeof swatch === "string" ? swatch : swatch.value;
      const palette = dataColorOf(value);
      return { value, palette, label: typeof swatch === "string" ? palette && colorNames(palette) : swatch.label };
    }),
  );
  // one tip for all swatches: each says its name in its own label, so the tip only shows it
  const [tipText, setTipText] = createSignal<string>();
  const tip = useTip(() => ({ onPayloadChange: (payload: unknown) => typeof payload === "string" && setTipText(payload) }), "visual");
  const bindTip = (item: HTMLElement, swatch: Swatch) => swatch.label && onCleanup(tip.bindTrigger(item, swatch.label));
  // Keep the same code field and keyboard behaviour in the row and on the compact picker's panel.
  const Code = () => (
    <span class="k2-input" data-disabled={props.disabled ? "" : undefined}>
      <Show when={none()} fallback={<color.Input id={code} aria-label={t().colorCode} aria-describedby={field?.described} />}>
        {/* without a colour the code is empty; a colour typed in becomes the colour on Enter or leaving, as in
                  core's code field, which takes over once there is a colour */}
        <input
          id={code}
          type="text"
          placeholder="#rrggbb"
          autocomplete="off"
          spellcheck={false}
          aria-label={t().colorCode}
          aria-describedby={field?.described}
          disabled={props.disabled}
          ref={() => {
            taken = undefined;
          }}
          onInput={() => {
            taken = undefined;
          }}
          // on the field itself, not delegated: an overlay hears Escape on its own element, before the document
          on:keydown={(event: KeyboardEvent) => {
            const input = event.currentTarget;
            if (!(input instanceof HTMLInputElement)) return;
            // the keys that end a composition (an IME's Enter) belong to the composition
            if (isComposingKey(event)) return;
            if (event.key === "Enter") takeCode(input, true);
            // Escape cancels an edit and goes no further (a dialog stays open); on an empty field it is the
            // overlay's, as in core's code field
            if (event.key === "Escape" && input.value) {
              event.preventDefault();
              event.stopPropagation();
              input.value = "";
            }
          }}
          onFocusOut={(event) => takeCode(event.currentTarget, false)}
        />
      </Show>
    </span>
  );
  return (
    <color.Root
      ref={(root: HTMLElement) => {
        element = root;
      }}
      class="k2-color"
      data-k2-part="ColorInput"
      data-compact={props.compact ? "" : undefined}
      data-disabled={props.disabled ? "" : undefined}
      data-swatches-only={props.custom === false ? "" : undefined}
      aria-label={field?.label ? undefined : props.label}
    >
      <Show when={props.custom !== false && !props.compact}>
        <span class="k2-color-head">
          {/* the colour as a swatch that opens the picker (area and hue) on a panel: a settings row stays one line */}
          <picker.Trigger class="k2-color-swatch" disabled={props.disabled} aria-label={t().pickColor} aria-describedby={code}>
            {/* without a colour the swatch shows the slash of "no colour", never the colour core edits from */}
            <color.Swatch class="k2-color-fill" data-none={none() ? "" : undefined} aria-hidden="true" />
          </picker.Trigger>
          <Code />
        </span>
      </Show>
      <Show when={preview()}>
        <span class="k2-color-preview">{preview()}</span>
      </Show>
      <Show when={swatches().length}>
        <Show
          when={props.none}
          fallback={
            <color.Swatches
              class="k2-color-swatches"
              aria-labelledby={named() ? field?.label : undefined}
              aria-label={named() ? undefined : (props.label ?? t().colorCode)}
            >
              <For each={swatches()}>
                {(swatch) => (
                  <color.SwatchItem
                    class="k2-color-preset"
                    value={swatch.value}
                    data-k2-data={swatch.palette}
                    aria-label={swatch.label ?? t().color({ value: swatch.value })}
                    ref={(item: HTMLElement) => bindTip(item, swatch)}
                  />
                )}
              </For>
            </color.Swatches>
          }
        >
          <SwatchChoice
            swatches={swatches()}
            chosen={chosen()}
            onPick={pick}
            bindTip={bindTip}
            disabled={props.disabled}
            labelledby={named() ? field?.label : undefined}
            label={named() ? undefined : (props.label ?? t().colorCode)}
          />
        </Show>
        <PageLayer from={() => element}>
          <tip.Popup class="k2-tip" data-k2-part="Popover" side="top" sideOffset={6} collisionPadding={8} aria-hidden="true">
            {tipText()}
          </tip.Popup>
        </PageLayer>
      </Show>
      <Show when={props.custom !== false}>
        <Show when={props.compact}>
          <picker.Trigger
            class="k2-color-swatch"
            disabled={props.disabled}
            aria-label={t().customColor}
            aria-description={none() ? t().noColor : t().color({ value: chosen() || BASE_COLOUR })}
            aria-describedby={field?.described}
          >
            <Show when={!none()}>
              <color.Swatch class="k2-color-fill" aria-hidden="true" />
            </Show>
            <Icon name="color-picker" />
          </picker.Trigger>
        </Show>
        <picker.Popup class="k2-pop k2-color-pop" data-k2-part="Popover" side="bottom" align="start" sideOffset={4} collisionPadding={8}>
          <color.Area class="k2-color-area">
            <color.AreaThumb class="k2-color-thumb" aria-label={t().colorArea} valueText={(attrs) => t().areaValue(areaPercents(attrs))} />
          </color.Area>
          <color.Slider class="k2-color-hue" channel="hue">
            <color.SliderThumb
              class="k2-color-thumb"
              channel="hue"
              aria-label={t().hue}
              valueText={(attrs) => t().hueValue({ degrees: Math.round(Number(attrs["aria-valuenow"] ?? 0)) })}
            />
          </color.Slider>
          <Show when={props.compact}>
            <Code />
          </Show>
        </picker.Popup>
      </Show>
      <color.HiddenInput />
      <Show when={none() && formName()}>{(name) => <input type="hidden" name={name()} value="" disabled={props.disabled} />}</Show>
    </color.Root>
  );
};

/**
 * Saturation and brightness in percent, read from where core puts the thumb of the colour surface (`--area-x` and
 * `--area-y`, fractions of the surface): the words follow the colour core holds, also on black or white.
 */
const areaPercents = (attrs: Record<string, unknown>) => {
  const style = typeof attrs.style === "string" ? attrs.style : "";
  // the whole value up to the next declaration, read as a number (core may write 1e-7)
  const fraction = (axis: "x" | "y") => {
    const value = Number(new RegExp(`--area-${axis}:([^;]+)`).exec(style)?.[1]?.trim());
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  };
  return { saturation: Math.round(fraction("x") * 100), brightness: Math.round(fraction("y") * 100) };
};

/** What a `ref` of a `DateInput`, `TimeInput` or `DateTimeInput` can do. */
export type TypedFieldHandle = {
  /**
   * Shows `value` again, in place of text the field did not take. Call it where a button of your own sets the value:
   * the field cannot see that the page set the one it already had. A button of `Presets` does this by itself.
   */
  reset: () => void;
};

type TypedFieldRef = TypedFieldHandle | ((handle: TypedFieldHandle) => void);

/** Counts the quick values pressed in the `Presets` around a control. */
const PickedContext = createContext<() => number>();

/**
 * What keeps a typed control from being saved, in `words`. Once the page asked, a control in a `Field` says it there;
 * without one, the browser says it at the focused control. Words that no longer apply leave and only hold their room,
 * and nothing is said again before the page asks again.
 */
const createRefusal = (field: FieldIds | undefined, words: () => string | undefined, input: () => HTMLInputElement | undefined) => {
  const [said, setSaid] = createSignal<Refusal>();
  field?.refusal?.(said);
  createRenderEffect(() => {
    const now = words();
    setSaid((last) => (last && last.words !== now ? { ...last, settled: true } : last));
  });
  return {
    /** The words stand at the field now, so the control is marked with them. */
    stands: () => said()?.settled === false,
    say: (refused: boolean) => {
      const now = refused ? words() : undefined;
      setSaid(now === undefined ? undefined : { words: now, settled: false });
      if (now && !field?.refusal && input() === document.activeElement) input()?.reportValidity();
    },
  };
};

/** The two ways a page says that its `value` counts although it is the one from before: a quick value, and the `ref`. */
const hearReset = (ref: TypedFieldRef | undefined, reset: () => void) => {
  if (typeof ref === "function") ref({ reset });
  const picked = useContext(PickedContext);
  if (picked) createEffect(on(picked, reset, { defer: true }));
};

export type DateInputProps = {
  /** The id of the visible text input, for links and validation targets. */
  id?: string;
  /** The date as a date key ("2026-12-15") or as the locale writes it ("15/12/2026" in en-GB); the field shows the second. */
  value?: string;
  /**
   * A picked or typed date as a date key ("2026-12-15"), or "" when the field was emptied. Typed text applies on Enter
   * or when the field is left; text that is no date marks the field and applies nothing.
   */
  onInput?: (value: string) => void;
  /**
   * `false` when typed text is no date and is therefore not applied, `true` once it is right again: a date was typed or
   * picked, the field was emptied, another `value` or `reset` of the `ref` replaced the text, or the field went away. It
   * comes with Enter or when the field is left, before the click on a button acts. An empty field is right, also a
   * required one.
   */
  onValidityChange?: (valid: boolean) => void;
  /** The field's `reset`, for a button that sets the value the field already has. */
  ref?: TypedFieldRef;
  /** Show the short weekday beside a valid date. Editing and form submission stay numeric. */
  weekday?: boolean;
  /** A quiet example date while the field is empty. */
  placeholder?: string;
  /** The name a form sends the date key under; the field's name by default. */
  name?: string;
  /** A name when the date stands without a Field. */
  label?: string;
  /**
   * The zone that says which day today is, for words such as "today" or "+3" and the calendar's today; "UTC" by
   * default. Give the person's zone, the same on the server and in the island, as for `FilterBar`.
   */
  timeZone?: string;
};

/**
 * A date field: the date typed in the order of the locale ("24/11/2026" in en-GB, also "today", "+3", "Wed"), and the calendar
 * symbol at its end opens `DatePicker` below it. Picking a day fills the field and gives the focus back to it.
 */
export const DateInput = (incoming: DateInputProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const field = useField();
  const locale = useLocale();
  const t = useDateMessages();
  // today in one zone on the server and in the browser, so "heute" names the same day on both sides
  const today = () => dateKey(new Date(), { timeZone: props.timeZone ?? "UTC" });
  /** A date key for a value, or `undefined` when it is no readable date (also a key of a day that does not exist). */
  const keyOf = (value: string | undefined): string | undefined => {
    if (!value) return undefined;
    if (isDateKey(value)) return isCalendarDay(value) ? value : undefined;
    const read = parseDateInput(value, { today: today(), locale: locale() });
    return read.kind === "date" ? read.date : undefined;
  };
  const shown = (value: string | undefined) => (value && isCalendarDay(value) ? formatDateInput(value, locale()) : (value ?? ""));
  // Without `onInput` the field keeps what was picked or typed itself, so it always shows the date it holds.
  const [own, setOwn] = createSignal(props.value);
  createRenderEffect(() => setOwn(props.value));
  const [text, setText] = createSignal(shown(props.value));
  const [unreadable, setUnreadable] = createSignal(false);
  /** Someone changed the text and has not left the field yet. */
  const [typing, setTyping] = createSignal(false);
  // Another date takes the place of the text, also of one that was no date.
  createRenderEffect(() => {
    setText(shown(own()));
    setUnreadable(false);
    setTyping(false);
  });
  hearReset(props.ref, () => {
    setOwn(props.value);
    setText(shown(props.value));
    setUnreadable(false);
    setTyping(false);
  });
  // Keep the weekday outside the editable value so focus and selection never rewrite the input.
  const weekdayId = createUniqueId();
  const weekday = createMemo(() => {
    if (!props.weekday || !text().trim() || text() !== shown(own())) return;
    const key = keyOf(own());
    return key ? dateInputWeekday(key, locale()) : undefined;
  });
  const [open, setOpen] = createSignal(false);
  let input: HTMLInputElement | undefined;
  // Keep native label activation for both authored and generated ids, even without browser code.
  field?.labelFor?.(() => props.id ?? field.control);
  const take = (key: string) =>
    handover.now(() => {
      setTyping(false);
      setUnreadable(false);
      setOwn(key);
      setText(shown(key));
      props.onInput?.(key);
    });
  const commit = (typed: string) => handover.now(() => read(typed));
  const read = (typed: string) => {
    setTyping(false);
    if (!typed.trim()) {
      // emptied, also from text that was no date
      if (own() || unreadable()) take("");
      return;
    }
    const key = keyOf(typed);
    if (key === undefined) {
      setUnreadable(true);
      return;
    }
    if (key !== keyOf(own())) take(key);
    else {
      setUnreadable(false);
      setText(shown(key));
    }
  };
  /** What keeps a save from taking the field; the example is a date as this field shows it. */
  const problem = () => (unreadable() ? t().unreadable({ example: formatDateInput("2026-11-24", locale()) }) : field?.missing?.());
  const handover = createHandover(() => typing() || problem() !== undefined);
  const refusal = createRefusal(field, problem, () => input);
  reportValidity(
    () => !unreadable(),
    () => props.onValidityChange,
    {
      input: () => input,
      settle: () => {
        // a refused text may since say again what the field holds
        if (unreadable() || text() !== shown(own())) commit(text());
      },
      accepts: () => !problem(),
      say: refusal.say,
      pending: handover.pending,
    },
  );
  const popover = usePopover(() => ({ open: open(), onOpenChange: setOpen }));
  const invalid = () => field?.invalid || unreadable() || refusal.stands();
  // it makes the form invalid too, so it never sends the date the field held before, or none for half a moment
  createEffect(() => input?.setCustomValidity(problem() ?? ""));
  return (
    <span class="k2-input" data-k2-part="DateInput" data-invalid={invalid() ? "" : undefined}>
      <Show when={weekday()}>{(day) => <span id={weekdayId}>{day()},</span>}</Show>
      <input
        ref={input}
        id={props.id ?? field?.control}
        type="text"
        inputmode="numeric"
        autocomplete="off"
        value={text()}
        placeholder={props.placeholder}
        aria-label={field?.label ? undefined : props.label}
        aria-labelledby={field?.label}
        aria-invalid={invalid() ? "true" : undefined}
        aria-describedby={weekday() ? [field?.described, weekdayId].filter(Boolean).join(" ") : field?.described}
        title={invalid() ? problem() : undefined}
        required={field?.required || undefined}
        onInput={(event) => {
          setText(event.currentTarget.value);
          setTyping(text() !== shown(own()));
        }}
        onChange={(event) => commit(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !isComposingKey(event)) commit(event.currentTarget.value);
          if (event.key === "ArrowDown" && event.altKey) {
            event.preventDefault();
            setOpen(true);
          }
        }}
      />
      <Show when={props.name ?? field?.name}>{(name) => <input type="hidden" name={name()} value={keyOf(own()) ?? own() ?? ""} />}</Show>
      <span class="k2-input-end">
        <popover.Trigger
          class="k2-btn"
          data-k2-part="Button"
          data-variant="ghost"
          data-icon-only=""
          aria-label={t().openCalendar}
          data-k2-tip={tipText()}
        >
          <Icon name="calendar" />
        </popover.Trigger>
      </span>
      <popover.Popup class="k2-pop k2-dpop" data-k2-part="Popover" side="bottom" align="end" sideOffset={4} collisionPadding={8}>
        <DatePicker
          value={keyOf(own())}
          timeZone={props.timeZone ?? "UTC"}
          label={props.label}
          autoFocus
          onPick={(key) => {
            take(key);
            setOpen(false);
            input?.focus({ preventScroll: true });
          }}
        />
      </popover.Popup>
    </span>
  );
};

export type TimeInputProps = {
  /** The time of day as "HH:MM" on the 24-hour clock ("09:30"); "" or left out while there is none. */
  value?: string;
  /**
   * A typed time as "HH:MM", or "" when the field was emptied. Typed text applies on Enter or when the field is left;
   * an arrow key applies at once. Text that is no time marks the field and applies nothing.
   */
  onInput?: (value: string) => void;
  /**
   * `false` when typed text is no time and is therefore not applied, `true` once it is right again, as in `DateInput`.
   * A disabled field is right.
   */
  onValidityChange?: (valid: boolean) => void;
  /** The field's `reset`, for a button that sets the value the field already has. */
  ref?: TypedFieldRef;
  /**
   * The end of a span of a day, such as opening hours until midnight: "24" or "24:00" is the midnight that ends the
   * day and applies as "24:00". Without it a time runs from 00:00 to 23:59.
   */
  dayEnd?: boolean;
  /** The minutes the Up and Down keys move the time, on a grid of them; 15 by default. */
  step?: number;
  /** A quiet example time while the field is empty, such as "09:00". */
  placeholder?: string;
  /** The name a form sends the "HH:MM" value under; the field's name by default. */
  name?: string;
  /** A name when the time stands without a Field. */
  label?: string;
  disabled?: boolean;
};

const DAY_MINUTES = 24 * 60;
const minutesOf = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
/** "24", "24:00", "2400": the midnight that ends a day. */
const dayEndText = /^24(?:\s*[:.h]?\s*0{1,2})?(?:\s*uhr)?$/i;

/**
 * A time of day: typed as people write it ("9", "930", "9:30", "2:30 pm"), shown as the locale writes it
 * ("09:30", "9:30 AM"), sent as "HH:MM". Up and Down move it by `step` minutes. It has the metrics of `Input`, and the
 * phone offers digits where the locale's clock needs none of its words.
 */
export const TimeInput = (incoming: TimeInputProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const field = useField();
  const locale = useLocale();
  const t = useDateMessages();
  /** The "HH:MM" a text means, or `undefined` when it is no time. */
  const keyOf = (text: string): string | undefined => {
    const typed = text.trim();
    if (!typed) return undefined;
    if (props.dayEnd && dayEndText.test(typed)) return "24:00";
    return readTime(typed, locale());
  };
  const shown = (value: string | undefined) => {
    if (!value || !/^\d{2}:\d{2}$/.test(value)) return value ?? "";
    if (value === "24:00") return value;
    const [hour = 0, minute = 0] = value.split(":").map(Number);
    return new Intl.DateTimeFormat(locale(), {
      hour: hourCycleOf(locale()) === 12 ? "numeric" : "2-digit",
      minute: "2-digit",
      hourCycle: hourCycleOf(locale()) === 12 ? "h12" : "h23",
      numberingSystem: "latn",
      timeZone: "UTC",
    }).format(Date.UTC(2000, 0, 1, hour, minute));
  };
  // Without `onInput` the field keeps what was typed itself, so it always shows the time it holds.
  const [own, setOwn] = createSignal(props.value ?? "");
  createRenderEffect(() => setOwn(props.value ?? ""));
  const [text, setText] = createSignal(shown(props.value));
  const [unreadable, setUnreadable] = createSignal(false);
  /** Someone changed the text and has not left the field yet. */
  const [typing, setTyping] = createSignal(false);
  // Another time takes the place of the text, also of one that was no time.
  createRenderEffect(() => {
    setText(shown(own()));
    setUnreadable(false);
    setTyping(false);
  });
  hearReset(props.ref, () => {
    setOwn(props.value ?? "");
    setText(shown(props.value));
    setUnreadable(false);
    setTyping(false);
  });
  let input: HTMLInputElement | undefined;
  const take = (value: string) =>
    handover.now(() => {
      setTyping(false);
      setUnreadable(false);
      setOwn(value);
      setText(shown(value));
      props.onInput?.(value);
    });
  const commit = (typed: string) => handover.now(() => read(typed));
  const read = (typed: string) => {
    setTyping(false);
    if (!typed.trim()) {
      if (own()) take("");
      setUnreadable(false);
      return;
    }
    const value = keyOf(typed);
    if (value === undefined) return setUnreadable(true);
    if (value !== own()) take(value);
    else {
      setUnreadable(false);
      setText(shown(value));
    }
  };
  /** Up and Down: the next line of the grid of `step` minutes, within the day; the end of the day only with `dayEnd`. */
  const move = (direction: 1 | -1) => {
    const from = keyOf(text()) ?? (own() || undefined);
    if (from === undefined) return;
    const step = Math.max(1, props.step ?? 15);
    const minutes = minutesOf(from);
    const next = direction > 0 ? Math.floor(minutes / step) * step + step : Math.ceil(minutes / step) * step - step;
    if (next < 0 || next > (props.dayEnd ? DAY_MINUTES : DAY_MINUTES - 1)) return;
    take(hhmm(next));
  };
  /** What keeps a save from taking the field. */
  const problem = () => (unreadable() ? t().timeUnreadable({ example: timeExample(locale()) }) : field?.missing?.());
  const handover = createHandover(() => !props.disabled && (typing() || problem() !== undefined));
  const refusal = createRefusal(field, problem, () => input);
  reportValidity(
    () => Boolean(props.disabled) || !unreadable(),
    () => props.onValidityChange,
    {
      input: () => input,
      settle: () => {
        // a refused text may since say again what the field holds
        if (unreadable() || text() !== shown(own())) commit(text());
      },
      accepts: () => Boolean(props.disabled) || !problem(),
      say: refusal.say,
      pending: handover.pending,
    },
  );
  const invalid = () => field?.invalid || unreadable() || refusal.stands();
  // it makes the form invalid too, so it never sends the time the field held before, or none for half a moment
  createEffect(() => input?.setCustomValidity(problem() ?? ""));
  return (
    <span
      class="k2-input"
      data-k2-part="TimeInput"
      data-invalid={invalid() ? "" : undefined}
      data-disabled={props.disabled ? "" : undefined}
    >
      <input
        ref={input}
        id={field?.control}
        type="text"
        // a 24-hour clock needs only digits; a 12-hour one also its "am" and "pm"
        inputmode={hourCycleOf(locale()) === 12 ? "text" : "numeric"}
        autocomplete="off"
        value={text()}
        placeholder={props.placeholder}
        disabled={props.disabled}
        aria-label={field?.label ? undefined : props.label}
        aria-invalid={invalid() ? "true" : undefined}
        aria-describedby={field?.described}
        title={invalid() ? problem() : undefined}
        required={field?.required || undefined}
        onInput={(event) => {
          setText(event.currentTarget.value);
          setTyping(text() !== shown(own()));
        }}
        onChange={(event) => commit(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (isComposingKey(event)) return;
          if (event.key === "Enter") commit(event.currentTarget.value);
          if ((event.key === "ArrowUp" || event.key === "ArrowDown") && !event.altKey && !props.disabled) {
            event.preventDefault();
            move(event.key === "ArrowUp" ? 1 : -1);
          }
        }}
      />
      <Show when={props.name ?? field?.name}>{(name) => <input type="hidden" name={name()} value={own()} />}</Show>
    </span>
  );
};

export type DateTimeInputProps = {
  /** The moment as a wall time "YYYY-MM-DDTHH:MM" ("2026-12-01T09:30"); "" or left out while there is none. */
  value?: string;
  /**
   * The day and the time as "YYYY-MM-DDTHH:MM" once both are there, "" while one of them is missing. With only one part
   * a `<form>` is not sent and `createTypedFields().check()` says `false`: the field asks for the other part. With both
   * parts empty "" means that there is no moment.
   */
  onInput?: (value: string) => void;
  /**
   * `false` while the day or the time holds typed text that is none and is therefore not applied, `true` once both are
   * right again, as in `DateInput`. A part that is missing is not wrong: `onInput` says "" for it.
   */
  onValidityChange?: (valid: boolean) => void;
  /** The field's `reset`, for a button that sets the value the field already has, also "" while a part is missing. */
  ref?: TypedFieldRef;
  /**
   * The time may stay open, as in a deadline: a day alone is a value too, "YYYY-MM-DD", and the empty time says "Time".
   * A time typed without a day takes today; without its day a time goes too.
   */
  timeOptional?: boolean;
  /** The zone that says which day "today" is in the day's field; "UTC" by default, as for `DateInput`. */
  timeZone?: string;
  /** The name a form sends the "YYYY-MM-DDTHH:MM" value under; the field's name by default. */
  name?: string;
  /** A name when it stands without a Field. */
  label?: string;
};

/**
 * A moment as a day and a time side by side under one label, such as "From" of a span: a `DateInput` and a `TimeInput`
 * that the field's label names as one group ("Date" and "Time" name each part), also side by side on the phone.
 */
export const DateTimeInput = (incoming: DateTimeInputProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const field = useField();
  field?.group();
  const t = useDateMessages();
  const split = (value: string | undefined) => {
    const [date = "", time = ""] = (value ?? "").split("T");
    return { date, time: time.slice(0, 5) };
  };
  const [parts, setParts] = createSignal(split(props.value));
  const joined = () => {
    const { date, time } = parts();
    if (date && time) return `${date}T${time}`;
    return props.timeOptional ? date : "";
  };
  // a value from outside replaces the parts, but not the "" that only says one part is still missing
  createRenderEffect(() => {
    const value = props.value ?? "";
    if (value !== untrack(joined)) setParts(split(value));
  });
  let dayField: TypedFieldHandle | undefined;
  let timeField: TypedFieldHandle | undefined;
  hearReset(props.ref, () => {
    setParts(split(props.value));
    dayField?.reset();
    timeField?.reset();
  });
  const [dayRight, setDayRight] = createSignal(true);
  const [timeRight, setTimeRight] = createSignal(true);
  const set = (next: { date?: string; time?: string }) => {
    const now = { ...parts(), ...next };
    // a day that is no date is not missing: today would take the place of what was typed
    if (props.timeOptional && !now.date && dayRight())
      setParts(next.time ? { date: dateKey(new Date(), { timeZone: props.timeZone ?? "UTC" }), time: next.time } : { date: "", time: "" });
    else setParts(now);
    props.onInput?.(joined());
  };
  reportValidity(
    () => dayRight() && timeRight(),
    () => props.onValidityChange,
  );
  /** The part that is empty beside a filled one. While a part holds text that is none, that text comes first. */
  const missing = () => {
    const { date, time } = parts();
    if (props.timeOptional || !dayRight() || !timeRight() || !date === !time) return undefined;
    return date ? "time" : "day";
  };
  // Each part is named by its own word, as the field's label names the pair: of the field it takes only the error.
  const part = (words: () => string | undefined): FieldIds => ({
    control: createUniqueId(),
    get invalid() {
      return field?.invalid ?? false;
    },
    required: false,
    group: () => {},
    named: () => {},
    refusal: field?.refusal,
    missing: words,
  });
  const day = part(() => (missing() === "day" ? t().dayMissing : undefined));
  const time = part(() => (missing() === "time" ? t().timeMissing : undefined));
  return (
    <span
      class="k2-dtinput"
      data-k2-part="DateTimeInput"
      role="group"
      aria-labelledby={field?.label}
      aria-label={field?.label ? undefined : props.label}
      aria-describedby={field?.described}
    >
      <FieldContext.Provider value={day}>
        <DateInput
          ref={dayField}
          value={parts().date}
          onInput={(date) => set({ date })}
          onValidityChange={setDayRight}
          timeZone={props.timeZone}
          label={t().day}
        />
      </FieldContext.Provider>
      <FieldContext.Provider value={time}>
        <TimeInput
          ref={timeField}
          value={parts().time}
          onInput={(time) => set({ time })}
          onValidityChange={setTimeRight}
          label={t().time}
          placeholder={props.timeOptional ? t().time : undefined}
        />
      </FieldContext.Provider>
      <Show when={props.name ?? field?.name}>{(name) => <input type="hidden" name={name()} value={joined()} />}</Show>
    </span>
  );
};

export type CheckProps = {
  /** The words beside the box; they say what is turned on. */
  label: JSX.Element;
  /** Keeps the label for assistive technology only; the control is as wide as its mark. */
  labelHidden?: boolean;
  /** The name the box is sent under in a form. */
  name?: string;
  /** Set, not set, or mixed (some of a group). */
  checked?: boolean | "mixed";
  /** A switch instead of a box: on and off take effect at once. */
  switch?: boolean;
  /** The box cannot be changed now: dimmed; its words say why. */
  disabled?: boolean;
  /**
   * Called with the new state when a person changes it. With it the caller holds the state: the box shows `checked`
   * until the caller changes it, so a caller that asks first or refuses keeps the box as it was.
   */
  onChange?: (checked: boolean) => void;
  /** A quiet line under the words, such as what turning it on does; assistive technology reads it with the box. */
  description?: string;
};

/**
 * A box, or a switch, with its label. The mark takes exactly one 20 px text line and never aligns by baseline, so it
 * sits on the same pixel empty, set and mixed (guard: mark-geometry).
 */
export const Check = (incoming: CheckProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const field = useField();
  field?.group();
  const [own, setOwn] = createSignal(props.checked);
  // With `onChange` the caller holds the state; without, the box keeps it, so the mark always shows what is set.
  const checked = () => (props.onChange ? props.checked : own());
  const set = () => checked() === true || checked() === "mixed";
  const id = createUniqueId();
  const described = `${id}-description`;
  const named = `${id}-label`;
  return (
    <label
      class="k2-choice"
      data-k2-part="Check"
      data-label-hidden={props.labelHidden ? "" : undefined}
      data-switch={props.switch ? "" : undefined}
      data-disabled={props.disabled ? "" : undefined}
    >
      <span class="k2-mark">
        <input
          class="k2-mark-input"
          type="checkbox"
          role={props.switch ? "switch" : undefined}
          name={props.name ?? field?.name}
          checked={checked() === true}
          ref={(input) => mixed(input, () => checked() === "mixed")}
          // with a description inside the label, the box takes its name from its words alone: the line describes it
          aria-labelledby={props.description ? named : undefined}
          aria-describedby={[field?.described, props.description ? described : undefined].filter(Boolean).join(" ") || undefined}
          aria-invalid={field?.invalid ? "true" : undefined}
          required={field?.required || undefined}
          disabled={props.disabled}
          onChange={(event) => {
            const input = event.currentTarget;
            setOwn(input.checked);
            props.onChange?.(input.checked);
            // a holder that keeps its state (it asks first, or refuses) keeps the box with it, so the box, its mark and
            // what assistive technology reads agree; the box follows when the holder's state changes
            if (props.onChange) {
              input.checked = checked() === true;
              input.indeterminate = checked() === "mixed";
            }
          }}
        />
        <Show
          when={props.switch}
          fallback={
            <span class="k2-check" data-checked={set() ? "" : undefined} data-k2-mark="">
              <Show when={set()}>
                <Icon name={checked() === "mixed" ? "minus" : "check"} />
              </Show>
            </span>
          }
        >
          <span class="k2-switch" data-checked={checked() === true ? "" : undefined} data-k2-mark="" />
        </Show>
      </span>
      <span class={props.labelHidden ? "k2-choice-text k2-hidden-text" : "k2-choice-text"}>
        <Show when={props.description} fallback={props.label}>
          {(text) => (
            <>
              <span id={named}>{props.label}</span>
              <span class="k2-choice-description" id={described}>
                {text()}
              </span>
            </>
          )}
        </Show>
      </span>
    </label>
  );
};

/**
 * A box that is set for some of a group shows it as the browser's own third state (`indeterminate`), which assistive
 * technology reads as "mixed"; it is a property of the box, not an attribute, so it follows in the browser.
 */
const mixed = (input: HTMLInputElement, when: () => boolean) => {
  createRenderEffect(() => {
    input.indeterminate = when();
  });
};

/** The tip with the reason of a box that cannot be chosen, loaded once by the first box that has one. */
let markReason: Promise<typeof import("./mark-reason")> | undefined;
const loadMarkReason = () =>
  (markReason ??= import("./mark-reason").catch((error: unknown) => {
    // the next focus or press asks again; until then the browser's own hint shows the reason to a pointer
    markReason = undefined;
    throw error;
  }));

/**
 * A box without visible words, named for assistive technology by a `label` or by the element `labelledBy` (internal:
 * "select all", "select this row", a row's box named by its title). With `unavailable` it cannot be chosen but still
 * takes the focus, so the keyboard, a touch and assistive technology reach the reason.
 */
export const MarkCheck = (
  props: ({ label: string; labelledBy?: undefined } | { label?: undefined; labelledBy: string }) & {
    checked?: boolean | "mixed";
    unavailable?: string;
    /** The id of the words of the reason, for a row that says it with its own focus. */
    reasonId?: string;
    disabled?: boolean;
    onChange?: (checked: boolean) => void;
    /** `false`: out of the tab order, where the thing around it takes the focus and Space (a tile of a grid). */
    focusable?: false;
  },
) => {
  const own = createUniqueId();
  const reason = () => props.reasonId ?? own;
  const [box, setBox] = createSignal<HTMLInputElement>();
  const [Reason, setReason] = createSignal<typeof import("./mark-reason").MarkReason>();
  // a press on the box before its tip is there; leaving it takes the question back
  let asked = false;
  createEffect(() => {
    const input = box();
    if (props.unavailable === undefined || Reason() || !input) return;
    let here = true;
    const load = () =>
      void loadMarkReason().then(
        ({ MarkReason }) => here && setReason(() => MarkReason),
        () => undefined,
      );
    load();
    // a load that failed is tried again by the next focus or press in the row
    const row = input.closest("tr, .k2-row") ?? input;
    row.addEventListener("focusin", load);
    row.addEventListener("pointerdown", load);
    onCleanup(() => {
      here = false;
      row.removeEventListener("focusin", load);
      row.removeEventListener("pointerdown", load);
    });
  });
  return (
    <span
      class="k2-mark"
      title={Reason() ? undefined : props.unavailable}
      data-disabled={props.disabled || props.unavailable !== undefined ? "" : undefined}
    >
      <input
        class="k2-mark-input"
        type="checkbox"
        disabled={props.disabled}
        // not `disabled`: the box keeps the focus, so its reason can be read
        aria-disabled={props.unavailable !== undefined ? "true" : undefined}
        aria-describedby={props.unavailable !== undefined ? reason() : undefined}
        aria-label={props.label}
        aria-labelledby={props.labelledBy}
        tabindex={props.focusable === false ? -1 : undefined}
        checked={props.checked === true}
        ref={(input) => {
          mixed(input, () => props.checked === "mixed");
          setBox(input);
        }}
        onClick={(event) => {
          if (event.currentTarget.getAttribute("aria-disabled") !== "true") return;
          event.preventDefault();
          asked = true;
        }}
        onBlur={() => {
          asked = false;
        }}
        onChange={(event) => props.onChange?.(event.currentTarget.checked)}
      />
      <span class="k2-check" data-checked={props.checked ? "" : undefined} data-k2-mark="">
        <Show when={props.checked}>
          <Icon name={props.checked === "mixed" ? "minus" : "check"} />
        </Show>
      </span>
      <Show when={props.unavailable !== undefined}>
        <span class="k2-hidden-text" id={reason()}>
          {props.unavailable}
        </span>
      </Show>
      <Show when={props.unavailable !== undefined && box() ? Reason() : undefined}>
        {(Reason) => <Dynamic component={Reason()} box={box()!} reason={props.unavailable ?? ""} asked={asked} />}
      </Show>
    </span>
  );
};

/** An option of a `Choice`: words, or a value with its words and, for a person, their face before the words. */
export type ChoiceOption =
  | string
  | {
      value: string;
      label: string;
      person?: Person;
      /** The short form an `inline` choice shows, such as "Mon"; `label` still names the option ("Monday"). */
      short?: string;
      /** The sign of the option in a `cards` choice, before its words, such as a template's symbol in its colour. */
      mark?: Pick<MarkProps, "icon" | "color">;
      /** One quiet line under the words, not in a row of chips: what the option holds, such as a template's tables. */
      meta?: string;
      /**
       * The other line `meta` can show, such as when an option below changes what the choice does: the option keeps the
       * height of the longer one, so nothing below it moves. Only the line shown is heard.
       */
      reserve?: string;
      /**
       * A picture above the words in a `cards` choice, drawn from `Picture`: for a difference that people have to
       * understand before they choose, such as who sees something. Screen readers do not hear it, so the words say the
       * same. Every option has one, or none has; it takes the place of `mark`.
       */
      picture?: JSX.Element;
      // an option that holds more is a ChoiceDetailedOption
      end?: never;
      unavailable?: never;
    };

export type ChoiceProps = {
  /** The id of the visible choice group; individual options keep their native radio or checkbox controls. */
  id?: string;
  /** The name the choice is sent under in a form. */
  name: string;
  /**
   * The few options, all visible: words, a value with its words (and a `person` whose face leads them), or, without
   * `inline`, a `ChoiceDetailedOption` with an amount, a reason or stronger words.
   */
  options: readonly ChoiceOption[];
  /**
   * The question of the choice when it stands without a Field: shown as the label line of a field of its own. In a
   * `Field` without a label it is only heard, such as in a dialog whose title already asks it.
   */
  label?: string;
  /** The choice cannot be changed now: every option dimmed, the chosen one still shown. */
  disabled?: boolean;
  /**
   * A few short options as one row of chips to press instead of a column of points or boxes, such as the days of a week:
   * 36 px high like a field, a chosen one in the accent (tint and edge). The row wraps on a narrow column. Give each
   * option its `short` form where its words are long. Not together with `cards`.
   */
  inline?: boolean;
  /**
   * The chips of an `inline` choice stand on one line that fills the width, each as wide as the others, such as the seven
   * days of a week. Only for few `short` words, which have to fit into their part on a phone.
   */
  wide?: boolean;
} & (
  | {
      multiple?: false;
      /**
       * Presents the options as radio tiles in a two-column group, three in one line where they have the room, one per
       * row on a phone. With a `picture` each, two
       * stand side by side, three and four as soon as their column has the room.
       * Use individual TileButtons for other arrangements.
       */
      cards?: boolean;
      /** The chosen value. */
      value?: string;
      /** Called with the value a person chose. */
      onChange?: (value: string) => void;
    }
  | {
      /** Several options may be chosen: boxes instead of points; the form sends one entry per chosen value. */
      multiple: true;
      /** The chosen values. */
      value?: readonly string[];
      /** Called with all chosen values after each change. */
      onChange?: (values: string[]) => void;
    }
);

/**
 * An option that shows more than its words and one quiet line: what people compare, what they should notice, or why they
 * cannot choose it. As points, as boxes and as `cards`; a row of `inline` chips has no room for it.
 */
export type ChoiceDetailedOption = {
  /** What the form sends and `onChange` gets. */
  value: string;
  /** The words of the option, which also name it. */
  label: string;
  /** A person whose face leads the words, not on `cards`. */
  person?: Person;
  /** The sign of the option in a `cards` choice, before its words. */
  mark?: Pick<MarkProps, "icon" | "color">;
  /**
   * One quiet line under the words. Where people should notice something in it, such as another address,
   * `{ icon, strong, text }` leads the line with stronger words that say what is different.
   */
  meta?: ChoiceLine;
  /** The other line `meta` can show: the option keeps the height of the longer one. Only the line shown is heard. */
  reserve?: ChoiceLine;
  /**
   * It cannot be chosen, and this says why, such as "Created outside this app": it stays in the list, dimmed, with the
   * reason under its words. No form sends it, also while it is the chosen one, which it stays until a person chooses
   * another one or the page changes `value`.
   */
  unavailable?: string;
} & (
  | {
      /**
       * What people compare before they choose, at the end of the option, such as an amount, with a quiet line below it.
       * Where one option has no room for it beside its words, it stands below them in every option.
       */
      end?: ChoiceEnd;
      picture?: never;
    }
  | {
      /** A picture above the words in a `cards` choice, as in a `ChoiceOption`; it takes the place of an `end`. */
      picture?: JSX.Element;
      end?: never;
    }
);

type WithDetails<Props> = Props extends unknown
  ? Omit<Props, "options" | "inline"> & { options: readonly (ChoiceOption | ChoiceDetailedOption)[]; inline?: false }
  : never;
/** The props of a `Choice` with a `ChoiceDetailedOption` among its options: those of every choice, but no `inline`. */
export type ChoiceDetailedProps = WithDetails<ChoiceProps>;

/**
 * A few visible options, one of which is chosen: round points, each on one 20 px text line; with `multiple` boxes,
 * several of which are chosen. An option for a person leads with their face (20 px), and is named by its words alone.
 * With a `label` and no Field around it, it stands in a field of its own, so its question is visible and names the
 * group.
 */
export const Choice: {
  // the last one is what a wrapper reads (`ComponentProps`) and what the documentation lists
  (props: ChoiceDetailedProps): JSX.Element;
  (props: ChoiceProps): JSX.Element;
} = (incoming: ChoiceProps | ChoiceDetailedProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  if (!useField() && props.label !== undefined)
    return (
      <Field label={props.label}>
        <ChoiceGroup {...props} />
      </Field>
    );
  return <ChoiceGroup {...props} />;
};

const ChoiceGroup = (props: ChoiceProps | ChoiceDetailedProps) => {
  const field = useField();
  field?.group();
  const t = useControlMessages();
  /** Cards with a mark and a quiet line; only for one to choose. */
  const cards = () => props.multiple !== true && props.cards === true;
  /** A row of chips instead of a column of points or boxes. */
  const inline = () => props.inline === true && !cards();
  let group: HTMLDivElement | undefined;
  const inputs = () => [...(group?.querySelectorAll<HTMLInputElement>("input.k2-mark-input") ?? [])];
  /** The option with the focus before the options change. */
  let held: { input: HTMLInputElement; at: number } | undefined;
  const hold = () => {
    const all = inputs();
    const at = all.findIndex((input) => input === document.activeElement);
    if (at >= 0) held = { input: all[at]!, at };
  };
  // read once: an option may bring JSX, its picture
  const options = createMemo(() =>
    props.options.map((option): ChoiceDetailedOption & { short?: string } =>
      typeof option === "string" ? { value: option, label: option } : option,
    ),
  );
  const pictures = () => cards() && options().some((option) => option.picture !== undefined);
  const ends = createMemo(() => {
    // the first end moves the rows as soon as this changes
    hold();
    return !inline() && options().some((option) => option.end !== undefined);
  });
  /** The options hold more than their words, so each needs its own room. */
  const lines = () => !inline() && options().some((option) => detailed(option) || (!cards() && !!option.meta));
  const locked = (option: { unavailable?: string }) => option.unavailable !== undefined;
  const given = (): readonly string[] => (props.multiple ? (props.value ?? []) : props.value === undefined ? [] : [props.value]);
  // the values the choice started with: a form's reset puts them back (the inputs' default, and what the choice holds)
  const initial = untrack(given);
  const [own, setOwn] = createSignal<readonly string[]>(initial);
  const chosen = () => (props.onChange ? given() : own());
  // The browser's own marks stay as the person left them until the value changes: a page may answer later, and until
  // then a press on the option that still shows as chosen has to reach it too.
  const choose = (value: string, on: boolean) => {
    if (props.multiple) {
      const next = on ? [...chosen().filter((each) => each !== value), value] : chosen().filter((each) => each !== value);
      const ordered = options()
        .map((option) => option.value)
        .filter((each) => next.includes(each));
      setOwn(ordered);
      props.onChange?.(ordered);
    } else {
      setOwn([value]);
      props.onChange?.(value);
    }
  };
  /**
   * The chosen option is locked. A browser lets the Tab key into a group of points only at the chosen one, and that one
   * takes no focus, so nobody would reach the others: a locked chosen point leaves the native group (it has no `name`,
   * which no form sends anyway). The group then has no chosen point, so it asks for none by itself.
   */
  const lockedChosen = createMemo(() => !props.multiple && options().some((option) => locked(option) && chosen().includes(option.value)));
  /** The box that says "choose at least one": the first one a person can choose, or none. */
  const asks = createMemo(() => options().find((option) => !locked(option))?.value);
  const onReset = (event: Event) => {
    if (!(event.target instanceof HTMLFormElement) || !group || !event.target.contains(group)) return;
    setOwn(initial);
    // A choice the page holds stays as the page holds it: the reset puts the inputs back to their defaults, so one
    // task later they show the page's choice again, and the form sends what the page holds.
    const inputs = group;
    if (props.onChange)
      setTimeout(() => {
        // a group that left before the task (a dialog that closes on reset) has no inputs to set any more
        if (!inputs.isConnected) return;
        for (const input of inputs.querySelectorAll<HTMLInputElement>("input.k2-mark-input"))
          input.checked = chosen().includes(input.value);
      });
  };
  onMount(() => {
    document.addEventListener("reset", onReset);
    onCleanup(() => document.removeEventListener("reset", onReset));
    // An option that is locked, moves or leaves while it has the focus would drop it to the page.
    const change = () => options().map((option) => [option.end, locked(option)]);
    // before the page changes: a computation runs ahead of every effect
    createComputed(() => {
      change();
      hold();
    });
    createEffect(() => {
      change();
      if (!held || !group) return;
      const { input, at } = held;
      held = undefined;
      const now = document.activeElement;
      if (now && now !== input && now !== document.body) return;
      const all = inputs();
      if (input.isConnected && !input.disabled) {
        if (now !== input) input.focus({ preventScroll: true });
        return;
      }
      const from = input.isConnected ? all.indexOf(input) : at;
      const next = all.slice(from).find((each) => !each.disabled) ?? all.slice(0, from).findLast((each) => !each.disabled);
      if (next) return next.focus({ preventScroll: true });
      // nothing left to choose: the group itself keeps the place, until the person moves on
      group.tabIndex = -1;
      group.addEventListener("blur", () => group?.removeAttribute("tabindex"), { once: true });
      group.focus({ preventScroll: true });
    });
  });
  // one set of rows for both places below, so an option that gets its `end` later keeps its input
  const rows = resolveChildren(() => (
    <KeyedFor each={options()} by={(option) => option.value}>
      {(row, index) => {
        // the same object is no change, also when another option comes, leaves or moves
        const option = createMemo(row);
        const on = () => chosen().includes(option().value);
        const off = () => props.disabled || locked(option());
        const name = () => (lockedChosen() && on() ? undefined : props.name);
        /** What the input starts with. From then on `ref` alone writes the two, together and in a certain order. */
        const first = untrack(() => ({ on: on(), name: name() }));
        const lineId = createUniqueId();
        /** Its name is its words alone: what stands with them describes it. */
        const described = () => cards() || detailed(option()) || (!inline() && !!option().meta);
        const box = (id: string) => (
          // biome-ignore lint/a11y/useAriaPropsSupportedByRole: the place and the number go to radio points only
          <input
            class="k2-mark-input"
            type={props.multiple ? "checkbox" : "radio"}
            value={option().value}
            checked={first.on}
            name={first.name}
            aria-invalid={field?.invalid ? "true" : undefined}
            aria-label={described() ? option().label : undefined}
            aria-describedby={[...(described() ? lineIds(option(), id) : []), field?.described].filter(Boolean).join(" ") || undefined}
            // the browser counts the points of a native group, and the locked chosen one stands outside it
            aria-posinset={lockedChosen() ? index() + 1 : undefined}
            aria-setsize={lockedChosen() ? options().length : undefined}
            // points: the group is required; boxes: while none is chosen the first one says "choose at least one",
            // so the form asks for one, and no box sounds mandatory on its own
            required={(field?.required && !props.multiple && !lockedChosen()) || undefined}
            ref={(input: HTMLInputElement) => {
              input.defaultChecked = initial.includes(untrack(option).value);
              const join = (group: string | undefined) => {
                if (group === undefined) input.removeAttribute("name");
                else if (input.name !== group) input.name = group;
              };
              // A checked point that joins a native group takes the mark from every other one. So one that is not chosen
              // lets go before it gets its name, and the chosen one takes the mark after it has its name.
              createRenderEffect(() => {
                const mark = on();
                if (!mark) input.checked = false;
                join(untrack(name));
                if (mark) input.checked = true;
              });
              // The lock alone changes no mark, because the page may still owe an answer to a press: a point that comes
              // back into the group leaves the mark with the one a person pressed since.
              createRenderEffect(() => {
                const group = name();
                const back = group !== undefined && !input.name && !props.multiple;
                if (back && (!untrack(on) || inputs().some((other) => other !== input && other.checked))) input.checked = false;
                join(group);
              });
              // the box that is first now: options that change their order hand the sentence on
              if (props.multiple)
                createRenderEffect(() =>
                  input.setCustomValidity(option().value === asks() && field?.required && chosen().length === 0 ? t().chooseOne : ""),
                );
            }}
            disabled={off()}
            onChange={(event) => choose(option().value, event.currentTarget.checked)}
          />
        );
        if (cards()) {
          // a card without a sign brings no empty place for one, so its words keep the distance to the edge
          const sign = createMemo(() => {
            const mark = option().picture === undefined ? option().mark : undefined;
            return mark && <Mark {...mark} />;
          });
          const content = {
            get picture() {
              return option().picture;
            },
            get visual() {
              return sign();
            },
            get label() {
              return option().label;
            },
            get description() {
              const meta = option().meta;
              return !detailed(option()) && typeof meta === "string" ? meta : undefined;
            },
            get reserve() {
              const reserve = option().reserve;
              return typeof reserve === "string" ? reserve : undefined;
            },
            get disabled() {
              return off();
            },
          };
          return (
            <TileOption
              checked={on()}
              content={content}
              unavailable={locked(option())}
              lines={(id) => (
                <Show when={detailed(option())}>
                  <ChoiceLines option={option()} id={id} />
                </Show>
              )}
              input={box}
            />
          );
        }
        return (
          <Show
            when={inline()}
            fallback={
              // biome-ignore lint/a11y/noLabelWithoutControl: box() renders the input inside the label
              <label class="k2-choice" data-disabled={off() ? "" : undefined} data-unavailable={locked(option()) ? "" : undefined}>
                <ChoiceMark checked={on()} checkbox={props.multiple}>
                  {box(lineId)}
                </ChoiceMark>
                <Show when={option().person}>{(person) => <Avatar {...person()} decorative />}</Show>
                <Show when={described()} fallback={<span class="k2-choice-text">{option().label}</span>}>
                  <span class="k2-choice-copy">
                    <span class="k2-choice-text">{option().label}</span>
                    <ChoiceLines option={option()} id={lineId} />
                  </span>
                </Show>
              </label>
            }
          >
            {/* a chip to press: the box lies over it unseen, so keys, the form and assistive technology keep the box */}
            {/* biome-ignore lint/a11y/noLabelWithoutControl: box() renders the input inside the label */}
            <label class="k2-choice-chip" data-disabled={off() ? "" : undefined}>
              {box(lineId)}
              <span class="k2-chip" data-kind="control" data-pressed={on() ? "" : undefined}>
                <Show when={option().short} fallback={option().label}>
                  {(short) => (
                    <>
                      <span aria-hidden="true">{short()}</span>
                      <span class="k2-hidden-text">{option().label}</span>
                    </>
                  )}
                </Show>
              </span>
            </label>
          </Show>
        );
      }}
    </KeyedFor>
  ));
  return (
    // biome-ignore lint/a11y/useAriaPropsSupportedByRole: the role is group or radiogroup, and both are named
    <div
      ref={group}
      id={props.id}
      class="k2-choices"
      data-k2-part="Choice"
      role={props.multiple ? "group" : "radiogroup"}
      aria-label={field?.label ? undefined : props.label}
      aria-labelledby={field?.label}
      aria-describedby={field?.described}
      aria-disabled={props.disabled ? "true" : undefined}
      data-inline={inline() ? "" : undefined}
      data-wide={inline() && props.wide ? "" : undefined}
      data-cards={cards() ? String(options().length) : undefined}
      data-pictures={pictures() ? String(options().length) : undefined}
      data-lines={lines() ? "" : undefined}
      data-ends={ends() ? (options().some((option) => (cards() ? option.mark : option.person)) ? "lead" : "") : undefined}
    >
      <Show when={ends()} fallback={rows()}>
        <ChoiceEnds options={options()} cards={cards()}>
          {rows()}
        </ChoiceEnds>
      </Show>
    </div>
  );
};

export type PresetsProps = {
  /** What the quick values are, such as "Duration"; it names their group for assistive technology. */
  label: string;
  /** Three to five quick values with their short words, the most usual first. */
  options: readonly { value: string; label: string }[];
  /** The quick value the field holds now; its button stays marked. Leave out, or pass anything else, for none. */
  value?: string;
  /** Called with the quick value a person pressed. Set the control's value with it. */
  onPick: (value: string) => void;
  /** The one control they fill, such as a `DateInput`. */
  children: JSX.Element;
};

/**
 * A control with its most usual values under it: one press fills the control, which stays the place where any other
 * value is typed. It stands inside a `Field`, whose hint or error comes after the quick values. The row wraps on a
 * narrow column, and a value that is chosen moves nothing.
 */
export const Presets = (props: PresetsProps) => {
  const [picked, setPicked] = createSignal(0);
  return (
    <div class="k2-presets" data-k2-part="Presets">
      <PickedContext.Provider value={picked}>{props.children}</PickedContext.Provider>
      <div class="k2-presets-row" role="group" aria-label={props.label}>
        <For each={props.options}>
          {(option) => (
            <button
              type="button"
              class="k2-preset"
              aria-pressed={props.value === option.value}
              onClick={() => {
                props.onPick(option.value);
                // a date field drops text it refused, also when the page held this value already
                setPicked((count) => count + 1);
              }}
            >
              {option.label}
            </button>
          )}
        </For>
      </div>
    </div>
  );
};

export type RatingProps =
  | {
      /** The chosen stars, 1 to 5; leave out while nobody has rated. */
      value?: number;
      /** Called with the stars a person chose. Without it the rating keeps the choice itself. */
      onChange?: (value: number) => void;
      /** The name the stars are sent under in a form; the field's name by default. */
      name?: string;
      /** The question of the rating when it stands without a Field: shown as the label line of a field of its own. */
      label?: string;
      /** The rating cannot be changed now: every star dimmed, the chosen ones still shown. */
      disabled?: boolean;
      readOnly?: false;
    }
  | {
      /**
       * Shows a given rating, such as the stars a person sent or an average of 4.2 (part of a star fills), as one
       * small picture with its words ("4.2 out of 5 stars"); it cannot be changed.
       */
      readOnly: true;
      /** The rating shown, 0 to 5. */
      value: number;
    };

const STARS = [1, 2, 3, 4, 5] as const;
/**
 * The star of Tabler's `star` icon (MIT), drawn by the rating itself: the icon font carries outline glyphs only, so a
 * filled star is this same path with a fill, never a font glyph that may be missing.
 */
const STAR_PATH = "M12 17.75l-6.172 3.245l1.179 -6.873l-5 -4.867l6.9 -1l3.086 -6.253l3.086 6.253l6.9 1l-5 4.867l1.179 6.873z";

/**
 * Stars from 1 to 5 to rate something, such as a visit: five large stars as one radio group (one Tab stop, the arrows
 * move and choose, Space and Enter choose), each 56 px high and at least 44 px wide, in one row on the phone too. Each
 * star is named by its value ("3 out of 5 stars"); a Field gives the question, `required`, the hint and the error. With
 * `readOnly` it shows a given rating as small stars in a line, part of a star filled for an average.
 */
export const Rating = (incoming: RatingProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  if (!props.readOnly && !useField() && props.label !== undefined)
    return (
      <Field label={props.label}>
        <RatingStars {...props} />
      </Field>
    );
  return <RatingStars {...props} />;
};

const RatingStars = (props: RatingProps) => {
  const field = props.readOnly ? undefined : useField();
  field?.group();
  const t = useControlMessages();
  const locale = useLocale();
  const words = (value: number) =>
    t().stars({ value: new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 }).format(value), max: 5 });
  const editable = () => (props.readOnly ? undefined : props);
  // a given rating stays on the scale: never more than 5 stars, never less than none
  const given = () => (props.readOnly ? (Number.isFinite(props.value) ? Math.max(0, Math.min(5, props.value)) : 0) : props.value);
  const rating = useRating(() => {
    const own = editable();
    return {
      ...(props.readOnly || own?.onChange ? { value: given() ?? null } : { defaultValue: given() ?? null }),
      onValueChange: (next: number | null) => {
        if (next !== null) own?.onChange?.(next);
      },
      readOnly: props.readOnly,
      disabled: own?.disabled,
      required: field?.required,
      name: own?.name ?? field?.name,
      getValueLabel: words,
    };
  });
  return (
    <rating.Root
      class="k2-rating"
      data-k2-part="Rating"
      aria-labelledby={field?.label}
      aria-describedby={field?.described}
      aria-invalid={field?.invalid ? "true" : undefined}
      data-preview={rating.preview() === null ? undefined : ""}
    >
      <For each={STARS}>
        {(index) => (
          // the stars up to the choice, whatever a pointer previews (core's own fill follows the preview)
          <rating.Item class="k2-star" index={index} data-chosen={index <= (rating.chosen() ?? 0) ? "" : undefined}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d={STAR_PATH} />
            </svg>
            <svg class="k2-star-fill" viewBox="0 0 24 24" aria-hidden="true">
              <path d={STAR_PATH} />
            </svg>
            <Show when={!props.readOnly}>
              <rating.Radio class="k2-star-hit" value={String(index)} />
              <rating.Input value={String(index)} />
            </Show>
          </rating.Item>
        )}
      </For>
    </rating.Root>
  );
};
