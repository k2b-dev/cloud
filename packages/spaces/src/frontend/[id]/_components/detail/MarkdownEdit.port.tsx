import { MarkdownField } from "@k2b/editor/field";
import { Button, Field } from "@k2b/ui/v2";
import { onMount } from "solid-js";
import { useSpaceMessages } from "../../messages";

/**
 * After an edit, the focus returns to the control that starts one. It stays where it is when the person went on to
 * something else while the text was saved.
 */
export const returnFocus = (root: () => HTMLElement | undefined, control: string) =>
  requestAnimationFrame(() => {
    const active = document.activeElement;
    if (active && active !== document.body && !root()?.contains(active)) return;
    root()?.querySelector<HTMLElement>(control)?.focus({ preventScroll: true });
  });

/** Markdown edited where it is read: the field, its error, and the two ways out below it. */
export default function MarkdownEdit(props: {
  /** The person has just started this edit, so the field takes the focus. A text that waited here does not take it. */
  started: boolean;
  label: string;
  value: string;
  /** The text before the edit; Escape leaves only while nothing changed. */
  original: string;
  rows: number;
  maxLength?: number;
  /** An empty text cannot be saved, such as a comment's. */
  required?: boolean;
  save: string;
  busy: boolean;
  error?: string;
  onChange: (value: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const t = useSpaceMessages();
  let root: HTMLDivElement | undefined;
  onMount(() => {
    if (props.started) root?.querySelector<HTMLElement>('[role="textbox"], textarea')?.focus();
    // Escape from anywhere in the editor; `Cancel` is the same way out for the pointer.
    root?.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.defaultPrevented || props.busy || props.value !== props.original) return;
      event.preventDefault();
      event.stopPropagation();
      props.onCancel();
    });
  });
  const save = () => {
    if (!props.busy && !(props.required && !props.value.trim())) props.onSave();
  };
  return (
    <div ref={root} class="it-edit" data-port="">
      <Field error={props.error}>
        <MarkdownField
          label={props.label}
          value={props.value}
          rows={props.rows}
          maxLength={props.maxLength}
          disabled={props.busy}
          onChange={props.onChange}
          onSubmit={save}
        />
      </Field>
      <div class="it-edit-foot">
        <Button disabled={props.busy} onClick={props.onCancel}>
          {t.cancel}
        </Button>
        <Button variant="primary" busy={props.busy} disabled={props.required && !props.value.trim()} onClick={save}>
          {props.save}
        </Button>
      </div>
    </div>
  );
}
