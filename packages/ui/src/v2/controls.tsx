import { isComposingKey } from "@k2b/stdlib/browser";
import {
  batch,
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
import { noteTouch } from "../internal/last-touch";
import { useLocale } from "../intl/locale";
import { useUiMessages } from "../intl/messages";
import { addressKey, scanAddresses } from "./addresses";
import { useCode } from "./behavior/code";
import { useRating } from "./behavior/controls";
import { useFilePick } from "./behavior/files";
import { useListbox } from "./behavior/lists";
import { colorCode, opaque, useColor, useRange } from "./behavior/pickers";
import { isModifier } from "./behavior/presses";
import { type ChoiceItem, useCombobox } from "./behavior/select";
import { ActionButton, Button } from "./button";

export type { ChoiceEnd, ChoiceLine } from "./choice-lines";

import { type ChoiceEnd, ChoiceEnds, type ChoiceLine, ChoiceLines, detailed, lineIds } from "./choice-lines";
import { type ColorFill, type ColorGradient, createColorEdit, differing, type FillParts, sameFill } from "./color-edit";
import { ColorField } from "./color-field";
import type { ColorMemory } from "./color-panel";
import { signStyle } from "./colors";
import { useControlMessages } from "./control-messages";
import { Ends } from "./ends";
import type { LookupFace, LookupItem } from "./list-query";
import type { LookupLoad, LookupResolve } from "./lookup-search";
import { Avatar, custom, Icon, Mark, type MarkProps } from "./marks";
import { type DataColor, dataColorOf } from "./palette";
import { useDataColorNames } from "./palette-names";
import { labelWords, usePickerPanel } from "./picker-panel";
import { useRevealMessages } from "./reveal-messages";
import { safeProps } from "./safe-props";
import { SelectSearch } from "./select-search";
import { ChosenFace, formInputStyle, SelectEntries, selectedWords, selectValues, whenIdle } from "./select-values";
import { SettingFold } from "./setting-fold";
import { useSettingMessages } from "./setting-messages";
import { fitRoom } from "./setting-room";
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
  /**
   * Inside a `Setting`, asked by its `Input`: gives a number's unit the id under which it is read with the name, and
   * keeps the values of a password out of the row.
   */
  setting?: (type: string | undefined, end: () => unknown) => () => string | undefined;
  /** What an empty part of a `DateTimeInput` says while the other part is filled in: no save may take it for "no moment". */
  missing?: () => string | undefined;
};
/**
 * Why a field refused its text. Once the text is corrected the words are `settled`: they leave but keep their room, or
 * the button would move away from under the pointer that is about to press it.
 */
export type Refusal = { words: string; settled: boolean };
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
   * The value before an unsaved change, such as "12 hours": the setting then says "changed · was 12 hours", so a page
   * that saves as a whole shows what will change. On a narrow column it takes the place of the hint. Of a password it
   * says only "changed".
   */
  was?: string;
  /** The value the setting has when nobody sets it, such as "8 hours": it stands quietly where `was` does, until there is a change. */
  default?: string;
  /** Keep a short control right-aligned in the space it needs. */
  compact?: boolean;
  /**
   * One quiet deed for this setting, such as "Reset to default" while the value differs from its default. Its place
   * stays, so the deed coming or going moves nothing: pass the prop always and `undefined` while there is no deed.
   */
  action?: Action;
};

/**
 * One setting of a settings page, in three fixed places: its name and a quiet hint, the previous or default value, and
 * the control in a column of 300 px, so the values stand in one line down the page. By the width of its column the
 * previous value takes the hint's place, and below 600 px the control goes under the name. An error comes before both.
 * None of them moves another row; a text longer than its place is cut and opens on focus. The control is the same as in
 * a `Field`: `Input`, `Select`, `DateInput`, `TimeInput`, `Check` or `Choice`. Pass `error` always, also while it is
 * `undefined`: the row keeps the room for it from the start.
 */
