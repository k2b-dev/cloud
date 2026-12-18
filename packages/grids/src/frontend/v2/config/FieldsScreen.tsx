import { dnd } from "@k2b/stdlib/solid";
import { Button, Canvas, createDraft, Dialog, Menu, type MenuEntry, Pane, UnsavedBar, useLocale, useToast } from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import GridsV2Frame from "../_frame/GridsV2Frame";
import { basesApi } from "../bases/api";
import { frameBase } from "../bases/frame-base";
import { basesMessages } from "../bases/messages";
import { FIELD_ICONS } from "../describe";
import { v2Messages } from "../messages";
import { type Base, type DryRun, FIELD_TYPE_GROUPS, type Field, type TableConfig } from "../model";
import { v2Paths } from "../paths";
import ConfigHead from "./ConfigHead";
import FieldEditor from "./FieldEditor";
import FieldList from "./FieldList";
import { apiFieldsStore, type FieldsStore } from "./fields-store";
import SchemaChangeDialog from "./SchemaChangeDialog";
import { changesOf, draftOf, type FieldChange, type FieldsDraft, fieldsOf, newField, ORDER, retyped } from "./schema-change";
import VersionsDialog from "./VersionsDialog";
import { configOnPhone } from "./wide-note";

export type FieldsScreenProps = {
  base: Base;
  config: TableConfig;
  /** The field whose editor is open, from the address (`?field=`). */
  field?: string;
  /** Where the screen checks and saves a change; the base's API unless the browser harness gives fixtures. */
  store?: FieldsStore;
  liveCursor?: string;
};

type Pending = {
  value: FieldsDraft;
  version: number;
  changes: FieldChange[];
  dryRun: DryRun;
  resolve: (stored: FieldsDraft | false) => void;
};

/**
 * The tab "Felder" of a table's configuration, ported from cloud-dev/grids-v2-neu v19 (parts 4 A, B, F and 6): the
 * fields in their order with their type in a few words and "Pflicht", the open field's editor beside them, "+ Feld"
 * with the field types in three groups, and every change kept in one draft until "Vorschau" opens the schema change
 * dialog. Changing makes a new version with a backup; the toast and "Versionen" bring the backup back, and that
 * restore is a version of its own.
 */
