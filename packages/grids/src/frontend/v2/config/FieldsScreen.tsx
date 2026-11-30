import { dnd } from "@k2b/stdlib/solid";
import { Button, createDraft, Dialog, Icon, Menu, type MenuEntry, UnsavedBar, useLocale, useToast } from "@k2b/ui/v2";
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { BACKUP_DAYS, dryRunFixture, FORMULA_EXAMPLES } from "../_fixtures/werkstatt";
import { describeField, FIELD_ICONS, type Words } from "../describe";
import { v2Messages } from "../messages";
import { type Base, type DryRun, FIELD_TYPE_GROUPS, type Field, type SchemaVersion, type TableConfig } from "../model";
import { v2Paths } from "../paths";
import ConfigFrame from "./ConfigFrame";
import FieldEditor from "./FieldEditor";
import SchemaChangeDialog from "./SchemaChangeDialog";
import { changesOf, draftOf, type FieldChange, type FieldsDraft, fieldsOf, newField, ORDER, retyped } from "./schema-change";
import VersionsDialog from "./VersionsDialog";

export type FieldsScreenProps = {
  base: Base;
  config: TableConfig;
  /** The field whose editor is open, from the address (`?field=`). */
  field?: string;
  /** Who changes the schema here, for the new version. */
  person: SchemaVersion["by"];
};

type Pending = { changes: FieldChange[]; dryRun: DryRun; resolve: (stored: FieldsDraft | false) => void };

const WordsText = (props: { words: Words }) => (
  <For each={props.words}>{(part) => (part.mono ? <span class="gv-mono">{part.text}</span> : part.text)}</For>
);

/**
 * The tab "Felder" of a table's configuration, ported from cloud-dev/grids-v2-neu v19 (parts 4 A, B, F and 6): the
 * fields in their order with their type in a few words and "Pflicht", the open field's editor beside them, "+ Feld"
 * with the field types in three groups, and every change kept in one draft until "Vorschau" opens the schema change
 * dialog. Changing makes a new version with a backup; the toast and "Versionen" bring the backup back.
 */
