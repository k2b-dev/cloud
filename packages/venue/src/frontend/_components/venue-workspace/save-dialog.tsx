import { useLocale } from "@k2b/ui";
import { Button, Dialog, Notice } from "@k2b/ui/v2";
import { createSignal, type JSX, Show } from "solid-js";
import { venueMessages } from "../../../messages";

/**
 * Saves a dialog's value and answers `null` once the server confirmed it, or why it did not. The dialog stays
 * open with its input until the save succeeds.
 */
export type SaveDialogSubmit<T> = (value: T) => Promise<string | null>;

/** A dialog that saves through {@link SaveDialogSubmit}: it closes with `true` after a confirmed save. */
export type SaveDialogProps<T> = {
  submit: SaveDialogSubmit<T>;
  close: (saved: boolean) => void;
  /** Whether the dialog shows; open by default, so the screen mounts it when someone opens it. */
  open?: boolean;
};

/** Runs `submit` once at a time and keeps its outcome for the dialog. */
export const createSave = <T,>(props: SaveDialogProps<T>) => {
  const [pending, setPending] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const save = async (value: T) => {
    if (pending()) return;
    setPending(true);
    setError(null);
    try {
      const failure = await props.submit(value);
      if (failure === null) props.close(true);
      else setError(failure);
    } finally {
      setPending(false);
    }
  };
  return { pending, error, save };
};

/**
 * The v2 dialog of one schedule entry: its fields, why the last save failed, Cancel and the save button at the foot.
 * While it saves, the save button is busy and nothing closes it, so a slow save never loses what was typed.
 */
export function SaveDialog(props: {
  title: string;
  icon: string;
  submitLabel: string;
  /** One quiet line under the title, such as the kind of an edited section. */
  meta?: string;
  /** A dialog of repeated parts, such as the items of a menu: 720 px instead of 480. */
  wide?: boolean;
  open?: boolean;
  onSubmit: () => void;
  onCancel: () => void;
  pending: boolean;
  /** Why the last save failed, when no single field is to blame. */
  error: string | null;
  children: JSX.Element;
}) {
  const locale = useLocale();
  const t = () => venueMessages.resolve([locale()]).t;
  const cancel = () => {
    if (!props.pending) props.onCancel();
  };
  return (
    <Dialog
      title={props.title}
      mark={{ icon: props.icon }}
      meta={props.meta}
      wide={props.wide}
      open={props.open ?? true}
      dismissible={!props.pending}
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
      foot={
        <>
          <Button disabled={props.pending} onClick={cancel}>
            {t().cancel}
          </Button>
          <Button
            variant="primary"
            busy={props.pending}
            onClick={(event) => {
              if (props.pending) return;
              // A field that refused its text, such as a time that is no time, keeps its last value and says why.
              // Saving now would store that old value while the field shows something else, so it takes the focus.
              const fields = event.currentTarget.closest('[data-k2-part="Dialog"]')?.querySelectorAll("input") ?? [];
              const refused = [...fields].find((input) => input.validity.customError);
              if (refused) return refused.focus();
              props.onSubmit();
            }}
          >
            {props.submitLabel}
          </Button>
        </>
      }
    >
      {props.children}
      <Show when={props.error}>
        {(error) => (
          <Notice tone="bad" icon="alert-circle">
            {error()}
          </Notice>
        )}
      </Show>
    </Dialog>
  );
}
