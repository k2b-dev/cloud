import { highlight } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import { createEffect, createMemo, createSignal, createUniqueId, For, type JSX, onCleanup, onMount, Show, untrack } from "solid-js";
import { isServer } from "solid-js/web";
import { renderSafeMarkdown } from "../../content/MarkdownView";
import { Tooltip } from "../../feedback/Tooltip";
import { standAbovePopover } from "../../internal/open-layers";
import { hidePopover, POPOVER_OPEN, showPopover } from "../../internal/top-layer";
import { useLocale } from "../../intl/locale";
import { useUiMessages } from "../../intl/messages";
import {
  abbreviations as abbreviationsCompletion,
  buildSuggestContext,
  type Completion,
  collectKnownLabels,
  createCompletionBehaviorState,
  detectQuery,
  displayLabel,
  type QueryContext,
  renderWithOverlay,
  resolveSuggestions,
  type Suggestion,
} from "../completion";
import { useCompletionMessages } from "../completion-messages";
import { computeActiveFormats } from "./active-formats";
import { handleListContinuation, handleShortcut, handleSmartPaste } from "./behaviors";
import { isInCodeZone } from "./code-zone";
import { useMarkdownEditorMessages } from "./editor-messages";
import { type MarkdownEditorProps, MarkdownFrame, type StartMarkdownEditing } from "./MarkdownFrame";
import Toolbar from "./Toolbar";

type CompletionState = {
  context: QueryContext;
  suggestions: readonly Suggestion[];
  selectedIndex: number;
};

/** A click in a unique run of text maps back to its Markdown source, even inside emphasis. */
const sourceOffset = (event: MouseEvent, read: HTMLElement, value: string) => {
  const caret = document.caretPositionFromPoint?.(event.clientX, event.clientY);
  const range = caret ? null : document.caretRangeFromPoint?.(event.clientX, event.clientY);
  const node = caret?.offsetNode ?? range?.startContainer;
  if (!(node instanceof Text) || !read.contains(node) || !node.data.trim()) return value.length;
  const start = value.indexOf(node.data);
  if (start < 0 || start !== value.lastIndexOf(node.data)) return value.length;
  return start + (caret?.offset ?? range?.startOffset ?? 0);
};