export const Setting = (props: SettingProps) => {
  const t = useSettingMessages();
  const fold = useContext(SettingFold);
  const [secret, setSecret] = createSignal(false);
  const beside = createUniqueId();
  let row: HTMLElement | undefined;
  const words = () => {
    if (props.was) return secret() ? t().changed : t().changedFrom({ value: props.was });
    return props.default && !secret() ? t().defaultIs({ value: props.default }) : undefined;
  };
  onMount(() => {
    if (!row) return;
    const fit = () => row && fitRoom(row);
    const width = new ResizeObserver(fit);
    width.observe(row);
    // a text that was open for reading is cut again
    row.addEventListener("focusout", fit);
    onCleanup(() => width.disconnect());
  });
  // a changed setting says what it was (inside the content, so the control keeps its place); made here, so a page with
  // plain fields loads neither these words nor their catalog
  return (
    <FieldFrame
      field={props}
      setting={{
        ref: (element) => {
          row = element;
        },
        input: (type, end) => {
          if (type === "password") setSecret(true);
          const unit = type === "number" ? createUniqueId() : undefined;
          return () => (typeof end() === "string" ? unit : undefined);
        },
        beside: () => (words() ? beside : undefined),
        // the places that a value of this row can take, whether it shows now or not
        place: (typed) =>
          [
            props.hint && "hint",
            (typed || "error" in props) && "error",
            "was" in props && "was",
            "default" in props && !secret() && "default",
            "action" in props && "action",
          ]
            .filter(Boolean)
            .join(" "),
        settled: (error) => {
          fold?.({ failed: () => !!error(), changed: () => !!props.was });
          createEffect(on([error, words, () => props.hint], () => row && fitRoom(row), { defer: true }));
        },
      }}
      was={
        <Show when={words()}>
          {(text) => (
            <span class="k2-field-was" id={beside} data-default={props.was ? undefined : ""}>
              <span>{text()}</span>
            </span>
          )}
        </Show>
      }
    />
  );
};

/** What makes a field a row of settings: `Setting` hands it in, so a plain `Field` carries none of it. */
type SettingRow = {
  ref: (element: HTMLElement) => void;
  /** Handed to the row's control as `FieldIds.setting`. */
  input: NonNullable<FieldIds["setting"]>;
  /** The id of the previous or default value, while one shows. */
  beside: () => string | undefined;
  /** The places the row keeps, by whether its control can refuse a text itself. */
  place: (typed: boolean) => string;
  /** Called once the control is made, with the row's error. */
  settled: (error: () => string | undefined) => void;
};

