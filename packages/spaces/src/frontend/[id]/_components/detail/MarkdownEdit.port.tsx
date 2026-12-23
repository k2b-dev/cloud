import { MarkdownField } from "@k2b/editor/field";
import { Button, Field } from "@k2b/ui/v2";
import { onMount } from "solid-js";
import { useSpaceMessages } from "../../messages";

/** Markdown edited where it is read: the field with the focus, its error, and the two ways out below it. */
export default function MarkdownEdit(props: {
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
    root?.querySelector<HTMLElement>('[role="textbox"], textarea')?.focus();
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
