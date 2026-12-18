import { Button, Dialog, Field, Input, useLocale } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { v2Paths } from "../paths";
import { basesApi } from "./api";
import { basesMessages } from "./messages";

export type CreateTableDialogProps = {
  base: { id: string; schemaVersion: number; tables: { label: string }[] };
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/**
 * Makes an empty table in a base and shows it on the base's home: one field for its name. A name the base already has is said at
 * the field before anything is sent; templates come with slice 11.
 */
export default function CreateTableDialog(props: CreateTableDialogProps) {
  const locale = useLocale();
  const t = () => basesMessages.resolve([locale()]).t;
  const [name, setName] = createSignal("");
  const [error, setError] = createSignal<string>();
  const [saving, setSaving] = createSignal(false);
  const taken = (label: string) => props.base.tables.some((table) => table.label.toLocaleLowerCase() === label.toLocaleLowerCase());
  const create = async () => {
    if (saving()) return;
    const label = name().trim();
    if (!label) return setError(t().tableNameMissing);
    if (taken(label)) return setError(t().tableTaken);
    setSaving(true);
    setError(undefined);
    try {
      await basesApi.addTable(props.base.id, props.base.schemaVersion, label, {
        failed: t().tableFailed,
        needsManage: t().needsManage,
        stale: t().baseChanged,
      });
      // the base's home lists the new table; its fields open from there once the configuration reads stored tables (6b)
      location.assign(v2Paths.base(props.base.id));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t().tableFailed);
      setSaving(false);
    }
  };
  return (
    <Dialog
      title={t().newTable}
      mark={{ icon: "table-plus" }}
      open={props.open}
      busy={saving()}
      onOpenChange={props.onOpenChange}
      foot={
        <>
          <Button disabled={saving()} onClick={() => props.onOpenChange(false)}>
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
        <Field label={t().tableName} hint={t().tableHint} error={error()} required>
          <Input
            disabled={saving()}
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
