import { isComposingKey } from "@k2b/stdlib/browser";
import { CodeField, type CodeFieldHandle, type CodeTokenProps } from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import { nameOf, type SqlToken, tokenize } from "../../../v2/sql-text";
import { FIELD_ICONS } from "../describe";
import { aliasesOf, offsetOfCaret, offsetOfPlace, type SqlFieldInfo, type SqlTableInfo, wordAt } from "./model";

/** Words SQLite reads as keywords that a console query uses; the rest of the words are names. */
const KEYWORDS = new Set(
  (
    "select from where and or not as join left right inner outer cross natural on using group by order asc desc limit offset " +
    "having distinct all union intersect except with recursive values case when then else end is null in like glob between " +
    "exists cast collate escape over partition window filter rows range preceding following current row unbounded materialized"
  ).split(" "),
);

/**
 * The kind of a token as the field colours it: a name of one of the base's tables (`tables`, in lower case) in green,
 * written plain or quoted (`"rechnungen"`); a quoted name is never a keyword.
 */
const kindOf = (token: SqlToken, next: SqlToken | undefined, tables: ReadonlySet<string>): CodeTokenProps["kind"] => {
  if (token.kind === "comment") return "comment";
  if (token.kind === "string" || token.kind === "blob") return "string";
  if (token.kind === "number") return "number";
  const name = nameOf(token);
  if (name === null) return undefined;
  if (token.kind === "word") {
    if (next?.text === "(") return "function";
    if (KEYWORDS.has(name)) return "keyword";
  }
  return tables.has(name) ? "table" : undefined;
};

/** The symbol of a column in the names offered: its field type's, as the field list shows it, or that of a column every view has. */
const iconOf = (field: SqlFieldInfo): string => {
  const kind = field.kind;
  if (kind === "id") return "key";
  if (kind === "state") return "circle-dot";
  if (kind === "stamp") return "clock";
  return FIELD_ICONS[kind === "refsum" ? "sum" : kind];
};

export type Completion = { label: string; detail: string; icon: string };

/** What the page can do with the editor: write on in it, put a name where the caret stands, and the caret at an error's place. */
export type SqlEditorHandle = {
  /** Puts the caret at the end of the query. */
  focus: () => void;
  /** Types a name at the caret or over what is selected, as if it were typed: undo takes it back. */
  insert: (word: string) => void;
  /** Puts the caret at a line and character (from 1, as the server counts them) and returns its offset in the text. */
  goTo: (line: number, column: number) => number;
};

export type SqlEditorProps = {
  text: string;
  onText: (text: string) => void;
  tables: readonly SqlTableInfo[];
  /** The place of an error to underline: its line and character, from 1. */
  problem?: { line?: number; column?: number } | null;
  label: string;
  typeOf: (field: SqlFieldInfo) => string;
  tableWord: string;
  /** The foot of the names offered: "Felder von" before a table's name, or "Tabellen und Felder", then the keys. */
  fieldsOf: string;
  names: string;
  namesKeys: string;
  onRun: () => void;
  ref?: (handle: SqlEditorHandle) => void;
};

/**
 * The console's editor (mockup cloud-dev/grids-v2-gesamt v3, sql.html `.sq-ed`): a plain `CodeField` of @k2b/ui, the
 * console's area itself from one pane edge to the other, that draws the query with its words coloured (the base's
 * tables in green), the place of an error underlined and its line's number marked. Typing a name offers the tables and
 * fields it may mean, each with its symbol, and under them whose they are and the keys. ⌘↵ or Ctrl+↵ runs the query.
 */
