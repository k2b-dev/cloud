import { isComposingKey } from "@k2b/stdlib/browser";
import { createEffect, createMemo, createSignal, type JSX, onMount, Show, sharedConfig, untrack } from "solid-js";
import { isServer } from "solid-js/web";
import { createFieldMeta, Field, type FieldMeta, fieldControlAria } from "../../internal/field";
import type { Completion } from "../completion";
import type { ValueFieldProps } from "../field-contract";
import { resolveMaybeAccessor } from "../field-contract";
import { editorShortcut } from "./shortcut-keys";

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
  /** Set when the editing starts in a field that already stands; a new field hands them over through the refs. */
  root?: HTMLDivElement;
  textarea?: HTMLTextAreaElement;
};

type TextareaEvent<Kind extends Event> = Kind & { currentTarget: HTMLTextAreaElement };

/** Everything the editor adds to the plain field: its toolbar, highlighting, suggestions, counts and keys. */
export type MarkdownEditing = {
  rootRef: (element: HTMLDivElement) => void;
  textareaRef: (element: HTMLTextAreaElement) => void;
  /** A subtle editor shows its formatted text. */
  reading: () => boolean;
  toolbar: () => JSX.Element;
  /** What lies under the text: the placeholder, the highlighting, or the formatted text. */
  layers: () => JSX.Element;
  /** What follows the text: the counts and the suggestions. */
  after: () => JSX.Element;
  listboxId: () => string | undefined;
  optionId: () => string | undefined;
  onRootFocusIn: () => void;
  onRootKeyDown: (event: KeyboardEvent) => void;
  onInput: (event: TextareaEvent<InputEvent>) => void;
  onKeyDown: (event: KeyboardEvent) => void;
  onPaste: (event: ClipboardEvent) => void;
  onScroll: (event: TextareaEvent<Event>) => void;
  onBlur: (event: FocusEvent) => void;
};

export type StartMarkdownEditing = (props: MarkdownEditorProps, frame: MarkdownFrameState) => MarkdownEditing;

/**
 * The field of the Markdown editor with its one textarea. Without `start` it is a plain field that already works, with
 * empty room for the toolbar and the counts. Once `start` comes, the editing joins the same textarea, so the text, the
 * caret, the focus, the undo history and a word that is still being composed stay as they are and nothing moves.
 */
export function MarkdownFrame(props: MarkdownEditorProps & { start: StartMarkdownEditing | undefined }): JSX.Element {
  const meta = createFieldMeta(props.id);
  const [composing, setComposing] = createSignal(false);
  const [value, setValue] = createSignal(resolveMaybeAccessor(props.value) ?? "");
  const state: MarkdownFrameState = { meta, value, setValue };
  const error = () => resolveMaybeAccessor(props.error);

  createEffect(() => {
    const incoming = resolveMaybeAccessor(props.value);
    if (incoming !== undefined && incoming !== null && incoming !== untrack(value)) {
      setValue(incoming);
    }
  });

  // A plain field from the server takes text before the page's script comes. What a person typed there is part of the text.
  if (!props.start && sharedConfig.context && !isServer)
    onMount(() => {
      const textarea = state.textarea;
      if (!textarea || textarea.value === textarea.defaultValue) return;
      setValue(textarea.value);
      props.onValueChange?.(textarea.value);
    });

  createEffect(() => {
    const target = value();
    const textarea = state.textarea;
    if (!composing() && textarea && textarea.value !== target) {
      textarea.value = target;
    }
  });

  const editing = createMemo(() => {
    const start = props.start;
    return start && untrack(() => start(props, state));
  });

  const plainKeyDown = (event: TextareaEvent<KeyboardEvent>): void => {
    if (isComposingKey(event) || event.defaultPrevented) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && props.onSubmit) {
      event.preventDefault();
      props.onSubmit();
    } else if (event.key === "Escape" && (props.completions?.length || Object.keys(props.abbreviations ?? {}).length)) {
      // As in the editor: Escape leaves a field with suggestions and does not close the dialog around it.
      event.preventDefault();
      event.currentTarget.blur();
    } else if (editorShortcut(event)) event.preventDefault();
  };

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
          editing()?.rootRef(element);
        }}
        class="k2b-markdown-editor"
        role="group"
        aria-labelledby={props.label ? meta.labelId : undefined}
        aria-label={!props.label ? props["aria-label"] : undefined}
        data-plain={editing() ? undefined : ""}
        data-disabled={props.disabled ? "true" : undefined}
        data-invalid={error() ? "true" : undefined}
        data-variant={props.variant === "default" ? undefined : props.variant}
        data-reading={editing()?.reading() ? "" : undefined}
        data-blank={editing()?.reading() && !props.placeholder && !value().trim() ? "" : undefined}
        data-font={props.font === "sans" ? "sans" : undefined}
        data-fill={props.fill ? "true" : undefined}
        style={{
          "--k2b-editor-lines": String(props.lines ?? 6),
        }}
        onFocusIn={() => editing()?.onRootFocusIn()}
        onKeyDown={(event) => editing()?.onRootKeyDown(event)}
      >
        <Show when={editing()} fallback={<div class="k2b-markdown-editor__toolbar" aria-hidden="true" />}>
          {editing()!.toolbar()}
        </Show>
        <div class="k2b-markdown-editor__surface">
          <Show when={editing()}>{editing()!.layers()}</Show>
          {/* HTML drops one newline at the start of a textarea's text, so the server sends one before the value. */}
          <textarea
            ref={(element) => {
              state.textarea = element;
              editing()?.textareaRef(element);
              props.textareaRef?.(element);
            }}
            id={meta.controlId}
            name={props.name}
            class="k2b-markdown-editor__input"
            placeholder={!editing() || editing()!.reading() ? props.placeholder : undefined}
            onInput={(event) => {
              const live = editing();
              if (live) return live.onInput(event);
              setValue(event.currentTarget.value);
              props.onValueChange?.(event.currentTarget.value);
            }}
            onChange={(event) => props.onValueCommit?.(event.currentTarget.value)}
            onKeyDown={(event) => {
              const live = editing();
              if (live) live.onKeyDown(event);
              else plainKeyDown(event);
            }}
            onPaste={(event) => editing()?.onPaste(event)}
            onScroll={(event) => editing()?.onScroll(event)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onBlur={(event) => editing()?.onBlur(event)}
            disabled={props.disabled}
            required={props.required}
            spellcheck={props.spellcheck ?? true}
            maxLength={props.maxLength}
            {...fieldControlAria(meta, props)}
            aria-haspopup="listbox"
            aria-autocomplete="list"
            aria-controls={editing()?.listboxId()}
            aria-activedescendant={editing()?.optionId()}
          >
            {isServer ? `\n${untrack(value)}` : undefined}
          </textarea>
        </div>
        <Show
          when={editing()}
          fallback={
            <Show when={!props.disabled}>
              {/* As high as the counts, which come with the editor. */}
              <div class="k2b-markdown-editor__stats" aria-hidden="true" data-empty="true">
                <span>&nbsp;</span>
              </div>
            </Show>
          }
        >
          {editing()!.after()}
        </Show>
      </div>
    </Field>
  );
}