const FieldFrame = (frame: {
  field: FieldProps & { compact?: boolean; was?: string; action?: Action };
  setting?: SettingRow;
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
  /** The words of a corrected text, which only hold their room (a row of settings keeps that room itself). */
  const held = () => (error() || frame.setting ? undefined : refusal(true));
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
          return [error() || props.hint ? message : undefined, frame.setting?.beside()].filter(Boolean).join(" ") || undefined;
        },
        setting: frame.setting?.input,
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
  frame.setting?.settled(error);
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
  const place = () => frame.setting?.place(refusals().length > 0);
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
      ref={(element) => frame.setting?.ref(element)}
      data-setting={setting}
      data-place={place()}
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
      ref={(element) => frame.setting?.ref(element)}
      data-setting={setting}
      data-place={place()}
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

/** Sends a form as its submit button does. Safari has `requestSubmit` since 16; before, a button nobody sees is pressed. */
const submitForm = (form: HTMLFormElement) => {
  if (typeof form.requestSubmit === "function") return form.requestSubmit();
  const button = document.createElement("button");
  button.hidden = true;
  form.append(button);
  button.click();
  button.remove();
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
  // the unit of a setting's number ("Stay signed in h") is read with its name
  const unit = field?.setting?.(props.type, end);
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
    "aria-labelledby": unit?.() ? `${field?.label} ${unit()}` : undefined,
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
                if (input.form) submitForm(input.form);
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
        <span
          class="k2-input-end"
          id={unit?.()}
          // heard once, with the name
          aria-hidden={unit?.() ? "true" : undefined}
          data-unit={props.variant === "subtle" && typeof end() === "string" ? "" : undefined}
        >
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

/**
 * An opening that waits for its code goes with Escape anywhere, a press elsewhere or the focus moving elsewhere, also when
 * the trigger never had the focus (a mouse press does not focus a button in WebKit).
 */
const whileWaiting = (pending: () => boolean, letGo: () => void, trigger: () => HTMLElement | undefined) => {
  const elsewhere = (event: Event) => {
    if (!(event.target instanceof Node && trigger()?.contains(event.target))) letGo();
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key === "Escape") letGo();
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
};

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
  whileWaiting(
    pending,
    () => setPending(false),
    () => trigger,
  );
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
  // A suggestion taken from the open list keeps its row, with a tick, so the rows below it stay where they are and a
  // person can press the next one at once. It goes with the next key: the arrows start at the first one not taken.
  const [text, setText] = createSignal("");
  const [open, setOpen] = createSignal(false);
  const [keys, setKeys] = createSignal(0);
  const outside = createMemo(on([text, open, keys], () => untrack(selected)));
  const items = createMemo((): ChoiceItem[] =>
    [...new Set(props.suggestions)].filter((value) => !outside().has(matchKey(value))).map((value) => ({ value, label: value })),
  );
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
    onOpenChange: setOpen,
    ...(email() || props.onDone
      ? {
          query: query(),
          // Core skips onValueChange for an exact repeat, so let it clear that query itself.
          keepQuery: email() ? !values().includes(query().trim()) : !selected().has(matchKey(query())),
          onQueryChange: (next: string, { reason }: { reason: string }) => {
            setText(next);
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
      : { onQueryChange: setText }),
    onValueChange: (next: string[], details?: { reason: string }) => {
      // nothing stays marked after a choice: a second Enter changes nothing
      if (details?.reason === "item-press") combo.highlight(null);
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
            if (!isModifier(event)) setKeys((count) => count + 1);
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
              <span class="k2-mi-label">{item.label}</span>
              <span class="k2-mi-tick" aria-hidden="true">
                <Show when={selected().has(matchKey(item.value))}>
                  <Icon name="check" />
                </Show>
              </span>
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
  /**
   * The colour as `#rrggbb`. With `onChange` the caller holds it; without, the picker keeps it. Pass what `onChange` gives
   * back in the same step, or soon: the picker shows the colour somebody chose for a second, and then `value` again.
   */
  value?: string;
  /** Called on every change, with `#rrggbb`: each step of a drag on the wheel shows at once. */
  onChange?: (value: string) => void;
  /** Called once a drag, a key, a typed colour or a press on a swatch ends: for saving, and one step to undo. */
  onCommit?: (value: string) => void;
  /**
   * Colours to pick at a press, such as the colours of the app's areas. A tone of the data palette (`dataColorTones`)
   * is named by its colour ("Emerald") and drawn in its light step on a dark page; an own colour may bring its name as
   * `{ value, label }`. A named swatch shows its name as a tip. The palette button at the end of the row opens the picker
   * of an own colour, and shows that colour while it is none of the swatches.
   */
  swatches?: readonly (string | { value: string; label: string })[];
  /** Smaller swatches, so a few of them and the palette button share one line of a narrow inspector. */
  compact?: boolean;
  /**
   * The colour may let through what lies behind it: the picker sets its opacity too, and the value is `#rrggbbaa` below
   * 100 %, `#rrggbb` otherwise. A swatch keeps the opacity. With `custom={false}` there is no control for it.
   */
  opacity?: boolean;
  /**
   * The second colour and the direction, while the colour is a gradient; `value` stays the first colour. With
   * `onGradientChange`, whose caller holds it.
   */
  gradient?: ColorGradient;
  /**
   * With this the colour may also be a gradient: the picker switches between one colour and two, and sets the second one
   * and the direction. Called on every change as `onChange` is, with nothing once there is one colour again, as after a
   * press on a swatch of the row. What changes both colours at once, such as swapping them, calls both. `onCommit` follows
   * once, with the first colour, whatever changed. A form sends the first colour only. With `custom={false}` both colours
   * are `swatches`, and only the picker of a round `button` switches to two.
   */
  onGradientChange?: (gradient: ColorGradient | undefined) => void;
  /**
   * Only the colour, as one round button, such as in a toolbar or a table cell: a full `"dot"`, or a `"ring"` for the
   * colour of a line beside that of a fill. The swatches stand in the picker it opens. Name it with `label`.
   */
  button?: "dot" | "ring";
  /** A word beside the round `button`, such as "Line"; the `label` says it too. Without it the `label` is the button's tip. */
  children?: string;
  /**
   * `false`: the colour is one of `swatches`, such as the colour of a space: only the row of swatches, one Tab stop,
   * the arrows move and Enter or Space picks; no code and no picker of an own colour.
   */
  custom?: boolean;
  /**
   * `true`: "no colour" is a choice of its own, the first of the swatches (an empty swatch with a line through it), named
   * and reached by the arrows as the others. While `value` is empty or left out it is the chosen one; picking it calls
   * `onChange("")` and `onCommit("")`, and a form gets "" for the colour; a form's reset brings back the colour the
   * picker began with, or none. In the picker the fields are empty while there is no colour, and the wheel starts at blue.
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
/** The colour the wheel starts from while a `ColorInput` with `none` has no colour: every way on it changes something. */
const BASE_COLOUR = "#2563eb";
/** The colour of a `ColorInput` that was given none and offers none. */
const BLACK_CODE = "#000000";
/** How long the colour somebody chose shows before the value of a caller that did not pass it back does again. */
const CHOSEN_MS = 1000;
/** A swatch of a `ColorInput`: its colour, its tone of the data palette, and its name, if it has one. */
type Swatch = { value: string; palette: DataColor | undefined; label: string | undefined };
/** A named swatch shows its name in the page's one tip, which never keeps an Escape from the panel around it. */
const swatchTip = (swatch: Swatch) => (swatch.label ? tipText() : undefined);

/**
 * Whether a disabled <fieldset> around the element disables it as it disables the form's inputs (its legend aside), also
 * when it is switched later: a listbox or a picker is no form control, so the browser does not do it for it.
 */
const useDisabledFieldset = (of: () => HTMLElement | undefined) => {
  const [disabled, setDisabled] = createSignal(false);
  onMount(() => {
    const element = of();
    if (!element) return;
    const check = () => {
      let off = false;
      for (let node = element.parentElement; node; node = node.parentElement)
        if (node instanceof HTMLFieldSetElement && node.disabled && !node.querySelector(":scope > legend")?.contains(element)) off = true;
      setDisabled(off);
    };
    const observer = new MutationObserver(check);
    for (let node = element.parentElement; node; node = node.parentElement) observer.observe(node, { attributeFilter: ["disabled"] });
    check();
    onCleanup(() => observer.disconnect());
  });
  return disabled;
};

/**
 * The swatches of a colour that may be none, or more than `#rrggbb`: "no colour" first where it is offered, then the
 * colours, one row with one Tab stop; the arrows move, Enter, Space or a press picks (core's listbox). No colour is this
 * picker's choice, never a colour.
 */
const SwatchChoice = (props: {
  swatches: readonly Swatch[];
  /** Offers "no colour". */
  none?: boolean;
  /** The colour now as `#rrggbb`, "" for none; nothing while it cannot be one of the swatches, such as a gradient. */
  chosen: string | undefined;
  onPick: (value: string) => void;
  disabled?: boolean;
  labelledby?: string;
  label?: string;
}) => {
  const t = useControlMessages();
  const selected = () => {
    if (props.chosen === "") return props.none ? NO_COLOUR : null;
    return props.swatches.find((swatch) => colorCode(swatch.value) === props.chosen)?.value ?? null;
  };
  let root: HTMLElement | undefined;
  const inDisabledFieldset = useDisabledFieldset(() => root);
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
      <Show when={props.none}>
        <list.Item
          class="k2-color-preset"
          data-none=""
          value={NO_COLOUR}
          label={t().noColor}
          aria-label={t().noColor}
          data-k2-tip={tipText()}
        />
      </Show>
      <For each={props.swatches}>
        {(swatch) => (
          <list.Item
            class="k2-color-preset"
            value={swatch.value}
            label={swatch.label ?? swatch.value}
            data-k2-data={swatch.palette}
            aria-label={swatch.label ?? t().color({ value: swatch.value })}
            style={{ "--color-picker-color": swatch.value }}
            data-k2-tip={swatchTip(swatch)}
          />
        )}
      </For>
    </list.Root>
  );
};

/** The picker of every ColorInput, loaded once: when the page is idle, or when someone opens one first. */
let colorPanel: typeof import("./color-panel") | undefined;
let loadingColorPanel: Promise<void> | undefined;
const loadColorPanel = () =>
  (loadingColorPanel ??= import("./color-panel").then(
    (module) => {
      colorPanel = module;
    },
    (error: unknown) => {
      // the next press asks again
      loadingColorPanel = undefined;
      throw error;
    },
  ));

/**
 * A colour, in one of three forms: a swatch and its code, a row of `swatches` with a palette button at its end, or one
 * round `button`. All open the same picker (`color-panel.tsx`): a wheel, and fields for the code (any CSS colour), RGB or
 * HSL. Every step shows at once, and a whole drag is one `onCommit`. Text that is no colour stays with its reason. In a panel
 * the picker takes the place of the content, on the phone it is a sheet.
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
  // the code beside the swatch describes it: the swatch is named for its deed and says which colour it holds
  const code = field?.control ?? createUniqueId();
  // The value: the caller's while it holds it, else the picker's own. With `none`, "" is no colour, a state of this picker
  // and never a colour of core's, so core always holds a colour.
  const [own, setOwn] = createSignal(props.value);
  const held = () => (props.onChange ? props.value : own());
  const base = () => (props.none ? BASE_COLOUR : BLACK_CODE);
  const fill = createMemo(
    (): ColorFill => {
      if (props.none && !held()) return { color: "" };
      const color = colorCode(held() ?? "", props.opacity) ?? base();
      const second = props.onGradientChange && props.gradient;
      if (!second) return { color };
      const angle = Math.round(second.angle) % 360 || 0;
      return { color, gradient: { to: colorCode(second.to, props.opacity) ?? base(), angle: angle < 0 ? angle + 360 : angle } };
    },
    undefined,
    { equals: sameFill },
  );
  // The one current colour: everything here shows it and starts from it (color-edit.ts).
  const [chosen, setChosen] = createSignal<ColorFill>();
  const current = createMemo(() => chosen() ?? fill(), undefined, { equals: sameFill });
  const none = () => !current().color;
  /** The colour itself as a whole code; while there is none, the one the wheel starts from. */
  const first = () => current().color || base();
  const gradient = () => current().gradient;
  /** The colour as the caller writes it. */
  const written = () => (current().color === fill().color ? (held() ?? BLACK_CODE) : current().color);

  let element: HTMLElement | undefined;
  let sent: HTMLElement | undefined;
  const locked = useDisabledFieldset(() => element);
  /** A change on the wheel reaches the form as one of core's own does, with an event of the input it sends. */
  const tell = (type: "input" | "change") =>
    queueMicrotask(() => sent?.isConnected && sent.dispatchEvent(new Event(type, { bubbles: true, composed: type === "input" })));
  const changeColor = (next: string) => {
    setOwn(next);
    props.onChange?.(next);
  };
  const change = (next: ColorFill, parts: FillParts) => {
    const run = () => {
      if (parts.color) changeColor(next.color);
      if (parts.gradient) props.onGradientChange?.(next.gradient);
    };
    // both at once, so nobody sees one without the other
    if (parts.color && parts.gradient) batch(run);
    else run();
  };
  let waiting: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(waiting));
  const edit = createColorEdit({
    value: fill,
    own: chosen,
    setOwn: setChosen,
    change: (next, parts) => {
      change(next, parts);
      if (parts.color) tell("input");
    },
    save: ({ color }) => {
      props.onCommit?.(color);
      tell("change");
    },
    wait: (over) => {
      waiting = setTimeout(over, CHOSEN_MS);
      return () => clearTimeout(waiting);
    },
  });
  createComputed(on(fill, edit.arrived, { defer: true }));
  // a control that is locked in the middle of a drag keeps what the person had chosen; a field in it may not lose the focus
  createEffect(
    on(
      () => props.disabled || locked(),
      (is) => is && edit.finish(),
    ),
  );
  /** The code of a colour the caller is about to hear. */
  const codeOf = (next: string) => next && (colorCode(next, props.opacity) ?? next);
  /** A press on a swatch of the row, "" for no colour: one colour, also where there was a gradient. */
  const pick = (next: string) => {
    const before = current();
    const picked = { color: next && props.opacity ? opaque(colorCode(next) ?? next) + before.color.slice(7) : next };
    if (sameFill(before, picked)) return;
    edit.took({ color: codeOf(picked.color) });
    change(picked, differing(picked, before));
    props.onCommit?.(picked.color);
  };
  /** A code typed beside the swatch or in the picker; says why it takes none. */
  const take = (text: string): string | undefined => {
    const typed = colorCode(text, props.opacity);
    if (!typed) return t().notAColor;
    // core holds a colour also where there is none, and would not take that one as a change
    if (none()) pick(typed);
    else color.choose(colorCode(text, true) ?? typed);
  };
  const formName = () => props.name ?? field?.name;
  const color = useColor(() => ({
    value: none() ? BASE_COLOUR : written(),
    opacity: props.opacity,
    onValueChange: (next) => {
      edit.took({ color: codeOf(next), gradient: gradient() });
      changeColor(next);
    },
    onValueCommit: (next) => props.onCommit?.(next),
    disabled: props.disabled,
    // without a colour the form gets "" from the input below, not the colour core holds
    name: none() ? undefined : formName(),
  }));
  /** The colour it began with, as core writes it. Without `opacity` a start that has one loses it on the way back from another. */
  const began = () => {
    const start = props.none ? undefined : colorCode(props.value ?? "", true);
    if (!start) return props.value;
    return props.opacity || colorCode(own() ?? "", true) === start ? start : opaque(start);
  };
  // a form's reset brings back the colour the picker began with (or none); core holds a value it is given and keeps it,
  // so the picker's own state takes it back here
  onMount(() => {
    const onReset = (event: Event) => {
      if (
        !props.onChange &&
        !event.defaultPrevented &&
        event.target instanceof HTMLFormElement &&
        element &&
        event.target.contains(element)
      ) {
        // a field somebody types in no longer holds the colour back
        edit.shut();
        setOwn(began());
      }
    };
    document.addEventListener("reset", onReset);
    onCleanup(() => document.removeEventListener("reset", onReset));
  });

  // each swatch with its name: a palette tone by its colour, an own colour by the name it brings, else by its code
  const swatches = createMemo(() =>
    (props.swatches ?? []).map((swatch): Swatch => {
      const value = typeof swatch === "string" ? swatch : swatch.value;
      const palette = dataColorOf(value);
      return { value, palette, label: typeof swatch === "string" ? palette && colorNames(palette) : swatch.label };
    }),
  );
  const swatchOf = (value: string) => swatches().find((swatch) => colorCode(swatch.value) === value);
  /** The colour a swatch may have, "" for none; nothing for a gradient, which none of them is. */
  const plain = () => (gradient() ? undefined : opaque(current().color));
  const words = () => {
    const now = gradient();
    if (now) return t().gradientValue({ from: first(), to: now.to });
    return none() ? t().noColor : t().color({ value: first() });
  };
  /** What a button of the picker is filled with: the colour, or the gradient. */
  const ground = () => {
    const now = gradient();
    return {
      "--k2-color-ground": now ? `linear-gradient(${now.angle}deg, ${first()}, ${now.to})` : `linear-gradient(${first()}, ${first()})`,
    };
  };

  const head = () => props.custom !== false && !props.button && !swatches().length && !props.none && !props.compact;
  const row = () => props.custom !== false && !props.button && !head();
  // without a code beside them the swatches are the control: the field's label names them (else the picker's own name)
  const named = () => !head() && field?.label && !props.label;
  const Choices = (choices: { chosen: string | undefined; onPick: (value: string) => void; none?: boolean }) => (
    <SwatchChoice
      {...choices}
      swatches={swatches()}
      disabled={props.disabled}
      labelledby={named() ? field?.label : undefined}
      label={named() ? undefined : (props.label ?? t().colorCode)}
    />
  );

  const [pending, setPending] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  let trigger: HTMLElement | undefined;
  whileWaiting(
    pending,
    () => setPending(false),
    () => trigger,
  );
  const opens = () => props.custom !== false || !!props.button;
  onMount(() => opens() && whenIdle(() => void loadColorPanel().catch(() => undefined)));
  const memory: ColorMemory = { held: {}, space: "rgb" };
  const picker = usePickerPanel({
    name: () => labelWords(field?.label) || props.label || props.children || t().customColor,
    sheet: true,
    class: "k2-color-pop",
    ready: () => {
      if (colorPanel) return;
      setFailed(false);
      setPending(true);
      const loaded = (is: boolean) => {
        const waited = pending();
        setPending(false);
        setFailed(waited && !is);
        return waited && is;
      };
      return loadColorPanel().then(
        () => loaded(true),
        () => loaded(false),
      );
    },
    content: () => (
      <Show when={colorPanel}>
        {(panel) => (
          <Dynamic
            component={panel().ColorPanel}
            fill={current()}
            edit={edit}
            base={base()}
            opacity={props.opacity}
            gradient={!!props.onGradientChange}
            custom={props.custom !== false}
            onCode={props.opacity || props.onGradientChange || props.button ? undefined : take}
            colors={swatches().flatMap(({ value }) => colorCode(value) ?? [])}
            disabled={props.disabled || locked()}
            memory={memory}
            presets={(presets: { chosen: string; onPick: (value: string) => void; second: boolean }) => (
              <Show when={(swatches().length || props.none) && (props.button || gradient())}>
                <Choices
                  none={props.none && !gradient()}
                  chosen={presets.chosen}
                  onPick={(value) => presets.onPick(value && (colorCode(value) ?? ""))}
                />
              </Show>
            )}
          />
        )}
      </Show>
    ),
  });
  const Trigger = (button: { class: string; children: JSX.Element } & Record<string, unknown>) => (
    <picker.Trigger
      {...button}
      ref={(made: HTMLElement) => {
        trigger = made;
      }}
      disabled={props.disabled}
      aria-busy={pending() ? "true" : undefined}
    />
  );
  // why the code beside the swatch refuses its text: the field around it says it, as for a typed date, else the browser
  const [said, setSaid] = createSignal<Refusal>();
  if (head()) field?.refusal?.(said);
  return (
    <color.Root
      ref={(root: HTMLElement) => {
        element = root;
      }}
      class="k2-color"
      data-k2-part="ColorInput"
      data-compact={props.compact && !props.button ? "" : undefined}
      data-row={row() ? "" : undefined}
      data-button={props.button}
      data-none={none() ? "" : undefined}
      data-disabled={props.disabled ? "" : undefined}
      data-swatches-only={props.custom === false && !props.button ? "" : undefined}
      aria-label={field?.label ? undefined : props.label}
    >
      <Show when={head()}>
        <span class="k2-color-head">
          {/* the colour as a swatch that opens the picker on a panel: a settings row stays one line */}
          <Trigger class="k2-color-swatch" aria-label={t().pickColor} aria-describedby={code}>
            <span class="k2-color-fill" style={ground()} aria-hidden="true" />
          </Trigger>
          <ColorField
            id={code}
            edit={edit}
            value={written()}
            label={t().colorCode}
            described={field?.described}
            native={!field?.refusal}
            disabled={props.disabled}
            take={take}
            onRefused={(reason) => setSaid((last) => (reason ? { words: reason, settled: false } : last && { ...last, settled: true }))}
          />
        </span>
      </Show>
      <Show when={preview()}>
        <span class="k2-color-preview">{preview()}</span>
      </Show>
      <Show when={!props.button && (swatches().length || props.none)}>
        <Show
          when={props.none || props.opacity || props.onGradientChange}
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
                    data-k2-tip={swatchTip(swatch)}
                  />
                )}
              </For>
            </color.Swatches>
          }
        >
          <Choices none={props.none} chosen={plain()} onPick={pick} />
        </Show>
      </Show>
      <Show when={row()}>
        {/* neutral while a swatch is the colour; an own colour fills the button and carries the ring of the chosen one */}
        <Trigger
          class="k2-color-swatch"
          data-own={!none() && (gradient() || !swatchOf(opaque(first()))) ? "" : undefined}
          style={{ ...ground(), ...signStyle(first(), gradient()?.to) }}
          aria-label={t().customColor}
          aria-description={words()}
          aria-describedby={field?.described}
          data-k2-tip={tipText()}
        >
          <Icon name="palette" />
        </Trigger>
      </Show>
      <Show when={props.button}>
        <Trigger
          class="k2-btn"
          data-k2-part="Button"
          data-variant="ghost"
          data-icon-only={props.children ? undefined : ""}
          aria-labelledby={props.label ? undefined : field?.label}
          aria-label={props.label ?? (field?.label ? undefined : (props.children ?? t().pickColor))}
          aria-description={words()}
          aria-describedby={field?.described}
          data-k2-tip={props.children ? undefined : tipText()}
        >
          <span
            class="k2-color-dot"
            data-ring={props.button === "ring" ? "" : undefined}
            data-none={none() ? "" : undefined}
            style={ground()}
            aria-hidden="true"
          />
          <Show when={props.children}>
            <span class="k2-btn-label">{props.children}</span>
          </Show>
        </Trigger>
      </Show>
      <Show when={opens()}>
        <picker.Panel />
      </Show>
      <Show when={failed()}>
        <span class="k2-field-message" data-error="" role="alert">
          <Icon name="alert-circle" />
          <span>{t().colorPickerFailed}</span>
        </span>
      </Show>
      <color.HiddenInput
        ref={(input: HTMLElement) => {
          sent = input;
        }}
      />
      <Show when={none() && formName()}>{(name) => <input type="hidden" name={name()} value="" disabled={props.disabled} />}</Show>
    </color.Root>
  );
};