export default function FieldsScreen(props: FieldsScreenProps) {
  const [base, setBase] = createSignal(props.base);
  const [config, setConfig] = createSignal(props.config);
  const locale = useLocale();
  const t = () => v2Messages.resolve([locale()]).t;
  const toast = useToast();
  const draft = createDraft<FieldsDraft>(draftOf(config().fields));
  const [version, setVersion] = createSignal(config().schemaVersion);
  const [versions, setVersions] = createSignal(config().versions);
  const [changed, setChanged] = createSignal(config().changed);
  const [open, setOpen] = createSignal(props.field);
  const [pending, setPending] = createSignal<Pending>();
  const [showVersions, setShowVersions] = createSignal(false);
  const store = props.store ?? apiFieldsStore(base().id, config().id, t, locale);
  /** A save in flight: the dialog's button cannot send the same change twice. */
  const [saving, setSaving] = createSignal(false);

  const fields = createMemo(() => fieldsOf(draft.value()));
  const openField = createMemo(() => fields().find((field) => field.id === open()));
  const tables = () =>
    base()
      .groups.flatMap((group) => group.places.map((place) => place.name))
      .filter((name) => name !== config().name);
  const href = (field?: string) => v2Paths.config(base().id, config().id, "felder", field);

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

  /** What the table is after a change or a restore: its version, versions and the last change. */
  const show = (config: TableConfig) => {
    setConfig(config);
    setVersion(config.schemaVersion);
    setVersions(config.versions);
    setChanged(config.changed);
  };
  const restoreTo = async (made: number) => {
    const restored = await store.restore(version(), made);
    if (!restored.ok)
      return void toast(restored.reason, { status: "bad", ...(restored.retry ? { retry: () => void restoreTo(made) } : {}) });
    draft.saved(draftOf(restored.config.fields), draft.value());
    show(restored.config);
  };
  // The dry run comes from the stored records before the dialog opens; a refusal keeps the draft and says why.
  const onSave = async (value: FieldsDraft) => {
    const changes = changesOf(draft.stored(), value);
    if (changes.length === 0) return value;
    const checkedVersion = version();
    const checked = await store.check(checkedVersion, fieldsOf(value), changes);
    if (value !== draft.value() || version() !== checkedVersion) {
      toast(t().checkAgain, { status: "bad" });
      return false;
    }
    if (!checked.ok) {
      toast(checked.reason, { status: "bad" });
      return false;
    }
    return new Promise<FieldsDraft | false>((resolve) =>
      setPending({ value, version: checkedVersion, changes, dryRun: checked.dryRun, resolve }),
    );
  };
  const settle = (result: FieldsDraft | false) => {
    pending()?.resolve(result);
    setPending(undefined);
  };
  const change = async () => {
    const state = pending();
    if (!state || saving()) return;
    if (state.value !== draft.value() || state.version !== version()) {
      settle(false);
      toast(t().checkAgain, { status: "bad" });
      return;
    }
    setSaving(true);
    // The dialog lets "Ändern" through with failing values only once the person chose to empty them.
    const clearFailing = state.dryRun.conversions.some((run) => run.failing > 0);
    const saved = await store.save(state.version, fieldsOf(state.value), state.changes, { clearFailing }).finally(() => setSaving(false));
    if (pending() !== state) return;
    if (!saved.ok) {
      // A busy base keeps the dialog and offers the same change again; any other refusal ends it, the draft stays.
      if (saved.retry)
        return void toast(saved.reason, {
          status: "bad",
          retry: () => {
            if (pending() === state) void change();
          },
        });
      toast(saved.reason, { status: "bad" });
      settle(false);
      return;
    }
    show(saved.config);
    settle(draftOf(saved.config.fields));
    // A new field gets its lasting id when it is saved; its editor closes rather than point to the draft's id.
    if (open() && !saved.config.fields.some((field) => field.id === open())) go(undefined);
    const made = saved.config.schemaVersion;
    // Undoing a change brings the whole base back, so it asks first, as the button in Versionen does.
    toast(t().versionSaved({ version: made }), {
      status: "ok",
      ...(saved.config.versions.some((v) => v.version === made && v.backup) ? { undo: () => void restore(made) } : {}),
    });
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
    await restoreTo(made);
    setShowVersions(false);
  };

  return (
    <GridsV2Frame
      base={base()}
      current={config().id}
      live={
        props.liveCursor === undefined
          ? undefined
          : {
              cursor: props.liveCursor,
              schemaChanges: true,
              refresh: async (signal) => {
                const [read, storedBase] = await Promise.all([
                  store.read(signal),
                  basesApi.read(base().id, { failed: t().changeFailed, needsManage: t().fieldsNeedManage }, { signal }),
                ]);
                if (!read.ok) {
                  if (read.missing) {
                    location.assign(v2Paths.base(base().id));
                    return;
                  }
                  throw new Error(read.reason);
                }
                const previous = draft.stored();
                const next = draftOf(read.config.fields);
                for (const id of Object.keys(previous)) if (!(id in next)) next[id] = undefined;
                draft.saved(next, previous);
                show(read.config);
                setBase(frameBase(storedBase, basesMessages.resolve([locale()]).t.tables, base().code));
                settle(false);
                if (open() && !fields().some((field) => field.id === open())) go(undefined);
              },
            }
      }
      // no floating "+ Feld": the phone does not set up tables (03.12.); the wide screen has it in the list's head
    >
      {/* a table is set up on a computer: on the phone one sentence stands in place of the editor */}
      <Pane
        label={t().configTitle({ table: config().name })}
        scrollKey="grids-config-felder"
        wideOnly={configOnPhone(locale(), base().id, config().id)}
      >
        <Canvas sticky label={t().configTitle({ table: config().name })}>
          <div class="gv-cfg" data-open={openField() ? "" : undefined}>
            <ConfigHead
              locale={locale()}
              base={base()}
              table={{
                id: config().id,
                name: config().name,
                schemaVersion: version(),
                changed: changed(),
                records: config().records,
                finalised: config().finalised,
                size: config().size,
                fields: fields().length,
                rules: config().rules,
              }}
              tab="felder"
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
            />
            <div class="gv-tset" data-open={openField() ? "" : undefined}>
              <div class="gv-content">
                <FieldList
                  t={t()}
                  fields={fields()}
                  open={open()}
                  href={href}
                  onOpen={(field, event) => go(field, event)}
                  over={sortable.activeId() === sortable.overId() ? undefined : (sortable.overId() ?? undefined)}
                  sortable={(element, field) => {
                    sortable.droppable(element, () => ({ id: field, meta: field }));
                    sortable.draggable(element, () => ({
                      id: field,
                      meta: field,
                      keyboard: true,
                      focusable: false,
                      handleSelector: ".gv-grip",
                      touchAction: "none",
                    }));
                  }}
                />
              </div>
              <Show when={openField()}>
                {(field) => (
                  <FieldEditor
                    field={field()}
                    fields={fields()}
                    tables={tables()}
                    examples={config().examples}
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
          </div>
        </Canvas>
        <Show when={pending()}>
          {(state) => (
            <SchemaChangeDialog
              open
              table={{
                name: config().name,
                recordName: config().recordName,
                records: config().records,
                schemaVersion: version(),
              }}
              base={base().name}
              changes={state().changes}
              busy={saving()}
              dryRun={state().dryRun}
              recordHref={(id) => v2Paths.record(base().id, config().id, id)}
              onChange={() => void change()}
              onAddInstead={addInstead}
              onCancel={() => settle(false)}
            />
          )}
        </Show>
        <VersionsDialog
          open={showVersions()}
          onOpenChange={setShowVersions}
          table={config().name}
          versions={versions()}
          onRestore={(made) => void restore(made)}
        />
        <UnsavedBar draft={draft} onSave={onSave} saveLabel={t().preview} />
      </Pane>
    </GridsV2Frame>
  );
}
