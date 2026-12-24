import { Link, type LinkNavigateEvent } from "@k2b/ssr/nav";
import { For, type JSX, Show } from "solid-js";
import type { V2Words } from "../messages";

/** A setting of the editor: its label on the left, its control (a v2 control made by the screen) on the right. */
export type EditorRow = { label: string; control: JSX.Element };

export type FieldEditorViewProps = {
  t: V2Words;
  name: string;
  icon: string;
  /** The field's deeds ("Typ ändern", "Feld löschen") and its close ×, made by the screen. */
  actions: JSX.Element;
  closeHref: string;
  onClose: (navigation: LinkNavigateEvent) => void;
  rows: EditorRow[];
  /** A list's columns, with the open one marked. */
  columns?: {
    entries: { id: string; name: string; type: string }[];
    open?: string;
    onOpen: (id: string) => void;
    add: JSX.Element;
  };
  /** The open computed column of a list: its settings and the example with real rows. */
  column?: { name: string; rows: EditorRow[]; examples: { a: string; b: string; exact: string; rounded: string }[] };
};

/** The colours of a field's choices: one line per choice, each its chip and the button that opens the palette. */
export const ChoiceColors = (props: { children: JSX.Element }) => <div class="gv-ef-colors">{props.children}</div>;
export const ChoiceColor = (props: { children: JSX.Element }) => <div class="gv-ef-color">{props.children}</div>;

const Row = (props: EditorRow) => (
  <div class="gv-ef">
    <span class="gv-ef-l" aria-hidden="true">
      {props.label}
    </span>
    {props.control}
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
      <Link class="gv-back" href={props.closeHref} onNavigate={(navigation) => props.onClose(navigation)}>
        <i class="ti ti-chevron-left" aria-hidden="true" />
        {props.t.fields}
      </Link>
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
                        <i class="ti ti-grip-vertical" aria-hidden="true" />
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
