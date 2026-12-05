import { Button, Dialog, Field, Input, Notice, Select, Text, useLocale } from "@k2b/ui/v2";
import { createEffect, createSignal, on, Show } from "solid-js";
import type { Hold } from "../../../v2/retention-contracts";
import { basesApi } from "./api";
import { basesMessages } from "./messages";

/** A hold as the settings name it: its reason, the table it covers (none for the whole base) and its day. */
export type NamedHold = { id: string; reason: string; table?: string };

export type SetHoldDialogProps = {
  baseId: string;
  /** The base's tables that carry their identity; a hold on one table names it by both. */
  tables: readonly { id?: string; name: string; label: string }[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The hold as the server set it, with the label of its table. */
  onSet: (hold: Hold, table?: string) => void;
};

/**
 * Sets a preservation hold (built from approved parts: v2 Dialog, Field, Input, Select, Notice): its reason, which is its name,
 * and whether it covers the whole base or one table. The id is chosen once per opening, so a send repeated after a lost
 * answer sets the same hold.
 */
export function SetHoldDialog(props: SetHoldDialogProps) {
  const locale = useLocale();
  const t = () => basesMessages.resolve([locale()]).t;
  const [reason, setReason] = createSignal("");
  const [scope, setScope] = createSignal("");
  const [error, setError] = createSignal<string>();
  const [failure, setFailure] = createSignal<string>();
  const [saving, setSaving] = createSignal(false);
  let id = crypto.randomUUID();
  createEffect(
    on(
      () => props.open,
      (open) => {
        if (!open) return;
        id = crypto.randomUUID();
        setReason("");
        setScope("");
        setError(undefined);
        setFailure(undefined);
        setSaving(false);
      },
    ),
  );
  const tables = () => props.tables.flatMap((table) => (table.id ? [{ id: table.id, name: table.name, label: table.label }] : []));
  const set = async () => {
    if (saving()) return;
    const text = reason().trim();
    if (!text) return setError(t().holdReasonMissing);
    const table = tables().find((entry) => entry.id === scope());
    setSaving(true);
    setFailure(undefined);
    try {
      const hold = await basesApi.setHold(
        props.baseId,
        { id, reason: text, scope: table ? { type: "table", table: table.name, tableId: table.id } : { type: "base" } },
        { failed: t().holdFailed, needsManage: t().needsManage },
      );
      props.onSet(hold, table?.label);
      props.onOpenChange(false);
    } catch (thrown) {
      setFailure(thrown instanceof Error ? thrown.message : t().holdFailed);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      title={t().setHold}
      mark={{ icon: "lock" }}
      open={props.open}
      onOpenChange={props.onOpenChange}
      foot={
        <>
          <Button variant="ghost" onClick={() => props.onOpenChange(false)}>
            {t().cancel}
          </Button>
          <Button variant="primary" icon="lock" busy={saving()} onClick={() => void set()}>
            {t().setHold}
          </Button>
        </>
      }
    >
      <form
        class="bs-dlg"
        onSubmit={(event) => {
          event.preventDefault();
          void set();
        }}
      >
        <Field label={t().holdReason} hint={t().holdReasonHint} error={error()} required>
          <Input
            value={reason()}
            maxLength={1000}
            onInput={(text) => {
              setReason(text);
              setError(undefined);
            }}
          />
        </Field>
        <Field label={t().holdScope}>
          <Select
            value={scope()}
            onChange={setScope}
            options={[{ value: "", label: t().holdWholeBase }, ...tables().map((table) => ({ value: table.id, label: table.label }))]}
          />
        </Field>
        <Show when={failure()}>{(message) => <Notice tone="bad">{message()}</Notice>}</Show>
      </form>
    </Dialog>
  );
}

export type ReleaseHoldDialogProps = {
  baseId: string;
  /** The hold to release; the dialog is open while there is one. */
  hold: NamedHold | undefined;
  onClose: () => void;
  onReleased: (hold: NamedHold) => void;
};

/** Releases a preservation hold with a reason, which its history keeps (built from approved parts: v2 Dialog, Field, Input, Text, Notice). */
export function ReleaseHoldDialog(props: ReleaseHoldDialogProps) {
  const locale = useLocale();
  const t = () => basesMessages.resolve([locale()]).t;
  const [reason, setReason] = createSignal("");
  const [error, setError] = createSignal<string>();
  const [failure, setFailure] = createSignal<string>();
  const [saving, setSaving] = createSignal(false);
  createEffect(
    on(
      () => props.hold?.id,
      () => {
        setReason("");
        setError(undefined);
        setFailure(undefined);
        setSaving(false);
      },
    ),
  );
  const release = async () => {
    const hold = props.hold;
    if (saving() || !hold) return;
    const text = reason().trim();
    if (!text) return setError(t().releaseReasonMissing);
    setSaving(true);
    setFailure(undefined);
    try {
      await basesApi.releaseHold(props.baseId, hold.id, text, { failed: t().releaseFailed, needsManage: t().needsManage });
      props.onReleased(hold);
      props.onClose();
    } catch (thrown) {
      setFailure(thrown instanceof Error ? thrown.message : t().releaseFailed);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      title={t().releaseTitle({ reason: props.hold?.reason ?? "" })}
      mark={{ icon: "lock-open" }}
      meta={props.hold?.table ?? t().holdWholeBase}
      open={props.hold !== undefined}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      foot={
        <>
          <Button variant="ghost" onClick={props.onClose}>
            {t().cancel}
          </Button>
          <Button variant="primary" icon="lock-open" busy={saving()} onClick={() => void release()}>
            {t().releaseHold}
          </Button>
        </>
      }
    >
      <form
        class="bs-dlg"
        onSubmit={(event) => {
          event.preventDefault();
          void release();
        }}
      >
        <Text>{t().releaseLead}</Text>
        <Field label={t().holdReason} hint={t().releaseReasonHint} error={error()} required>
          <Input
            value={reason()}
            maxLength={1000}
            onInput={(text) => {
              setReason(text);
              setError(undefined);
            }}
          />
        </Field>
        <Show when={failure()}>{(message) => <Notice tone="bad">{message()}</Notice>}</Show>
      </form>
    </Dialog>
  );
}
