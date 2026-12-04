import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation } from "@k2b/stdlib/solid";
import { Button, ColorInput, Dialog, Field, Input } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { SPACE_SWATCHES } from "../../../_components/space-colors";
import { useSpaceMessages } from "../../messages";

/**
 * A name and a colour in a dialog, for a new or a renamed tag or status. The owning section closes it after a save, and
 * keeps it open while the fields say something newer than what was saved (`unchanged`). A save that fails keeps it open; Retry sends what the fields say then, so it never overwrites a newer edit. The save belongs to this
 * dialog: after it closed there is nothing left to retry.
 */
export function NameColorDialog(props: {
  title: string;
  initialName?: string;
  initialColor?: string | null;
  namePlaceholder: string;
  confirmLabel: string;
  busy?: boolean;
  onSave: (data: { name: string; color: string }, signal: AbortSignal, unchanged: () => boolean) => unknown;
  onClose: () => void;
}) {
  const m = useSpaceMessages();
  const [name, setName] = createSignal(props.initialName ?? "");
  const [color, setColor] = createSignal(props.initialColor ?? "#6b7280");
  const [missing, setMissing] = createSignal(false);
  const saving = mutation.create({
    mutation: async (_: void, { abortSignal }) => {
      const data = { name: name().trim(), color: color() };
      if (!data.name) {
        setMissing(true);
        throw new Error(m.nameRequired);
      }
      await props.onSave(data, abortSignal, () => name().trim() === data.name && color() === data.color);
    },
  });
  const busy = () => Boolean(props.busy) || saving.loading();
  const save = () => {
    if (busy()) return;
    if (!name().trim()) return setMissing(true);
    void saving.mutate();
  };
  return (
    <Dialog
      title={props.title}
      open
      onOpenChange={(open) => !open && !busy() && props.onClose()}
      foot={
        <>
          <Button disabled={busy()} onClick={() => props.onClose()}>
            {m.cancel}
          </Button>
          <Button variant="primary" busy={props.busy} mutation={saving} failed={(error) => error.message} action={save}>
            {props.confirmLabel}
          </Button>
        </>
      }
    >
      <Field label={m.name} name="name" error={missing() ? m.nameRequired : undefined} required>
        <Input
          value={name()}
          placeholder={props.namePlaceholder}
          onInput={(value) => {
            setName(value);
            setMissing(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !isComposingKey(event)) save();
          }}
        />
      </Field>
      <Field label={m.color} name="color">
        <ColorInput value={color()} onChange={setColor} swatches={SPACE_SWATCHES} />
      </Field>
    </Dialog>
  );
}
