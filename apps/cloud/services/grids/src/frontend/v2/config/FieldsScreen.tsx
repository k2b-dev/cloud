import { type LinkNavigateEvent, listenPopState, navigate, swapPage } from "@k2b/ssr/nav";
import { dnd } from "@k2b/stdlib/solid";
import { Button, Canvas, createDraft, Dialog, Menu, type MenuEntry, Pane, UnsavedBar, useLocale, useToast } from "@k2b/ui/v2";
import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import GridsV2Frame from "../_frame/GridsV2Frame";
import { type BaseLink, basesApi } from "../bases/api";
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
import { changesOf, draftOf, type FieldChange, type FieldsDraft, fieldsOf, moved, newField, ORDER, retyped } from "./schema-change";
import VersionsDialog from "./VersionsDialog";
import { configOnPhone } from "./wide-note";

export type FieldsScreenProps = {
  base: Base;
  /** The bases the person may open, for the switcher (`GridsV2Frame`). */
  bases: readonly BaseLink[];
  config: TableConfig;
  /** The field whose editor is open, from the address (`?field=`). */
  field?: string;
  /** Where the screen checks and saves a change; the base's API unless the browser harness gives fixtures. */
  store?: FieldsStore;
  liveCursor?: string;
};

/** A checked change that waits for the person: exactly the draft and the version its dry run read. */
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
  /** A change in flight: the dialog holds still until the base answers. */
  const [saving, setSaving] = createSignal(false);

  const fields = createMemo(() => fieldsOf(draft.value()));
  const openField = createMemo(() => fields().find((field) => field.id === open()));
  const tables = () =>
    base()
      .groups.flatMap((group) => group.places.map((place) => place.name))
      .filter((name) => name !== config().name);
  const href = (field?: string) => v2Paths.config(base().id, config().id, "felder", field);

  // the open field belongs to the address: a click opens it in place, back and forward follow
  const go = (field: string | undefined, navigation?: LinkNavigateEvent) => {
    if (field === open()) return;
    if (navigation) navigation.push(undefined, { scroll: "manual" });
    else navigate(href(field), { scroll: "manual", viewTransition: false });
    setOpen(field);
  };
  onMount(() => {
    const back = () => setOpen(new URLSearchParams(location.search).get("field") ?? undefined);
    onCleanup(listenPopState(back));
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
  // only the draft loses it: "Verwerfen" brings it back, and the schema change dialog asks before its values go
  const remove = (field: Field) => {
    draft.set(field.id, undefined);
    go(undefined);
  };
  const move = (id: string, to: string | undefined) => {
    if (!to || id === to) return;
    const now = fields().map((field) => field.id);
    draft.set(ORDER, moved(now, id, to));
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
    draft.saved(draftOf(restored.config.fields, draft.value()), draft.value());
    show(restored.config);
  };
  // The dry run comes from the stored records before the dialog opens; a refusal keeps the draft and says why.
  const onSave = async (value: FieldsDraft) => {
    const changes = changesOf(draft.stored(), value);
    if (changes.length === 0) return value;
    const asked = version();
    const checked = await store.check(asked, fieldsOf(value), changes);
    // the answer is about the fields it was asked for: an edit or a new version since then needs a dry run of its own
    if (draft.value() !== value || version() !== asked) {
      toast(t().checkAgain, { status: "bad" });
      return false;
    }
    if (!checked.ok) {
      toast(checked.reason, { status: "bad" });
      return false;
    }
    return new Promise<FieldsDraft | false>((resolve) => setPending({ value, version: asked, changes, dryRun: checked.dryRun, resolve }));
  };
  const settle = (result: FieldsDraft | false, state = pending()) => {
    if (!state || state !== pending()) return;
    state.resolve(result);
    setPending(undefined);
  };
  const change = async () => {
    const state = pending();
    if (!state || saving()) return;
    setSaving(true);
    // The dialog lets "Ändern" through with failing values only once the person chose to empty them.
    const clearFailing = state.dryRun.conversions.some((run) => run.failing > 0);
    const saved = await store.save(state.version, fieldsOf(state.value), state.changes, { clearFailing });
    setSaving(false);
    if (!saved.ok) {
      // A busy base keeps the dialog and offers the same change again; any other refusal ends it, the draft stays.
      if (saved.retry && pending() === state)
        return void toast(saved.reason, { status: "bad", retry: () => void (pending() === state && change()) });
      toast(saved.reason, { status: "bad" });
      settle(false, state);
      return;
    }
    show(saved.config);
    const stored = draftOf(saved.config.fields, state.value);
    // the base's live read may have ended the dialog before this answer: the draft takes what is stored all the same
    if (pending() === state) settle(stored, state);
    else draft.saved(stored, state.value);
    // A new field gets its lasting id when it is saved; its editor closes rather than point to the draft's id.
    if (open() && !saved.config.fields.some((field) => field.id === open())) go(undefined);
    const made = saved.config.schemaVersion;
    // Undoing a change brings the whole base back, so it asks first, as the button in Versionen does. Without a backup
    // there is nothing to bring back.
    const backup = saved.config.versions.some((entry) => entry.version === made && entry.backup);
    toast(t().versionSaved({ version: made }), { status: "ok", ...(backup ? { undo: () => void restore(made) } : {}) });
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
      bases={props.bases}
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
                    void swapPage(v2Paths.base(base().id));
                    return;
                  }
                  throw new Error(read.reason);
                }
                const previous = draft.stored();
                draft.saved(draftOf(read.config.fields, previous), previous);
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
        <Canvas label={t().configTitle({ table: config().name })}>
          <div class="gv-cfg">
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
          </div>
        </Canvas>
        <Pane.Split>
          <Pane label={t().fields}>
            <Canvas label={t().configTitle({ table: config().name })}>
              <div class="gv-cfg gv-fields">
                <div class="gv-content">
                  <FieldList
                    t={t()}
                    fields={fields()}
                    open={open()}
                    href={href}
                    onOpen={go}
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
              </div>
            </Canvas>
          </Pane>
          <Show when={openField()}>
            {(field) => (
              <Pane label={t().field} width={{ min: 320, default: 380 }}>
                <Canvas label={t().field}>
                  <div class="gv-cfg gv-fields">
                    <FieldEditor
                      field={field()}
                      stored={config().fields.find((entry) => entry.id === field().id)}
                      fields={fields()}
                      tables={tables()}
                      examples={config().examples}
                      onChange={update}
                      types={typeEntries}
                      onChangeType={(type) => update(retyped(field(), type, tables()))}
                      onDelete={() => remove(field())}
                      closeHref={href()}
                      onClose={(navigation) => go(undefined, navigation)}
                    />
                  </div>
                </Canvas>
              </Pane>
            )}
          </Show>
        </Pane.Split>
        <Show when={pending()}>
          {(state) => (
            <SchemaChangeDialog
              open
              busy={saving()}
              table={{
                name: config().name,
                recordName: config().recordName,
                records: config().records,
                schemaVersion: state().version,
              }}
              base={base().name}
              changes={state().changes}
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
