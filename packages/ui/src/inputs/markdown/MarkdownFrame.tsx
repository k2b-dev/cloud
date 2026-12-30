import { createEffect, createMemo, createSignal, type JSX, untrack } from "solid-js";
import { isServer } from "solid-js/web";
import { createFieldMeta, Field, type FieldMeta, fieldControlAria } from "../../internal/field";
import type { Completion } from "../completion";
import type { ValueFieldProps } from "../field-contract";
import { resolveMaybeAccessor } from "../field-contract";

export type MarkdownEditorProps = ValueFieldProps<string> & {
  onSubmit?: () => void;
  placeholder?: string;
  lines?: number;
  noToolbar?: boolean;
  spellcheck?: boolean;
  name?: string;
  maxLength?: number;
  textareaRef?: (element: HTMLTextAreaElement) => void;
  abbreviations?: Record<string, string>;
  completions?: readonly Completion[];
  showStats?: boolean;
  /**
   * Subtle shows formatted text until focus and writes in the type it reads in. Its parent can limit the height with
   * --k2b-markdown-height.
   */
  variant?: "default" | "paper" | "embedded" | "subtle";
  /**
   * The font of the text, its highlighting, and the placeholder together: `mono` (default) for Markdown source,
   * `sans` for a message composer whose text later shows in the interface font. A subtle editor ignores it.
   */
  font?: "mono" | "sans";
  fill?: boolean;
  /** Groups save and close at the end of the toolbar. The caller owns navigation and unsaved-change confirmation. */
  onClose?: () => void;
  onSave?: () => void;
  saveDisabled?: boolean;
  saving?: boolean;
  /** Shows a successful-save check. The caller clears it after a brief delay or the next edit. */
  saved?: boolean;
  toolbarTrailing?: JSX.Element;
};

/** What the frame holds for the editing: it stays when the editing starts later than the field. */
export type MarkdownFrameState = {
  meta: FieldMeta;
  /** The text as the person sees it. */
  value: () => string;
  setValue: (value: string) => void;
  /** There once the field stands. */
  root?: HTMLDivElement;
  textarea?: HTMLTextAreaElement;
};

/** What works in the frame: the whole editor, or the plain field while the editor still loads. */
export type MarkdownEditing = {
  /** Attributes and handlers of the frame. */
  root: JSX.HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string | undefined>;
  /** Attributes and handlers of the textarea. */
  control: JSX.TextareaHTMLAttributes<HTMLTextAreaElement>;
  toolbar: () => JSX.Element;
  /** What lies under the text: the placeholder, the highlighting, or the formatted text. */
  layers?: () => JSX.Element;
  /** What follows the text: the counts and the suggestions. */
  after: () => JSX.Element;
};

export type StartMarkdownEditing = (props: MarkdownEditorProps, frame: MarkdownFrameState) => MarkdownEditing;

/**
 * The field of the Markdown editor with its one textarea. When `start` changes, the new editing joins the same
 * textarea, so the text, the caret, the focus, the undo history and a word that is still being composed stay.
 */
export function MarkdownFrame(props: MarkdownEditorProps & { start: StartMarkdownEditing }): JSX.Element {
  const meta = createFieldMeta(props.id);
  const [composing, setComposing] = createSignal(false);
  const [value, setValue] = createSignal(resolveMaybeAccessor(props.value) ?? "");
  const state: MarkdownFrameState = { meta, value, setValue };
  const editing = createMemo(() => {
    const start = props.start;
    return untrack(() => start(props, state));
  });

  createEffect(() => {
    const incoming = resolveMaybeAccessor(props.value);
    if (incoming !== undefined && incoming !== null && incoming !== untrack(value)) {
      setValue(incoming);
    }
  });

  createEffect(() => {
    const target = value();
    const textarea = state.textarea;
    if (!composing() && textarea && textarea.value !== target) {
      textarea.value = target;
    }
  });

  const look = () => ({
    "data-disabled": props.disabled ? "true" : undefined,
    "data-variant": props.variant === "default" ? undefined : props.variant,
    "data-font": props.font === "sans" ? "sans" : undefined,
    "data-fill": props.fill ? "true" : undefined,
    style: { "--k2b-editor-lines": String(props.lines ?? 6) },
  });

  return (
    <Field
      class={props.class}
      label={props.label}
      description={props.description}
      error={props.error}
      fill={props.fill}
      meta={meta}
      required={props.required}
      disabled={props.disabled}
    >
      <div
        ref={(element) => {
          state.root = element;
        }}
        class="k2b-markdown-editor"
        role="group"
        aria-labelledby={props.label ? meta.labelId : undefined}
        aria-label={!props.label ? props["aria-label"] : undefined}
        data-invalid={resolveMaybeAccessor(props.error) ? "true" : undefined}
        {...look()}
        {...editing().root}
      >
        {editing().toolbar()}
        <div class="k2b-markdown-editor__surface">
          {editing().layers?.()}
          {/* HTML drops one newline at the start of a textarea's text, so the server sends one before the value. */}
          <textarea
            ref={(element) => {
              state.textarea = element;
              props.textareaRef?.(element);
            }}
            id={meta.controlId}
            name={props.name}
            class="k2b-markdown-editor__input"
            onChange={(event) => props.onValueCommit?.(event.currentTarget.value)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            disabled={props.disabled}
            required={props.required}
            spellcheck={props.spellcheck ?? true}
            maxLength={props.maxLength}
            {...fieldControlAria(meta, props)}
            aria-haspopup="listbox"
            aria-autocomplete="list"
            {...editing().control}
          >
            {isServer ? `\n${untrack(value)}` : undefined}
          </textarea>
        </div>
        {editing().after()}
      </div>
    </Field>
  );
}