export default function SqlEditor(props: SqlEditorProps) {
  let field: CodeFieldHandle | undefined;
  let host: HTMLDivElement | undefined;
  // the caret as an offset in the text; until it was in the field once, a name from the side goes in at the end
  const [at, setAt] = createSignal<number | null>(null);
  // the names offered, and the table whose fields they are after "alias."
  const [choices, setChoices] = createSignal<{ start: number; items: Completion[]; table?: string } | null>(null);
  const [active, setActive] = createSignal(0);
  const tokens = createMemo(() => tokenize(props.text));
  const tableNames = createMemo(() => new Set(props.tables.map((table) => table.name.toLowerCase())));
  // the token an error points at: the one that starts at its place
  const wrong = createMemo(() => {
    const p = props.problem;
    if (!p?.line || !p.column) return null;
    const offset = offsetOfPlace(props.text, p.line, p.column);
    return tokens().find((t) => t.start === offset && t.kind !== "space") ?? null;
  });
  // the coloured words line by line: a token across lines (a block comment, a string) is cut at each line's end
  const rows = createMemo(() => {
    const out: { text: string; kind: CodeTokenProps["kind"]; mistake: boolean }[][] = [[]];
    const all = tokens();
    const bad = wrong();
    const tables = tableNames();
    let next: SqlToken | undefined;
    const kinds: CodeTokenProps["kind"][] = new Array(all.length);
    for (let i = all.length - 1; i >= 0; i--) {
      kinds[i] = kindOf(all[i]!, next, tables);
      if (all[i]!.kind !== "space") next = all[i];
    }
    all.forEach((token, i) =>
      token.text.split("\n").forEach((piece, index) => {
        if (index > 0) out.push([]);
        if (piece) out[out.length - 1]!.push({ text: piece, kind: kinds[i], mistake: bad === token });
      }),
    );
    return out;
  });

  const offer = (text: string, caretAt: number) => {
    const { start, word, qualifier } = wordAt(text, caretAt);
    if (!qualifier && word.length < 1) return setChoices(null);
    const lower = word.toLowerCase();
    const aliases = aliasesOf(text, props.tables);
    const items: Completion[] = [];
    const of = qualifier ? aliases.get(qualifier) : undefined;
    if (qualifier) {
      for (const f of of?.fields ?? [])
        if (f.name.startsWith(lower)) items.push({ label: f.name, detail: props.typeOf(f), icon: iconOf(f) });
    } else {
      for (const table of props.tables)
        if (table.name.startsWith(lower) && table.name !== lower) items.push({ label: table.name, detail: props.tableWord, icon: "table" });
      for (const table of new Set(aliases.values()))
        for (const f of table.fields)
          if (f.name.startsWith(lower) && f.name !== lower) items.push({ label: f.name, detail: props.typeOf(f), icon: iconOf(f) });
    }
    setActive(0);
    setChoices(items.length ? { start, items: items.slice(0, 8), table: of?.name } : null);
  };

  const take = (item: Completion) => {
    const open = choices();
    if (!open) return;
    setChoices(null);
    // typed by the field itself: onInput brings the new text, the caret stands after the name, and undo takes it back
    field?.replace(open.start, at() ?? props.text.length, item.label);
  };

  props.ref?.({
    focus: () => {
      field?.focus();
      field?.setSelection(props.text.length);
    },
    insert: (word) => {
      const area = at() === null ? null : host?.querySelector("textarea");
      field?.replace(area?.selectionStart ?? props.text.length, area?.selectionEnd ?? props.text.length, word);
    },
    goTo: (line, column) => {
      const offset = offsetOfPlace(props.text, line, column);
      field?.focus();
      field?.setSelection(offset);
      return offset;
    },
  });

  return (
    <div class="sq-ed" data-port="" ref={host}>
      <CodeField
        value={props.text}
        label={props.label}
        rows={8}
        markedLine={props.problem?.line}
        plain
        ref={(handle) => {
          field = handle;
        }}
        onInput={(next, caretAt, input) => {
          const grew = next.length > props.text.length;
          props.onText(next);
          setAt(caretAt);
          // a character an input method still composes asks for nothing yet; typing a name's letters asks for names
          if (!input.composing && grew && /[A-Za-z0-9_.]$/.test(next.slice(0, caretAt))) offer(next, caretAt);
          else setChoices(null);
        }}
        onCaret={(place) => {
          const offset = offsetOfCaret(props.text, place);
          setAt(offset);
          // the caret left the word being completed (a click, an arrow): its names go away
          const open = choices();
          if (open && (offset < open.start || !/^[A-Za-z0-9_]*$/.test(props.text.slice(open.start, offset)))) setChoices(null);
        }}
        onKeyDown={(event) => {
          // the Enter that confirms an input method's characters is no key of the editor
          if (isComposingKey(event)) return;
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            setChoices(null);
            props.onRun();
            return;
          }
          const open = choices();
          if (!open) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setActive((active() + (event.key === "ArrowDown" ? 1 : open.items.length - 1)) % open.items.length);
          } else if (event.key === "Enter" || event.key === "Tab") {
            event.preventDefault();
            const item = open.items[active()];
            if (item) take(item);
          } else if (event.key === "Escape") {
            event.preventDefault();
            setChoices(null);
          }
        }}
        popup={
          choices()
            ? {
                at: choices()!.start,
                active: `sq-name-${active()}`,
                foot: (
                  <>
                    <Show when={choices()?.table} fallback={props.names}>
                      {(table) => (
                        <>
                          {props.fieldsOf} <b>{table()}</b>
                        </>
                      )}
                    </Show>
                    {` · ${props.namesKeys}`}
                  </>
                ),
                content: (
                  <For each={choices()!.items}>
                    {(item, index) => (
                      <CodeField.Option
                        id={`sq-name-${index()}`}
                        label={item.label}
                        icon={item.icon}
                        detail={item.detail}
                        active={index() === active()}
                        onChoose={() => take(item)}
                      />
                    )}
                  </For>
                ),
              }
            : undefined
        }
        line={(text, index) => {
          // the line as the app read it; between a key and the app's answer the field may show newer text, plain
          const pieces = rows()[index];
          return (
            <Show when={pieces && pieces.map((piece) => piece.text).join("") === text} fallback={text}>
              <For each={pieces}>
                {(piece) => (
                  <Show when={piece.kind || piece.mistake} fallback={piece.text}>
                    <CodeField.Token kind={piece.kind} mistake={piece.mistake}>
                      {piece.text}
                    </CodeField.Token>
                  </Show>
                )}
              </For>
            </Show>
          );
        }}
      />
    </div>
  );
}
