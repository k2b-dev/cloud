import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { noteTouch } from "../internal/last-touch";
import { showPopover } from "../internal/top-layer";
import { useLocale } from "../intl/locale";
import { Button } from "./button";
import type { Column } from "./content";
import { Icon } from "./marks";
import { checkTableScale, createTableDraft, validTableNumber } from "./table-draft";
import { type Cell, described, type Editing, type Field, hasEditor } from "./table-edit-field";
import { useEditMessages } from "./table-edit-messages";
import { tipText } from "./tips";

type Live = typeof import("./table-edit-live").TableEditLayer;

/** A static table never asks for the editing layer, the list or the calendar. */
let live: Promise<Live> | undefined;
const load = () =>
  (live ??= import("./table-edit-live").then(
    ({ TableEditLayer }) => TableEditLayer,
    (error: unknown) => {
      live = undefined;
      throw error;
    },
  ));

/** One draft and one overlay for both presentations. The row ID, never a DOM position, owns the edit. */
export function createTableEditing<T>(options: Editing<T>) {
  const locale = useLocale();
  const t = useEditMessages();
  const fields = createMemo(() => {
    const schema = options.schema();
    const editable = schema.filter(hasEditor);
    if (editable.length) {
      const ids = new Set<string>();
      for (const column of schema) {
        if (hasEditor(column)) {
          if (!options.keyed() || !column.id || column.readOnlyReason !== undefined)
            throw new TypeError("An editable Table needs rowKey, a stable column id and no column-wide readOnlyReason.");
          if (column.editor.input === "number") checkTableScale(column.editor.scale);
        }
        if (!column.id) continue;
        if (ids.has(column.id)) throw new TypeError("An editable Table needs unique column ids.");
        ids.add(column.id);
      }
    }
    return editable;
  });
  const fieldOf = (id: string) => fields().find((field) => field.id === id);
  const draft = createTableDraft({
    row: options.row,
    editor: (id) => fieldOf(id)?.editor,
    columnReason: (id) => {
      const column = options.schema().find((item) => item.id === id);
      return column && (column.readOnlyReason ?? t().readOnly);
    },
    readOnlyReason: options.readOnlyReason,
    locale,
    messages: t,
  });
  const fieldReason = (row: T, field?: Field<T>) => {
    const editor = field?.editor;
    const reason = editor?.readOnlyReason?.(row);
    if (reason !== undefined) return reason;
    if (editor?.input === "number" && !validTableNumber(editor.value(row), editor.scale, editor.nullable)) return t().invalidStoredNumber;
  };
  const allowed = (row: T, field: Field<T>) => options.readOnlyReason(row) === undefined && fieldReason(row, field) === undefined;
  const open = (cell: Cell) => draft.open(cell.rowId, cell.columnId);
  // The draft treats any string as a lock, even when the explanation is blank.
  const lockText = (reason?: string) => (reason === undefined ? undefined : reason.trim() || t().readOnly);
  function Lock(props: { reason: string }) {
    return (
      <span class="k2-cell-lock">
        <Button variant="ghost" icon="lock" label={t().readOnly} disabled reason={props.reason} />
      </span>
    );
  }

  function CellAction(props: { row: T; rowId: string; column: Column<T>; first: boolean }) {
    const field = () => (hasEditor(props.column) ? props.column : undefined);
    const reason = () => {
      const row = options.readOnlyReason(props.row);
      return row === undefined ? fieldReason(props.row, field()) : props.first ? row : undefined;
    };
    return (
      <Show
        when={lockText(reason())}
        fallback={
          <Show when={options.readOnlyReason(props.row) === undefined && field()}>
            {(column) => {
              const begin = () => open({ rowId: props.rowId, columnId: column().id });
              return (
                <button
                  type="button"
                  class="k2-cell-edit"
                  disabled={!draft.canLeave()}
                  data-k2-tip={tipText(t().hint)}
                  aria-description={t().hint}
                  aria-keyshortcuts="F2"
                  aria-label={`${t().edit({ field: column().title })}, ${described(column().editor, props.row, locale(), t())}`}
                  onDblClick={begin}
                  onKeyDown={(event) => {
                    if (event.key === "F2") {
                      event.preventDefault();
                      begin();
                    }
                  }}
                  onClick={(event) => {
                    if (
                      !event.detail ||
                      event.target !== event.currentTarget ||
                      (event instanceof PointerEvent && event.pointerType === "touch")
                    )
                      begin();
                  }}
                >
                  <Icon name="pencil" />
                </button>
              );
            }}
          </Show>
        }
      >
        {(why) => <Lock reason={why()} />}
      </Show>
    );
  }

  function PhoneAction(props: { row: T; rowId: string }) {
    const first = () =>
      options
        .columns()
        .filter(hasEditor)
        .find((field) => allowed(props.row, field));
    const reason = () => options.readOnlyReason(props.row) ?? fieldReason(props.row, fields()[0]);
    return (
      <Show when={first()} fallback={<Show when={lockText(reason())}>{(why) => <Lock reason={why()} />}</Show>}>
        {(field) => (
          <span class="k2-row-edit">
            <Button
              variant="ghost"
              label={t().row}
              icon="pencil"
              disabled={!draft.canLeave()}
              onClick={() => open({ rowId: props.rowId, columnId: field().id })}
            />
          </span>
        )}
      </Show>
    );
  }

  const [component, setComponent] = createSignal<Live>();
  const [failed, setFailed] = createSignal(false);
  let attached = true;
  // the list of a select cell opens with the press that starts the edit, and asks whether a finger did it
  onMount(noteTouch);
  onCleanup(() => {
    attached = false;
  });
  function prepare() {
    setFailed(false);
    load().then(
      (editor) => {
        if (attached) setComponent(() => editor);
      },
      () => {
        if (attached) setFailed(true);
      },
    );
  }
  createEffect(() => {
    if (fields().length && !component()) prepare();
  });

  // An early press can precede the chunk. Escape and a change of focus cancel the pending edit.
  function Waiting() {
    let box!: HTMLDivElement;
    let opener: Element | null;
    const cancel = () => {
      draft.discard();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
    onMount(() => {
      opener = document.activeElement;
      showPopover(box);
      const escape = (event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        cancel();
      };
      const outside = (event: Event) => {
        if (!(event.target instanceof Node && box.contains(event.target))) draft.discard();
      };
      document.addEventListener("keydown", escape, true);
      document.addEventListener("pointerdown", outside, true);
      document.addEventListener("focusin", outside, true);
      onCleanup(() => {
        document.removeEventListener("keydown", escape, true);
        document.removeEventListener("pointerdown", outside, true);
        document.removeEventListener("focusin", outside, true);
      });
    });
    // The next Tab from the pencil would land on another cell and dismiss the error.
    createEffect(() => {
      if (failed()) box.querySelector("button")?.focus({ preventScroll: true });
    });
    return (
      <div ref={box} class="k2-edit-wait" role="status" popover="manual" tabIndex={-1}>
        <Show when={failed()} fallback={t().loading}>
          {t().failed}
          <Button
            variant="text"
            onClick={() => {
              box.focus({ preventScroll: true });
              prepare();
            }}
          >
            {t().retry}
          </Button>
        </Show>
        <Button icon="x" label={t().discard} variant="ghost" onClick={cancel} />
      </div>
    );
  }
  function Layer() {
    return (
      <Show keyed when={draft.active()}>
        {(cell) => {
          const field = fieldOf(cell.columnId);
          return (
            field && (
              <Show keyed when={component()} fallback={<Waiting />}>
                {(Editor) => <Editor<T> cell={cell} field={field} draft={draft} options={options} fieldOf={fieldOf} allowed={allowed} />}
              </Show>
            )
          );
        }}
      </Show>
    );
  }
  const hasAction = (row: T) => fields().length > 0 || options.readOnlyReason(row) !== undefined;
  const keep = () => {
    const cell = draft.active();
    return cell && `row:${cell.rowId}`;
  };
  return { hasAction, keep, CellAction, PhoneAction, lockText, Lock, Layer };
}
