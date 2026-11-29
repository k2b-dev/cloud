import { useLocale } from "@k2b/ui";
import { Button, Check, Dialog, Field, Input, Notice } from "@k2b/ui/v2";
import { createEffect, createSignal, on, Show } from "solid-js";
import { apiClient } from "../../../api/client";
import { errorMessage } from "../utils/api-helpers";
import { queryMessages } from "./messages";

/**
 * Saves the query as a view of its own, private or shared with everyone who can read the table. `draft` compiles the
 * view's source when the person saves (it throws with the reason a source cannot be one); `onSaved` gets the new view.
 */
export default function QuerySaveDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draft: () => Promise<{ tableId: string; source: string }>;
  onSaved: (view: { id: string; tableId: string }) => void;
}) {
  const locale = useLocale();
  const t = () => queryMessages.resolve([locale()]).t;
  const [name, setName] = createSignal("");
  const [shared, setShared] = createSignal(false);
  const [submitted, setSubmitted] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  createEffect(
    on(
      () => props.open,
      (open) => {
        if (!open) return;
        setName("");
        setShared(false);
        setSubmitted(false);
        setError(null);
      },
    ),
  );
  const save = async () => {
    setSubmitted(true);
    if (!name().trim() || saving()) return;
    setSaving(true);
    setError(null);
    try {
      const draft = await props.draft();
      const response = await apiClient.views["by-table"][":tableId"].$post({
        param: { tableId: draft.tableId },
        json: { name: name().trim(), source: draft.source, shared: shared() },
      });
      if (!response.ok) throw new Error(await errorMessage(response, t().saveViewFailed));
      const view = await response.json();
      props.onOpenChange(false);
      props.onSaved({ id: view.id, tableId: view.tableId });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t().saveViewFailed);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      title={t().saveView}
      open={props.open}
      onOpenChange={(open) => !saving() && props.onOpenChange(open)}
      foot={
        <>
          <Button onClick={() => props.onOpenChange(false)} disabled={saving()}>
            {t().cancel}
          </Button>
          <Button variant="primary" icon="bookmark-plus" busy={saving()} onClick={() => void save()}>
            {t().save}
          </Button>
        </>
      }
    >
      <Show when={error()}>{(message) => <Notice tone="bad">{message()}</Notice>}</Show>
      <Field label={t().name} name="name" required error={submitted() && !name().trim() ? t().nameRequired : undefined}>
        <Input
          value={name()}
          onInput={setName}
          placeholder={t().openOrdersExample}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.isComposing) void save();
          }}
        />
      </Field>
      <Check label={t().shareView} checked={shared()} onChange={setShared} />
    </Dialog>
  );
}