export default function FieldsScreen(props: FieldsScreenProps) {
  const locale = useLocale();
  const t = () => v2Messages.resolve([locale()]).t;
  const toast = useToast();
  const draft = createDraft<FieldsDraft>(draftOf(props.config.fields));
  const [version, setVersion] = createSignal(props.config.schemaVersion);
  const [versions, setVersions] = createSignal(props.config.versions);
  const [changed, setChanged] = createSignal(props.config.changed);
  const [open, setOpen] = createSignal(props.field);
  const [pending, setPending] = createSignal<Pending>();
  const [showVersions, setShowVersions] = createSignal(false);
  /** What was stored before each version made here, to bring it back. */
  const before = new Map<number, FieldsDraft>();

  const fields = createMemo(() => fieldsOf(draft.value()));
  const openField = createMemo(() => fields().find((field) => field.id === open()));
  const tables = () =>
    props.base.groups.flatMap((group) => group.places.map((place) => place.name)).filter((name) => name !== props.config.name);
  const href = (field?: string) => v2Paths.config(props.base.id, props.config.id, "felder", field);

  // the open field belongs to the address: a click opens it in place, back and forward follow
  const go = (field: string | undefined, event?: MouseEvent) => {
    if (event && (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return;
    event?.preventDefault();
    if (field === open()) return;
    history.pushState(null, "", href(field));
    setOpen(field);
  };
  onMount(() => {
    const back = () => setOpen(new URLSearchParams(location.search).get("field") ?? undefined);
    window.addEventListener("popstate", back);
    onCleanup(() => window.removeEventListener("popstate", back));
  });

  const typeEntries = (pick: (type: Field["type"]) => void): MenuEntry[] =>
    FIELD_TYPE_GROUPS.map((group) => ({
      title: t().typeGroup(group.key),
      items: group.types.map((type) => ({
        label: t().type(type),
        icon: FIELD_ICONS[type],
        meta: type === "person" ? t().personTypeHint : undefined,
        onClick: () => pick(type),
      })),
    }));
  const add = (type: Field["type"]) => {
    const taken = new Set(fields().map((field) => field.name));
    let name = t().newField;
    for (let index = 2; taken.has(name); index++) name = `${t().newField} ${index}`;
    let id = "neues-feld";
    for (let index = 2; draft.value()[id] !== undefined || draft.stored()[id] !== undefined; index++) id = `neues-feld-${index}`;
    draft.set(id, newField(type, id, name, tables()));
    go(id);
  };
  const update = (next: Field) => draft.set(next.id, next);
  const remove = async (field: Field) => {
    if (
      !(await Dialog.confirm({
        title: t().deleteFieldQuestion({ name: field.name }),
        description: t().deleteFieldDetail,
        confirm: t().deleteField,
      }))
    )
      return;
    draft.set(field.id, undefined);
    go(undefined);
  };
  const move = (id: string, to: string | undefined) => {
    if (!to || id === to) return;
    const now = fields().map((field) => field.id);
    const next = now.filter((entry) => entry !== id);
    next.splice(next.indexOf(to) + (now.indexOf(to) > now.indexOf(id) ? 1 : 0), 0, id);
    draft.set(ORDER, next);
  };
  const sortable = dnd.create<string, string, null>({ onDrop: ({ active, over }) => move(active.id, over?.id) });
  onCleanup(() => sortable.destroy());

  const restoreTo = (made: number) => {
    const stored = before.get(made);
    if (!stored) return;
    draft.saved(stored, draft.value());
    setVersion(made - 1);
    setVersions((list) => list.filter((entry) => entry.version < made));
    before.delete(made);
  };
  const onSave = (value: FieldsDraft) => {
    const changes = changesOf(draft.stored(), value);
    if (changes.length === 0) return value;
    const retype = changes.find((change) => change.kind === "type");
    const dryRun = retype?.kind === "type" ? dryRunFixture(props.config.id, retype.before, retype.after) : ({ kind: "none" } as const);
    return new Promise<FieldsDraft | false>((resolve) => setPending({ changes, dryRun, resolve }));
  };
  const settle = (result: FieldsDraft | false) => {
    pending()?.resolve(result);
    setPending(undefined);
  };
  const change = () => {
    const value = draft.value();
    const made = version() + 1;
    before.set(made, draft.stored());
    const first = pending()?.changes[0];
    const words: SchemaVersion["words"] =
      first?.kind === "type"
        ? ["", first.before.name, t().isNow({ type: t().type(first.after.type) })]
        : first?.kind === "add"
          ? [`${t().newField} `, first.after.name, ""]
          : first?.kind === "remove"
            ? [`${t().deleteField} `, first.before.name, ""]
            : first && first.kind !== "order"
              ? ["", first.after.name, ""]
              : [t().reorders, "", ""];
    setVersion(made);
    setVersions((list) => [
      {
        version: made,
        by: props.person,
        words,
        at: t().todayAt({ time: new Date().toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" }) }),
        backup: true,
      },
      ...list,
    ]);
    setChanged({ at: new Date().toLocaleDateString(locale(), { day: "2-digit", month: "2-digit" }), by: props.person.name });
    settle(value);
    toast(t().versionSaved({ version: made }), { status: "ok", undo: () => restoreTo(made) });
  };
  const addInstead = () => {
    const retype = pending()?.changes.find((change) => change.kind === "type");
    settle(false);
    if (retype?.kind !== "type") return;
    // the field keeps its type; the new type gets a field of its own
    draft.set(retype.before.id, retype.before);
    add(retype.after.type);
  };
  const restore = async (made: number) => {
    if (!(await Dialog.confirm({ title: t().restoreQuestion({ version: made }), description: t().restoreDetail, confirm: t().restore })))
      return;
    restoreTo(made);
    setShowVersions(false);
  };

  return (
    <ConfigFrame
      base={props.base}
      table={{
        id: props.config.id,
        name: props.config.name,
        schemaVersion: version(),
        changed: changed(),
        records: props.config.records,
        finalised: props.config.finalised,
        size: props.config.size,
        fields: fields().length,
        rules: props.config.rules,
      }}
      tab="felder"
      open={openField() !== undefined}
      primary={{ label: t().field, icon: "plus", items: typeEntries(add) }}
      actions={
        <>
          <Button icon="history" onClick={() => setShowVersions(true)}>
            {t().versions}
          </Button>
          <Menu variant="primary" icon="plus" items={typeEntries(add)}>
            {t().field}
          </Menu>
        </>
      }
      after={<UnsavedBar draft={draft} onSave={onSave} saveLabel={t().preview} />}
    >
      <div class="gv-tset" data-open={openField() ? "" : undefined}>
        <div class="gv-content">
          <ul class="gv-flist" aria-label={t().fields}>
            <For each={fields()}>
              {(field) => (
                <li
                  class="gv-r"
                  data-on={field.id === open() ? "" : undefined}
                  data-sys={field.type === "sequence" ? "" : undefined}
                  data-over={sortable.overId() === field.id && sortable.activeId() !== field.id ? "" : undefined}
                  ref={(element) => {
                    sortable.droppable(element, () => ({ id: field.id, meta: field.id }));
                    sortable.draggable(element, () => ({
                      id: field.id,
                      meta: field.id,
                      keyboard: true,
                      focusable: false,
                      handleSelector: ".gv-grip",
                      touchAction: "none",
                    }));
                  }}
                >
                  <span class="gv-grip" role="button" tabindex="0" aria-label={t().moveField({ name: field.name })}>
                    <Icon name="grip-vertical" />
                  </span>
                  <a
                    class="gv-r-open"
                    href={href(field.id)}
                    aria-current={field.id === open() ? "true" : undefined}
                    onClick={(event) => go(field.id, event)}
                  >
                    <span class="gv-mark gv-m24 gv-m28-phone">
                      <Icon name={FIELD_ICONS[field.type]} />
                    </span>
                    <span class="gv-r-main">
                      <span class="gv-nm">{field.name}</span>
                      <span class="gv-ty">
                        <WordsText words={describeField(field, t())} />
                      </span>
                    </span>
                    <span class="gv-flags">
                      <Show when={field.required}>
                        <span class="gv-badge">{t().required}</span>
                      </Show>
                    </span>
                    <Icon name="chevron-right" />
                  </a>
                </li>
              )}
            </For>
          </ul>
        </div>
        <Show when={openField()}>
          {(field) => (
            <FieldEditor
              field={field()}
              tables={tables()}
              examples={FORMULA_EXAMPLES}
              onChange={update}
              types={typeEntries}
              onChangeType={(type) => update(retyped(field(), type, tables()))}
              onDelete={() => void remove(field())}
              closeHref={href()}
              onClose={(event) => go(undefined, event)}
            />
          )}
        </Show>
      </div>
      <Show when={pending()}>
        {(state) => (
          <SchemaChangeDialog
            open
            table={{
              name: props.config.name,
              recordName: props.config.recordName,
              records: props.config.records,
              schemaVersion: version(),
            }}
            base={props.base.name}
            backupDays={BACKUP_DAYS}
            changes={state().changes}
            dryRun={state().dryRun}
            recordHref={(id) => v2Paths.record(props.base.id, props.config.id, id)}
            onChange={change}
            onAddInstead={addInstead}
            onCancel={() => settle(false)}
          />
        )}
      </Show>
      <VersionsDialog
        open={showVersions()}
        onOpenChange={setShowVersions}
        table={props.config.name}
        versions={versions()}
        onRestore={(made) => void restore(made)}
      />
    </ConfigFrame>
  );
}