/** Turns the plain field of the frame into the editor, with the field itself or later in a field that already stands. */
export const startMarkdownEditing: StartMarkdownEditing = (props, frame) => {
  const messages = useUiMessages();
  const markdownEditorMessages = useMarkdownEditorMessages();
  const completionMessages = useCompletionMessages();
  const locale = useLocale();
  const formatCount = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const { meta, value: localValue, setValue: setLocalValue } = frame;
  let textarea: HTMLTextAreaElement | undefined;
  let preview: HTMLDivElement | undefined;
  let dropdown: HTMLDivElement | undefined;
  let completionAbort: AbortController | null = null;
  let completionTimer: ReturnType<typeof setTimeout> | null = null;
  let overlayFrame: number | undefined;
  let overlayInitialized = false;
  let renderPendingOverlay: (() => void) | undefined;
  const completionBehavior = createCompletionBehaviorState();

  // First of the effects: with a new field, its elements come after this call.
  createEffect(() => {
    textarea = frame.textarea;
  });

  const [textareaSignal, setTextareaSignal] = createSignal<HTMLTextAreaElement | null>(null);
  const [activeFormats, setActiveFormats] = createSignal<Set<string>>(new Set());
  const [editing, setEditing] = createSignal(false);
  const subtle = () => props.variant === "subtle";
  const reading = () => subtle() && (!editing() || Boolean(props.disabled));
  let read: HTMLDivElement | undefined;
  const startEdit = (event: MouseEvent) => {
    if (!textarea || !read || props.disabled) return;
    const at = sourceOffset(event, read, localValue());
    const scroll = read.scrollTop;
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(at, at);
    textarea.scrollTop = scroll;
    updateActiveFormats();
  };
  // Keep the field's height through a pointer click outside. Collapsing on mousedown
  // would move the next field out from under the pointer before it receives the click.
  createEffect(() => {
    const root = frame.root;
    if (!root || !subtle() || !editing()) return;
    if (props.disabled) {
      setEditing(false);
      return;
    }
    let pointing = false;
    let leaving: number | undefined;
    const leave = () => {
      if (pointing || root.contains(document.activeElement)) return;
      const readScroll = textarea?.scrollTop ?? 0;
      setEditing(false);
      if (read) read.scrollTop = readScroll;
    };
    const down = () => {
      pointing = true;
    };
    const up = () => {
      pointing = false;
      leaving = requestAnimationFrame(leave);
    };
    const blur = (event: FocusEvent) => {
      if (event.relatedTarget instanceof Node && root.contains(event.relatedTarget)) return;
      queueMicrotask(leave);
    };
    // On touch, pointerup precedes the synthetic mousedown which actually moves focus.
    document.addEventListener("mousedown", down, true);
    document.addEventListener("mouseup", up, true);
    root.addEventListener("focusout", blur);
    onCleanup(() => {
      if (leaving !== undefined) cancelAnimationFrame(leaving);
      document.removeEventListener("mousedown", down, true);
      document.removeEventListener("mouseup", up, true);
      root.removeEventListener("focusout", blur);
    });
  });
  const [state, setState] = createSignal<CompletionState | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [completionError, setCompletionError] = createSignal<string | null>(null);
  const [dropdownOpen, setDropdownOpen] = createSignal(false);
  const completionId = createUniqueId();
  const listboxId = `${meta.controlId}-${completionId}-suggestions`;
  const optionId = (index: number): string => `${listboxId}-${index}`;
  const activeSuggestion = (): Suggestion | null => {
    const current = state();
    return current?.suggestions[current.selectedIndex] ?? null;
  };

  const mergedCompletions = createMemo<readonly Completion[] | undefined>(() => {
    const merged: Completion[] = [];
    if (props.abbreviations && Object.keys(props.abbreviations).length > 0) {
      merged.push(abbreviationsCompletion(props.abbreviations));
    }
    if (props.completions) merged.push(...props.completions);
    return merged.length > 0 ? merged : undefined;
  });
  const knownLabels = createMemo(() => collectKnownLabels(mergedCompletions()));

  createEffect(() => {
    if (!preview || reading()) return;
    const value = localValue();
    const labels = knownLabels();
    const current = state();
    const active = activeSuggestion();
    const ghost =
      current && active
        ? {
            at: current.context.end,
            text: active.text.slice(current.context.text.length),
          }
        : undefined;
    const anchor = current && !ghost ? { at: current.context.end } : undefined;
    renderPendingOverlay = () => {
      if (!preview) return;
      preview.innerHTML = renderWithOverlay(value, (text) => highlight.markdown(text, { knownLabels: labels }), { ghost, anchor });
      if (textarea) {
        preview.scrollTop = textarea.scrollTop;
        preview.scrollLeft = textarea.scrollLeft;
      }
      if (dropdown?.matches(POPOVER_OPEN)) positionDropdown();
    };
    if (!overlayInitialized) {
      overlayInitialized = true;
      renderPendingOverlay();
      renderPendingOverlay = undefined;
      return;
    }
    if (overlayFrame !== undefined) return;
    overlayFrame = requestAnimationFrame(() => {
      overlayFrame = undefined;
      const render = renderPendingOverlay;
      renderPendingOverlay = undefined;
      render?.();
    });
  });

  const updateActiveFormats = (): void => {
    if (textarea) setActiveFormats(computeActiveFormats(textarea));
  };

  const closeDropdown = (): void => {
    if (dropdown?.matches(POPOVER_OPEN)) hidePopover(dropdown);
    setDropdownOpen(false);
  };

  const clearCompletion = (): void => {
    completionAbort?.abort();
    completionAbort = null;
    if (completionTimer) clearTimeout(completionTimer);
    completionTimer = null;
    setState(null);
    setLoading(false);
    setCompletionError(null);
    closeDropdown();
  };

  const positionDropdown = (): void => {
    if (!dropdown?.isConnected || !preview?.isConnected || !textarea?.isConnected) {
      return;
    }
    const anchor = preview.querySelector<HTMLElement>("[data-completion-anchor]");
    const rect = anchor?.getBoundingClientRect() ?? textarea.getBoundingClientRect();
    const maxHeight = 260;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openAbove = spaceBelow < maxHeight && rect.top > spaceBelow;
    if (openAbove) {
      dropdown.style.setProperty("top", "auto", "important");
      dropdown.style.setProperty("bottom", `${window.innerHeight - rect.top + 4}px`, "important");
    } else {
      dropdown.style.setProperty("top", `${rect.bottom + 4}px`, "important");
      dropdown.style.setProperty("bottom", "auto", "important");
    }
    if (!dropdown.matches(POPOVER_OPEN)) {
      showPopover(dropdown);
      standAbovePopover(dropdown);
    }
    // The list sizes to its suggestions in CSS; measured once shown, it is
    // clamped into the viewport before the next paint.
    const width = dropdown.getBoundingClientRect().width;
    const left = Math.min(rect.left, window.innerWidth - width - 8);
    dropdown.style.setProperty("left", `${Math.max(8, left)}px`, "important");
  };

  const isAbortError = (error: unknown): boolean =>
    error instanceof DOMException
      ? error.name === "AbortError"
      : Boolean(error && typeof error === "object" && "name" in error && (error as { name: string }).name === "AbortError");

  const applySuggestionList = (context: QueryContext, suggestions: readonly Suggestion[]): void => {
    const value = localValue();
    const normalized = context.text.toLowerCase();
    const usable = suggestions.filter((suggestion) => {
      if (suggestion.textEdit) {
        const { start, end, text } = suggestion.textEdit;
        return (
          Number.isInteger(start) &&
          Number.isInteger(end) &&
          start >= 0 &&
          end >= start &&
          end <= value.length &&
          value.slice(start, end) !== text
        );
      }
      return suggestion.text.toLowerCase().startsWith(normalized) && suggestion.text.length > context.text.length;
    });
    if (usable.length === 0) {
      setState(null);
      closeDropdown();
      return;
    }
    const previous = activeSuggestion()?.text;
    const retained = previous ? usable.findIndex((suggestion) => suggestion.text === previous) : -1;
    setState({
      context,
      suggestions: usable,
      selectedIndex: retained >= 0 ? retained : 0,
    });
    if (context.completion.dropdown) {
      setDropdownOpen(true);
      queueMicrotask(positionDropdown);
    } else {
      closeDropdown();
    }
  };

  const runAsyncCompletion = async (context: QueryContext, promise: Promise<readonly Suggestion[]>, signal: AbortSignal): Promise<void> => {
    try {
      const suggestions = await promise;
      if (signal.aborted) return;
      setLoading(false);
      applySuggestionList(context, suggestions);
    } catch (error) {
      if (signal.aborted || isAbortError(error)) return;
      setLoading(false);
      setState(null);
      setCompletionError(error instanceof Error ? error.message : "Suggestions could not be loaded");
      setDropdownOpen(true);
      queueMicrotask(positionDropdown);
    }
  };

  const startCompletionResolution = (context: QueryContext, signal: AbortSignal): void => {
    if (signal.aborted || !textarea) return;
    setLoading(true);
    setCompletionError(null);
    setDropdownOpen(true);
    queueMicrotask(positionDropdown);
    try {
      const result = resolveSuggestions(context.completion, context.query, buildSuggestContext(textarea, context), signal);
      if (result.kind === "sync") {
        setLoading(false);
        applySuggestionList(context, result.data);
      } else {
        void runAsyncCompletion(context, result.promise, signal);
      }
    } catch (error) {
      if (signal.aborted || isAbortError(error)) return;
      setLoading(false);
      setState(null);
      setCompletionError(error instanceof Error ? error.message : "Suggestions could not be loaded");
      queueMicrotask(positionDropdown);
    }
  };

  const recomputeCompletion = (): void => {
    if (!textarea) return;
    const context = detectQuery(textarea, mergedCompletions(), {
      isExcluded: isInCodeZone,
    });
    if (!context) {
      clearCompletion();
      return;
    }
    completionAbort?.abort();
    if (completionTimer) clearTimeout(completionTimer);
    completionTimer = null;
    completionAbort = new AbortController();
    const current = state();
    if (
      current &&
      (current.context.start !== context.start ||
        current.context.end !== context.end ||
        current.context.text !== context.text ||
        current.context.completion !== context.completion)
    ) {
      setState(null);
      closeDropdown();
    }
    setCompletionError(null);
    const delay = Math.max(0, context.completion.debounceMs ?? 0);
    if (delay === 0) {
      startCompletionResolution(context, completionAbort.signal);
    } else {
      setLoading(false);
      if (!state()) closeDropdown();
      const signal = completionAbort.signal;
      completionTimer = setTimeout(() => {
        completionTimer = null;
        startCompletionResolution(context, signal);
      }, delay);
    }
  };

  const retryCompletion = (): void => {
    if (!textarea) return;
    const context = detectQuery(textarea, mergedCompletions(), {
      isExcluded: isInCodeZone,
    });
    if (!context) return clearCompletion();
    completionAbort?.abort();
    if (completionTimer) clearTimeout(completionTimer);
    completionTimer = null;
    completionAbort = new AbortController();
    startCompletionResolution(context, completionAbort.signal);
  };

  const activateSuggestion = (index = state()?.selectedIndex ?? -1): boolean => {
    const current = state();
    const active = current?.suggestions[index];
    if (!textarea || !current || !active) return false;
    if (!active.textEdit && active.text === current.context.text) {
      closeDropdown();
      setState(null);
      return false;
    }
    const applied = completionBehavior.applySuggestion(textarea, current.context, active);
    closeDropdown();
    setState(null);
    return applied;
  };

  const moveSelection = (direction: 1 | -1): void => {
    const current = state();
    if (!current || current.suggestions.length === 0) return;
    setState({
      ...current,
      selectedIndex: (current.selectedIndex + direction + current.suggestions.length) % current.suggestions.length,
    });
  };

  const stats = createMemo(() => {
    const value = localValue();
    return {
      lines: value.length === 0 ? 0 : value.split("\n").length,
      words: value.match(/\S+/g)?.length ?? 0,
      chars: value.length,
    };
  });

  onMount(() => {
    if (textarea) setTextareaSignal(textarea);
    updateActiveFormats();
    const selectionChange = (): void => {
      if (document.activeElement === textarea) {
        updateActiveFormats();
        recomputeCompletion();
      }
    };
    // Reposition an OPEN popover only. Calling `positionDropdown` blindly
    // would `showPopover()` a dropdown that is deliberately closed (a
    // ghost-only completion keeps state without a dropdown).
    const reposition = (): void => {
      if (dropdown?.matches(POPOVER_OPEN)) positionDropdown();
    };
    document.addEventListener("selectionchange", selectionChange);
    window.addEventListener("resize", reposition);
    onCleanup(() => {
      document.removeEventListener("selectionchange", selectionChange);
      window.removeEventListener("resize", reposition);
      if (dropdown?.matches(POPOVER_OPEN)) hidePopover(dropdown);
      completionAbort?.abort();
      if (completionTimer) clearTimeout(completionTimer);
      if (overlayFrame !== undefined) cancelAnimationFrame(overlayFrame);
      overlayFrame = undefined;
      renderPendingOverlay = undefined;
      completionBehavior.reset();
    });
  });

  const onInput = (event: InputEvent & { currentTarget: HTMLTextAreaElement }): void => {
    if (
      completionBehavior.tryExpand(event.currentTarget, mergedCompletions(), {
        isExcluded: isInCodeZone,
      })
    ) {
      return;
    }
    setLocalValue(event.currentTarget.value);
    props.onValueChange?.(event.currentTarget.value);
    updateActiveFormats();
    recomputeCompletion();
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    // A key that an attached part, such as the slash commands, used is not the text's any more.
    if (!textarea || isComposingKey(event) || event.defaultPrevented) return;
    if (
      event.key === "Backspace" &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      completionBehavior.tryRestore(textarea)
    ) {
      event.preventDefault();
      return;
    }
    const current = state();
    const dropdownCompletion = current?.context.completion.dropdown === true;
    if (current && dropdownCompletion && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      moveSelection(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      current &&
      dropdownCompletion &&
      dropdownOpen()
    ) {
      event.preventDefault();
      activateSuggestion();
      return;
    }
    if (event.key === "Tab" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && current) {
      event.preventDefault();
      activateSuggestion();
      return;
    }
    if (event.key === "Escape") {
      if (current) {
        event.preventDefault();
        closeDropdown();
        setState(null);
        return;
      }
      if (subtle() || (mergedCompletions()?.length ?? 0) > 0) {
        event.preventDefault();
        textarea.blur();
        return;
      }
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && props.onSubmit) {
      event.preventDefault();
      props.onSubmit();
      return;
    }
    if (handleShortcut(event, textarea)) {
      event.preventDefault();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && handleListContinuation(textarea)) {
      event.preventDefault();
    }
  };

  const saveControls = (): JSX.Element => (
    <>
      <Show when={props.onSave}>
        <Tooltip.Trigger
          type="button"
          class="k2b-markdown-editor__tool"
          content={markdownEditorMessages().saveShortcut}
          aria-label={messages().save}
          tabIndex={-1}
          disabled={props.disabled || props.saveDisabled || props.saving}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => props.onSave?.()}
        >
          <i class={props.saving ? "ti ti-loader-2 k2b-spin" : props.saved ? "ti ti-check" : "ti ti-device-floppy"} aria-hidden="true" />
        </Tooltip.Trigger>
      </Show>
    </>
  );

  return {
    root: {
      get "data-reading"() {
        return reading() ? "" : undefined;
      },
      get "data-blank"() {
        return reading() && !props.placeholder && !localValue().trim() ? "" : undefined;
      },
      onFocusIn: () => {
        if (subtle() && !props.disabled) setEditing(true);
      },
      onKeyDown: (event) => {
        if (props.onSave && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
          event.preventDefault();
          if (!props.disabled && !props.saveDisabled && !props.saving) props.onSave();
        }
      },
    },
    control: {
      get placeholder() {
        return reading() ? props.placeholder : undefined;
      },
      get "aria-controls"() {
        return dropdownOpen() ? listboxId : undefined;
      },
      get "aria-activedescendant"() {
        return dropdownOpen() && state() ? optionId(state()!.selectedIndex) : undefined;
      },
      onInput,
      onKeyDown,
      onPaste: (event) => {
        if (textarea && handleSmartPaste(event, textarea)) event.preventDefault();
      },
      onScroll: (event) => {
        if (!preview) return;
        preview.scrollTop = event.currentTarget.scrollTop;
        preview.scrollLeft = event.currentTarget.scrollLeft;
      },
      onBlur: (event) => {
        const next = event.relatedTarget as HTMLElement | null;
        if (next && dropdown?.contains(next)) return;
        completionBehavior.reset();
        clearCompletion();
      },
    },
    toolbar: () => (
      <Show when={!props.noToolbar && !reading()}>
        <Toolbar
          textarea={textareaSignal}
          activeFormats={activeFormats}
          disabled={props.disabled}
          trailing={
            <>
              {props.toolbarTrailing}
              {saveControls()}
              <Show when={props.onClose}>
                <Tooltip.Trigger
                  type="button"
                  class="k2b-markdown-editor__tool"
                  content={messages().close}
                  aria-label={messages().close}
                  tabIndex={props.disabled ? 0 : -1}
                  onClick={() => props.onClose?.()}
                >
                  <i class="ti ti-x" aria-hidden="true" />
                </Tooltip.Trigger>
              </Show>
            </>
          }
        />
      </Show>
    ),
    layers: () => (
      <>
        <Show when={reading()}>
          {/* The real textarea remains the only control. Tab, the label and focus() all enter it directly. */}
          <div
            ref={read}
            class="k2b-markdown-editor__read"
            data-placeholder={props.placeholder}
            aria-hidden="true"
            on:click={startEdit}
            innerHTML={renderSafeMarkdown(localValue(), { allowImages: false, allowTables: false, linkProtocols: [], locale: locale() })}
          />
          <Show when={!props.disabled}>
            <i class="ti ti-pencil k2b-markdown-editor__pencil" aria-hidden="true" />
          </Show>
        </Show>
        <Show when={!localValue() && props.placeholder && !reading()}>
          <div class="k2b-markdown-editor__placeholder" aria-hidden="true">
            {props.placeholder}
          </div>
        </Show>
        {/* The text shows through the highlighted layer (the textarea's own glyphs are transparent): the server sends
            both, so the first picture already shows the text; in the browser the effects above keep them. */}
        <div
          ref={preview}
          class="k2b-markdown-editor__preview"
          aria-hidden="true"
          innerHTML={
            isServer && !reading()
              ? renderWithOverlay(untrack(localValue), (text) => highlight.markdown(text, { knownLabels: untrack(knownLabels) }), {})
              : undefined
          }
        />
      </>
    ),
    after: () => (
      <>
        <Show when={(props.showStats ?? !subtle()) && !props.disabled && !reading()}>
          <div class="k2b-markdown-editor__stats" aria-hidden="true" data-empty={stats().chars === 0 ? "true" : undefined}>
            <span>{markdownEditorMessages().editorLines({ count: stats().lines, value: formatCount(stats().lines) })}</span>
            <span>{markdownEditorMessages().editorWords({ count: stats().words, value: formatCount(stats().words) })}</span>
            <span>{markdownEditorMessages().editorCharacters({ count: stats().chars, value: formatCount(stats().chars) })}</span>
          </div>
        </Show>
        <Show when={state() || loading() || completionError()}>
          <div
            ref={dropdown}
            popover="manual"
            class="k2b-autocomplete__options"
            role="presentation"
            aria-label={completionMessages().completionSuggestions}
          >
            <div id={listboxId} class="k2b-autocomplete__listbox" role="listbox" aria-label={completionMessages().suggestions}>
              <Show when={loading()}>
                <div class="k2b-autocomplete__status" role="status">
                  <i class="ti ti-loader-2 k2b-spin" aria-hidden="true" />
                  Loading suggestions
                </div>
              </Show>
              <Show when={completionError()}>
                {(message) => (
                  <div class="k2b-autocomplete__status" data-error="true" role="alert">
                    <i class="ti ti-alert-circle" aria-hidden="true" />
                    <span>{message()}</span>
                    <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={retryCompletion}>
                      {messages().retry}
                    </button>
                  </div>
                )}
              </Show>
              <For each={state()?.suggestions ?? []}>
                {(suggestion, index) => (
                  // biome-ignore lint/a11y/useKeyWithClickEvents: the owning textarea handles keyboard activation through aria-activedescendant.
                  <div
                    id={optionId(index())}
                    class="k2b-autocomplete__option"
                    role="option"
                    aria-selected={index() === state()?.selectedIndex}
                    onMouseEnter={() => {
                      const current = state();
                      if (current) {
                        setState({ ...current, selectedIndex: index() });
                      }
                    }}
                    onMouseDown={(event) => {
                      event.preventDefault();
                    }}
                    onClick={() => {
                      activateSuggestion(index());
                      textarea?.focus();
                    }}
                  >
                    <span>{displayLabel(suggestion, state()!.context.completion)}</span>
                    <Show when={suggestion.hint}>{(hint) => <small>{hint()}</small>}</Show>
                  </div>
                )}
              </For>
            </div>
          </div>
        </Show>
      </>
    ),
  };
};

export function MarkdownEditor(props: MarkdownEditorProps): JSX.Element {
  return <MarkdownFrame {...props} start={startMarkdownEditing} />;
}

export type { Completion, SuggestContext, Suggestion } from "../completion";
export { abbreviations } from "../completion";
export type { MarkdownEditorProps } from "./MarkdownFrame";
