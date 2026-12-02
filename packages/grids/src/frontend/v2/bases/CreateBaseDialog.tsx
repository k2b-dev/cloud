import { Button, Dialog, Field, Input, useLocale } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { v2Paths } from "../paths";
import { basesApi } from "./api";
import { basesMessages } from "./messages";

/**
 * Makes an empty base and opens it: one field for its name. Grids v2 has no templates yet; the base's tables come
 * from the table pages (slice 5).
 */
export default function CreateBaseDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const locale = useLocale();
  const t = () => basesMessages.resolve([locale()]).t;
  const [name, setName] = createSignal("");
  const [error, setError] = createSignal<string>();
  const [saving, setSaving] = createSignal(false);
  const create = async () => {
    if (saving()) return;
    if (!name().trim()) return setError(t().nameMissing);
    setSaving(true);
    setError(undefined);
    try {
      const base = await basesApi.create(name().trim(), { failed: t().createFailed, needsManage: t().createFailed });
      location.assign(v2Paths.base(base.id));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t().createFailed);
      setSaving(false);
    }
  };
  return (
    <Dialog
      title={t().newBase}
      mark={{ icon: "database" }}
      open={props.open}
      onOpenChange={props.onOpenChange}
      foot={
        <>
          <Button variant="ghost" onClick={() => props.onOpenChange(false)}>
            {t().cancel}
          </Button>
          <Button variant="primary" busy={saving()} onClick={() => void create()}>
            {t().create}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <Field label={t().name} hint={t().newBaseMeta} error={error()} required>
          <Input
            value={name()}
            maxLength={200}
            onInput={(text) => {
              setName(text);
              setError(undefined);
            }}
          />
        </Field>
      </form>
    </Dialog>
  );
}