/** Counts the quick values pressed in the `Presets` around a control. */
export const PickedContext = createContext<() => number>();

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
  // read once: an option may bring JSX, its picture
  const options = createMemo(() =>
    props.options.map((option): ChoiceDetailedOption & { short?: string } =>
      typeof option === "string" ? { value: option, label: option } : option,
    ),
  );
  const pictures = () => cards() && options().some((option) => option.picture !== undefined);
  const ends = createMemo(() => !inline() && options().some((option) => option.end !== undefined));
  /** The options hold more than their words, so each needs its own room. */
  const lines = () => !inline() && options().some((option) => detailed(option) || (!cards() && !!option.meta));
  const locked = (option: ChoiceDetailedOption) => option.unavailable !== undefined;
  const given = (): readonly string[] => (props.multiple ? (props.value ?? []) : props.value === undefined ? [] : [props.value]);
  // the values the choice started with: a form's reset puts them back (the inputs' default, and what the choice holds)
  const initial = untrack(given);
  const [own, setOwn] = createSignal<readonly string[]>(initial);
  const chosen = () => (props.onChange ? given() : own());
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
  let group: HTMLDivElement | undefined;
  // A browser keeps one mark among points of one name. When the list and the value change at once, the new point can
  // come in with its mark, then the old one is moved, takes the mark and gives it up. With the rows in place, the
  // chosen point gets it back. A mark that is there stays: a person may have pressed that point.
  createEffect(
    on(
      chosen,
      ([value]) => {
        if (props.multiple || !group || group.querySelector("input.k2-mark-input:checked")) return;
        for (const input of group.querySelectorAll<HTMLInputElement>("input.k2-mark-input"))
          if (input.value === value) input.checked = true;
      },
      { defer: true },
    ),
  );
  /** The chosen option is locked. It answers a required choice, as a chosen point that is disabled does in a browser. */
  const answered = () => options().some((option) => locked(option) && chosen().includes(option.value));
  /** The box that says "choose at least one": the first one a person can choose. */
  const asks = () => options().findIndex((option) => !locked(option));
  /** Each point says its place among all options, because the browser counts only the points of its group. */
  const counted = () => !props.multiple && options().some(locked);
  /**
   * Runs when a point comes in locked. It is no part of the browser's group, which therefore does not follow its mark:
   * if it is the chosen one, no other point keeps a mark, and if it was the one just pressed, the chosen one gets the
   * mark back. Otherwise the marks stay: a person may have pressed one, and the page has not answered yet.
   */
  const settleMarks = () => {
    const open = [...(group?.querySelectorAll<HTMLInputElement>("input.k2-mark-input[name]") ?? [])];
    if (answered() || !open.some((input) => input.checked)) for (const input of open) input.checked = chosen().includes(input.value);
  };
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
  });
  // new rows for each of the two places below: a browser takes the mark off a point that moves while another one has it
  const rows = () => (
    <For each={options()}>
      {(option, index) => {
        const on = () => chosen().includes(option.value);
        const lineId = createUniqueId();
        /** Its name is its words alone: what stands with them describes it. */
        const described = () => cards() || detailed(option) || (!inline() && !!option.meta);
        // A locked option has no `name`, which decides once, when its input is drawn, that it stands outside the browser's
        // group of points: the Tab key enters a group only at its chosen point, and a locked one takes no focus.
        const box = (id: string, shut = false) => (
          // biome-ignore lint/a11y/useAriaPropsSupportedByRole: the place and the number go to radio points only
          <input
            class="k2-mark-input"
            type={props.multiple ? "checkbox" : "radio"}
            name={shut ? undefined : props.name}
            value={option.value}
            checked={on()}
            aria-invalid={field?.invalid ? "true" : undefined}
            aria-label={described() ? option.label : undefined}
            aria-describedby={[...(described() ? lineIds(option, id) : []), field?.described].filter(Boolean).join(" ") || undefined}
            // points: the group is required; boxes: while none is chosen the first one says "choose at least one",
            // so the form asks for one, and no box sounds mandatory on its own
            required={(field?.required && !props.multiple && !answered()) || undefined}
            aria-posinset={counted() ? index() + 1 : undefined}
            aria-setsize={counted() ? options().length : undefined}
            ref={(input: HTMLInputElement) => {
              input.defaultChecked = initial.includes(option.value);
              if (shut && !props.multiple) onMount(settleMarks);
              // the box that is first now: options that change their order hand the sentence on
              if (props.multiple)
                createRenderEffect(() =>
                  input.setCustomValidity(index() === asks() && field?.required && chosen().length === 0 ? t().chooseOne : ""),
                );
            }}
            disabled={shut || props.disabled}
            onChange={(event) => choose(option.value, event.currentTarget.checked)}
          />
        );
        /** A new input when the lock changes, as a new option object brings one: it starts as the page holds it. */
        const input = (id: string) => (
          <Show when={locked(option)} fallback={box(id)}>
            {box(id, true)}
          </Show>
        );
        if (cards()) {
          const { mark, picture } = option;
          const content = {
            // a card without a sign brings no empty place for one, so its words keep the distance to the edge
            ...(picture !== undefined ? { picture } : mark ? { visual: <Mark {...mark} /> } : {}),
            label: option.label,
            get description() {
              return !detailed(option) && typeof option.meta === "string" ? option.meta : undefined;
            },
            reserve: typeof option.reserve === "string" ? option.reserve : undefined,
            get disabled() {
              return locked(option) || props.disabled;
            },
          };
          return (
            <TileOption
              checked={on()}
              content={content}
              unavailable={locked(option)}
              lines={(id) => (
                <Show when={detailed(option)}>
                  <ChoiceLines option={option} id={id} />
                </Show>
              )}
              input={input}
            />
          );
        }
        return (
          <Show
            when={inline()}
            fallback={
              // biome-ignore lint/a11y/noLabelWithoutControl: box() renders the input inside the label
              <label
                class="k2-choice"
                data-disabled={locked(option) || props.disabled ? "" : undefined}
                data-unavailable={locked(option) ? "" : undefined}
              >
                <ChoiceMark checked={on()} checkbox={props.multiple}>
                  {input(lineId)}
                </ChoiceMark>
                <Show when={option.person}>{(person) => <Avatar {...person()} decorative />}</Show>
                <Show when={described()} fallback={<span class="k2-choice-text">{option.label}</span>}>
                  <span class="k2-choice-copy">
                    <span class="k2-choice-text">{option.label}</span>
                    <ChoiceLines option={option} id={lineId} />
                  </span>
                </Show>
              </label>
            }
          >
            {/* a chip to press: the box lies over it unseen, so keys, the form and assistive technology keep the box */}
            {/* biome-ignore lint/a11y/noLabelWithoutControl: box() renders the input inside the label */}
            <label class="k2-choice-chip" data-disabled={props.disabled ? "" : undefined}>
              {box(lineId)}
              <span class="k2-chip" data-kind="control" data-pressed={on() ? "" : undefined}>
                <Show when={option.short} fallback={option.label}>
                  {(short) => (
                    <>
                      <span aria-hidden="true">{short()}</span>
                      <span class="k2-hidden-text">{option.label}</span>
                    </>
                  )}
                </Show>
              </span>
            </label>
          </Show>
        );
      }}
    </For>
  );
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
