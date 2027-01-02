import { protectUnsavedInput } from "@k2b/ssr/nav";
import { isComposingKey } from "@k2b/stdlib/browser";
import { createEffect, createSignal, createUniqueId, For, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import { showPopover } from "../internal/top-layer";

import { useLocale } from "../intl/locale";
import { setLayerOrigin } from "./behavior/layer-origin";
import { usePopover } from "./behavior/popover";
import { focusSoon } from "./behavior/virtual";
import { Button } from "./button";

import { FieldContext, Input } from "./controls";
import { DatePicker } from "./date-picker";
import { Icon } from "./marks";
import { SelectLive } from "./select-live";
import type { createTableDraft } from "./table-draft";
import { type Cell, dateText, described, type Editing, type Field, hasEditor } from "./table-edit-field";
import { useEditMessages } from "./table-edit-messages";
import { watchCell } from "./table-edit-position";

function DateField(props: { label: string; value: string; clearable?: boolean; change: (value: string) => void; disabled: boolean }) {
  const locale = useLocale();
  const t = useEditMessages();
  const [open, setOpen] = createSignal(false);
  const popover = usePopover(() => ({ open: open(), onOpenChange: setOpen, disabled: props.disabled }));
  const display = () => (props.clearable && !props.value ? t().empty : dateText(props.value, locale()));
  let trigger: HTMLElement | undefined;
  const pick = (key: string) => {
    props.change(key);
    setOpen(false);
    trigger?.focus({ preventScroll: true });
  };
  onMount(() => {
    trigger?.focus({ preventScroll: true });
    setOpen(true);
  });
  return (
    <>
      <popover.Trigger
        ref={(element: HTMLElement) => {
          trigger = element;
        }}
        class="k2-cell-date"
        aria-label={`${props.label}, ${display()}`}
        disabled={props.disabled}
      >
        <span>{display()}</span>
        <Icon name="calendar" />
      </popover.Trigger>
      <popover.Popup
        class="k2-pop k2-dpop"
        data-k2-part="Popover"
        side="bottom"
        align="start"
        sideOffset={4}
        collisionPadding={8}
        initialFocus='.k2-cal-day[tabindex="0"]'
      >
        <DatePicker
          value={props.value}
          label={props.label}
          onPick={pick}
          onClear={props.clearable && props.value ? () => pick("") : undefined}
        />
      </popover.Popup>
    </>
  );
}

export function TableEditLayer<T>(props: {
  cell: Cell;
  field: Field<T>;
  options: Editing<T>;
  draft: ReturnType<typeof createTableDraft<T>>;
  fieldOf: (id: string) => Field<T> | undefined;
  allowed: (row: T, field: Field<T>) => boolean;
}) {
  const { options, draft, fieldOf, allowed } = props;
  const t = useEditMessages();
  const locale = useLocale();
  const visible = (phone: boolean) => {
    const columns = options.columns();
    if (phone) return columns.filter(hasEditor);
    const table = options.element(props.cell.rowId, false)?.closest("table");
    const heads = table?.querySelectorAll<HTMLElement>("thead th[data-edit-column]");
    const shown = new Set(
      Array.from(heads ?? [])
        .filter((head) => head.getClientRects().length)
        .map((head) => head.dataset.editColumn),
    );
    return columns.filter(hasEditor).filter((field) => shown.has(field.id));
  };
  const locate = (cell: Cell) => {
    const phone = options.phone();
    const row = options.element(cell.rowId, phone);
    if (!row?.isConnected) return;
    const target = phone ? row : row.querySelector<HTMLElement>(`td[data-edit-column="${CSS.escape(cell.columnId)}"]`);
    return { row, cell: target?.getClientRects().length ? target : row, phone };
  };
  const open = (cell: Cell) => draft.open(cell.rowId, cell.columnId);
  const restore = (cell: Cell) => {
    options.reveal(cell.rowId, options.phone());
    focusSoon(() => {
      if (draft.active()) return true;
      const anchor = locate(cell);
      if (!anchor) return false;
      const target =
        anchor.cell.querySelector<HTMLElement>(".k2-cell-edit,.k2-row-edit button,.k2-cell-lock button") ??
        anchor.row.querySelector<HTMLElement>(".k2-cell-lock button,.k2-cell-edit,.k2-row-open");
      if (!target) return false;
      target.focus({ preventScroll: true });
      anchor.cell.scrollIntoView({ block: "nearest", inline: "nearest" });
      return true;
    });
  };
  const next = (cell: Cell, step: number) => {
    const ids = options.rowIds();
    const columns = visible(options.phone());
    const row = ids.indexOf(cell.rowId);
    const column = columns.findIndex((field) => field.id === cell.columnId);
    if (row < 0 || column < 0) return;
    for (let i = row * columns.length + column + step; i >= 0 && i < ids.length * columns.length; i += step) {
      const rowId = ids[Math.floor(i / columns.length)]!;
      const field = columns[i % columns.length]!;
      const current = options.row(rowId);
      if (current !== undefined && allowed(current, field)) return { rowId, columnId: field.id };
    }
  };

  const [phone, setPhone] = createSignal(options.phone());
  const [leaving, setLeaving] = createSignal(false);
  const [ready, setReady] = createSignal(false);
  const [copy, setCopy] = createSignal<string>();
  const errorId = createUniqueId();
  const id = createUniqueId();
  const row = () => options.row(props.cell.rowId);
  const column = () => fieldOf(props.cell.columnId) ?? props.field;
  const label = () => t().edit({ field: column().title });
  const editor = () => column().editor;
  const busy = draft.busy;
  const readonly = () => busy() || draft.readonly();
  const note = () => {
    if (busy()) return t().saving;
    const problem = draft.problem();
    if (!problem) return leaving() ? t().leave : undefined;
    if (problem.message.trim()) return problem.message;
    if (problem.kind === "blocked") return t().readOnly;
    return problem.kind === "conflict" ? t().conflict : t().notSaved;
  };
  const canSave = () => !readonly() && draft.problem()?.kind !== "invalid";
  let layer!: HTMLDivElement;
  let input: HTMLInputElement | HTMLTextAreaElement | undefined;
  let place: (() => void) | undefined;
  const focus = (select = false) => {
    const field = input ?? layer.querySelector<HTMLElement>(".k2-cell-control button:enabled") ?? layer;
    field.focus({ preventScroll: true });
    if (select) input?.select();
  };
  const close = () => {
    if (busy()) return;
    draft.discard();
    restore(props.cell);
  };
  const change = (value: string) => {
    setLeaving(false);
    draft.change(value);
  };
  const save = async (direction = 0) => {
    if (!canSave()) return;
    setLeaving(false);
    if (!(await draft.save())) {
      if (layer.isConnected) focus();
      return;
    }
    // Saving can reorder the rows. A resize, permission change or fold can also remove the
    // next field while the response is pending. Only travel through the confirmed view.
    const after = direction ? next(props.cell, direction) : undefined;
    if (after && open(after)) return;
    restore(props.cell);
  };
  const leave = () => {
    if (busy()) return false;
    if (draft.canLeave()) {
      draft.discard();
      return true;
    }
    setLeaving(true);
    focus();
    return false;
  };
  const tab = (event: KeyboardEvent) => {
    if (event.key !== "Tab" || isComposingKey(event) || event.defaultPrevented || draft.readonly()) return;
    if (!(event.target instanceof Element) || !event.target.closest(".k2-cell-control")) return;
    event.preventDefault();
    event.stopPropagation();
    void save(event.shiftKey ? -1 : 1);
  };
  const key = (event: KeyboardEvent) => {
    if (isComposingKey(event) || event.defaultPrevented || !(event.target instanceof Element)) return;
    if (event.target.closest("[popover]") !== layer || layer.querySelector('[aria-expanded="true"]')) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (!event.target.closest(".k2-cell-control") || draft.readonly()) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      void save();
    }
  };
  const choose = (field: Field<T>) => {
    if (props.cell.columnId === field.id) return focus();
    if (leave()) open({ rowId: props.cell.rowId, columnId: field.id });
  };
  const copyDraft = async () => {
    try {
      await navigator.clipboard.writeText(draft.raw());
      setCopy(t().copied);
    } catch {
      setCopy(t().copyFailed);
      focus(true);
    }
  };
  const onOutside = (event: Event) => {
    if (!layer.isConnected || !(event.target instanceof Node) || layer.contains(event.target)) return;
    if (leave()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  // Back, Forward and a page swap wait for the draft the way a press outside does.
  protectUnsavedInput({ dirty: () => draft.dirty() || busy(), confirm: leave });
  const locateCell = () => locate(props.cell);
  onMount(() => {
    options.reveal(props.cell.rowId, options.phone());
    setLayerOrigin(layer, () => locateCell()?.row);
    showPopover(layer);
    const anchor = locateCell();
    anchor?.cell.scrollIntoView({ block: "nearest", inline: "nearest" });
    place = watchCell(layer, locateCell, setPhone);
    setReady(true);
    // Input attaches its native control with the live contents of the top layer. The calendar
    // and the list manage their own initial focus on the selected item.
    queueMicrotask(() => {
      if (!layer.isConnected) return;
      if (input) focus(true);
      place?.();
    });
    // Tab belongs to the table even when its select or calendar has moved focus into the popup.
    layer.addEventListener("keydown", tab, true);
    layer.addEventListener("keydown", key);
    for (const event of ["pointerdown", "click", "focusin"]) document.addEventListener(event, onOutside, true);
    onCleanup(() => {
      layer.removeEventListener("keydown", tab, true);
      layer.removeEventListener("keydown", key);
      for (const event of ["pointerdown", "click", "focusin"]) document.removeEventListener(event, onOutside, true);
    });
  });
  createEffect(() => {
    if (input) input.readOnly = readonly();
    if (draft.readonly() && document.activeElement === document.body) focus();
    draft.raw();
    note();
    copy();
    place?.();
  });
  createEffect(() => {
    options.columns();
    options.rowIds();
    place?.();
  });
  const text = () => editor().input === "text";
  const value = () => {
    const field = editor();
    return field.input === "number" ? field.unit : undefined;
  };
  const select = () => {
    const field = editor();
    return field.input === "select" ? field : undefined;
  };
  const date = () => {
    const field = editor();
    return field.input === "date" ? field : undefined;
  };
  const current = () => {
    const now = draft.current();
    return now !== undefined ? described(editor(), now, locale(), t()) : undefined;
  };
  const context = {
    control: id,
    required: false,
    group: () => {},
    named: () => {},
    get invalid() {
      return !!draft.problem();
    },
    get described() {
      return note() ? errorId : undefined;
    },
  };
  return (
    <div
      ref={layer}
      class="k2-table-edit"
      popover="manual"
      role="group"
      tabindex={-1}
      aria-label={label()}
      data-phone={phone() ? "" : undefined}
    >
      <Show when={phone()}>
        <div class="k2-cell-fields" role="group" aria-label={t().fields}>
          <For
            each={options
              .columns()
              .filter(hasEditor)
              .filter((field) => {
                const current = row();
                return field.id === props.cell.columnId || (current !== undefined && allowed(current, field));
              })}
          >
            {(field) => (
              <Button variant="ghost" pressed={props.cell.columnId === field.id} disabled={busy()} onClick={() => choose(field)}>
                {field.title}
              </Button>
            )}
          </For>
        </div>
      </Show>
      <div
        class="k2-cell-editor"
        data-text={text() ? "" : undefined}
        data-problem={draft.problem() ? "" : undefined}
        aria-busy={busy() ? "true" : undefined}
      >
        <div class="k2-cell-control">
          <Show when={ready()}>
            <FieldContext.Provider value={context}>
              <Switch
                fallback={
                  <Input
                    label={label()}
                    multiline={text()}
                    rows={1}
                    inputMode={text() ? "text" : "decimal"}
                    autocomplete="off"
                    value={draft.raw()}
                    onInput={change}
                    ref={(element) => {
                      input = element;
                      element.readOnly = readonly();
                    }}
                  />
                }
              >
                <Match when={select()}>
                  {(field) => (
                    <SelectLive
                      field={context}
                      focus
                      select={{ label: label(), options: field().options, value: draft.raw(), onChange: change, disabled: readonly() }}
                    />
                  )}
                </Match>
                <Match when={date()}>
                  {(field) => (
                    <DateField label={label()} value={draft.raw()} clearable={field().clearable} change={change} disabled={readonly()} />
                  )}
                </Match>
              </Switch>
            </FieldContext.Provider>
          </Show>
        </div>
        <Show when={value()}>{(unit) => <span class="k2-cell-unit">{unit()}</span>}</Show>
        <div class="k2-cell-actions">
          <Button icon="x" label={t().discard} variant="ghost" disabled={busy()} onClick={close} />
          <Button icon="check" label={t().save} variant="ghost" disabled={!canSave()} onClick={() => void save()} />
        </div>
      </div>
      <Show when={note()}>
        <div class="k2-cell-note" id={errorId} role={draft.problem() ? "alert" : "status"}>
          <Icon name={draft.problem() ? "alert-circle" : "info-circle"} />
          <span>
            {note()}
            <Show when={current()}>{(value) => <> {t().current({ value: value() })}</>}</Show> {copy()}
          </span>
          <Show when={draft.readonly()}>
            <Button variant="text" onClick={() => void copyDraft()}>
              {t().copy}
            </Button>
            <Button variant="text" onClick={close}>
              {t().discard}
            </Button>
          </Show>
          <Show when={draft.problem()?.kind === "retry"}>
            <Button variant="text" onClick={() => void save()}>
              {t().retry}
            </Button>
          </Show>
          <Show when={leaving() && !busy() && !draft.problem()}>
            <Button variant="text" onClick={() => void save()}>
              {t().save}
            </Button>
            <Button variant="text" onClick={close}>
              {t().discard}
            </Button>
          </Show>
        </div>
      </Show>
    </div>
  );
}
