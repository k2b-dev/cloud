import { For, type JSX, Show } from "solid-js";
import type { V2Words } from "../messages";

/** A setting of the editor: its label on the left, its control (a v2 control made by the screen) on the right. */
/** A row of the editor: its label and its control, or (read only, `text`) its value as words the label names. */
export type EditorRow = { label: string; control: JSX.Element; text?: boolean };

export type FieldEditorViewProps = {
  t: V2Words;
  name: string;
  icon: string;
  /** The field's deeds ("Typ ändern", "Feld löschen") and its close ×, made by the screen. */
  actions: JSX.Element;
  closeHref: string;
  onClose: (event: MouseEvent) => void;
  rows: EditorRow[];
  /** A list's columns, with the open one marked. */
  columns?: {
    entries: { id: string; name: string; type: string }[];
    open?: string;
    onOpen: (id: string) => void;
    add: JSX.Element;
    /** Read only: the columns keep their places without a grip. */
    readOnly?: boolean;
  };
  /** The open computed column of a list: its settings and the example with real rows. */
  column?: { name: string; rows: EditorRow[]; examples: { a: string; b: string; exact: string; rounded: string }[] };
};

const Row = (props: EditorRow) => (
  <div class="gv-ef">
    {/* a control names itself; a value as text is named by the label */}
    <span class="gv-ef-l" aria-hidden={props.text ? undefined : "true"}>
      {props.label}
    </span>
    {props.text ? <span class="gv-ef-v">{props.control}</span> : props.control}
  </div>
);

/**
 * The editor of one field beside the list of fields (mockup part 4 A, the open list "Positionen"; part 4 F on the
 * phone): the field's mark and name with its deeds, its settings as label and control, for a list its columns, and
 * the open computed column with an example. A drawing placed inside the screen's `Canvas`.
 */
export default function FieldEditorView(props: FieldEditorViewProps) {
  return (
    <aside class="gv-editor" aria-label={props.name}>
      <a class="gv-back" href={props.closeHref} onClick={(event) => props.onClose(event)}>
        <i class="ti ti-chevron-left" aria-hidden="true" />
        {props.t.fields}
      </a>
      <h2>
        <span class="gv-mark gv-m28">
          <i class={`ti ti-${props.icon}`} aria-hidden="true" />
        </span>
        <span class="gv-editor-nm">{props.name}</span>
        <span class="gv-editor-acts">{props.actions}</span>
      </h2>
      <div class="gv-ef-first">
        <For each={props.rows}>{(row) => <Row {...row} />}</For>
      </div>
      <Show when={props.columns}>
        {(columns) => (
          <section class="gv-esec" aria-label={props.t.columnsTitle}>
            <h3>
              {props.t.columnsTitle}
              <em>{columns().entries.length}</em>
              <span class="gv-esec-act">{columns().add}</span>
            </h3>
            <table class="gv-subtbl">
              <tbody>
                <For each={columns().entries}>
                  {(entry) => (
                    <tr data-on={entry.id === columns().open ? "" : undefined}>
                      <td>
                        <Show when={!columns().readOnly}>
                          <i class="ti ti-grip-vertical" aria-hidden="true" />
                        </Show>
                      </td>
                      <td>
                        <button
                          type="button"
                          class="gv-subtbl-open"
                          aria-pressed={entry.id === columns().open}
                          onClick={() => columns().onOpen(entry.id)}
                        >
                          {entry.name}
                        </button>
                      </td>
                      <td class="gv-ty">{entry.type}</td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </section>
        )}
      </Show>
      <Show when={props.column}>
        {(column) => (
          <section class="gv-esec" aria-label={props.t.columnNamed({ name: column().name })}>
            <h3>{props.t.columnNamed({ name: column().name })}</h3>
            <For each={column().rows}>{(row) => <Row {...row} />}</For>
            <Show when={column().examples.length > 0}>
              <p class="gv-example">
                <For each={column().examples}>
                  {(example, index) => (
                    <>
                      <Show when={index() > 0}>
                        <br />
                      </Show>
                      {example.a} × {example.b} = {example.exact} → <b>{example.rounded}</b>
                    </>
                  )}
                </For>
              </p>
            </Show>
          </section>
        )}
      </Show>
    </aside>
  );
}
