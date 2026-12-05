import { isComposingKey } from "@k2b/stdlib/browser";
import { Icon } from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, onMount, Show } from "solid-js";
import { positionOf, type SqlToken, tokenize } from "../../../v2/sql-text";
import { aliasesOf, type SqlFieldInfo, type SqlTableInfo, wordAt } from "./model";

/** Words SQLite reads as keywords that a console query uses; the rest of the words are names. */
const KEYWORDS = new Set(
  (
    "select from where and or not as join left right inner outer cross natural on using group by order asc desc limit offset " +
    "having distinct all union intersect except with recursive values case when then else end is null in like glob between " +
    "exists cast collate escape over partition window filter rows range preceding following current row unbounded materialized"
  ).split(" "),
);

/** The class of a token in the drawing (mockup `.sq-ed .k/.f/.s/.n/.c/.t`). */
const classOf = (token: SqlToken, next: SqlToken | undefined, tables: ReadonlySet<string>): string | undefined => {
  if (token.kind === "comment") return "c";
  if (token.kind === "string" || token.kind === "blob") return "s";
  if (token.kind === "number") return "n";
  if (token.kind !== "word" && token.kind !== "ident") return undefined;
  const name = token.value.toLowerCase();
  if (tables.has(name)) return "t";
  if (token.kind === "word" && next?.text === "(") return "f";
  if (token.kind === "word" && KEYWORDS.has(name)) return "k";
  return undefined;
};

export type Completion = { label: string; detail: string; icon: string };

export type SqlEditorProps = {
  text: string;
  onText: (text: string) => void;
  tables: readonly SqlTableInfo[];
  /** The place of an error to underline: its line and character, from 1. */
  problem?: { line?: number; column?: number } | null;
  label: string;
  readOnly: string;
  place: (at: { line: number; column: number }) => string;
  completionsTitle: (table: string | null) => string;
  completionKeys: string;
  typeOf: (field: SqlFieldInfo) => string;
  tableWord: string;
  onRun: () => void;
  /** The editor's text area, for the page to put the caret at a place. */
  ref?: (area: HTMLTextAreaElement) => void;
};

const ICONS: Partial<Record<SqlFieldInfo["kind"], string>> = {
  id: "key",
  text: "file",
  longtext: "file-text",
  integer: "123",
  decimal: "decimal",
  money: "currency-euro",
  sum: "sum",
  refsum: "sum",
  formula: "math-function",
  date: "calendar",
  reference: "link",
  person: "user",
  select: "list",
  list: "list-details",
  sequence: "hash",
  boolean: "toggle-left",
  state: "lock",
  stamp: "clock",
};

/**
 * The console's editor (mockup cloud-dev/grids-v2-gesamt v3, sql.html `.sq-ed`): a plain text area over the same text
 * drawn with its words coloured, line numbers beside it, the place of an error underlined, and below it where the caret
 * stands. Typing a name offers the tables and fields it may mean (`.sq-ac`). ⌘↵ or Ctrl+↵ runs the query.
 */
export default function SqlEditor(props: SqlEditorProps) {
  let area: HTMLTextAreaElement | undefined;
  let probe: HTMLSpanElement | undefined;
  let drawing: HTMLPreElement | undefined;
  const [caret, setCaret] = createSignal(0);
  const [focused, setFocused] = createSignal(false);
  const [choices, setChoices] = createSignal<{ start: number; table: string | null; items: Completion[] } | null>(null);
  const [active, setActive] = createSignal(0);
  const [charWidth, setCharWidth] = createSignal(7.5);
  const tableNames = createMemo(() => new Set(props.tables.map((t) => t.name)));
  const tokens = createMemo(() => tokenize(props.text));
  // each token with its colour; a word before "(" is a function, so the next token that is not space is looked at
  const drawn = createMemo(() => {
    const all = tokens();
    const parts: { token: SqlToken; cls: string | undefined }[] = new Array(all.length);
    let next: SqlToken | undefined;
    for (let i = all.length - 1; i >= 0; i--) {
      const token = all[i]!;
      parts[i] = { token, cls: classOf(token, next, tableNames()) };
      if (token.kind !== "space") next = token;
    }
    return parts;
  });
  const lines = createMemo(() => props.text.split("\n").length);
  const at = createMemo(() => positionOf(props.text, caret()));
  // the token an error points at: the one that starts at its place, or the line's end when the query ended too early
  const wrong = createMemo(() => {
    const p = props.problem;
    if (!p?.line || !p.column) return null;
    const starts = props.text
      .split("\n")
      .slice(0, p.line - 1)
      .reduce((sum, line) => sum + line.length + 1, 0);
    const offset = starts + [...(props.text.split("\n")[p.line - 1] ?? "")].slice(0, p.column - 1).join("").length;
    return tokens().find((t) => t.start === offset && t.kind !== "space") ?? null;
  });
  // the drawn words line by line, each line with its number: a token across lines (a block comment, a string) is cut
  // at each line's end, so a line that wraps on a narrow screen keeps its number at its start
  const rows = createMemo(() => {
    const out: { text: string; cls: string | undefined; squig: boolean }[][] = [[]];
    const bad = wrong();
    for (const part of drawn())
      part.token.text.split("\n").forEach((piece, index) => {
        if (index > 0) out.push([]);
        if (piece) out[out.length - 1]!.push({ text: piece, cls: part.cls, squig: bad === part.token });
      });
    while (out.length < 3) out.push([]);
    return out;
  });
  onMount(() => {
    if (probe) setCharWidth(probe.getBoundingClientRect().width / 10 || 7.5);
  });

  const offer = (text: string, at: number) => {
    const { start, word, qualifier } = wordAt(text, at);
    if (!qualifier && word.length < 1) return setChoices(null);
    const lower = word.toLowerCase();
    const aliases = aliasesOf(text, props.tables);
    const items: Completion[] = [];
    if (qualifier) {
      const table = aliases.get(qualifier);
      for (const field of table?.fields ?? [])
        if (field.name.startsWith(lower)) items.push({ label: field.name, detail: props.typeOf(field), icon: ICONS[field.kind] ?? "file" });
      setActive(0);
      return setChoices(items.length ? { start, table: table?.name ?? null, items: items.slice(0, 8) } : null);
    }
    for (const table of props.tables)
      if (table.name.startsWith(lower) && table.name !== lower) items.push({ label: table.name, detail: props.tableWord, icon: "table" });
    const named = new Set(aliases.values());
    for (const table of named)
      for (const field of table.fields)
        if (field.name.startsWith(lower) && field.name !== lower)
          items.push({ label: field.name, detail: props.typeOf(field), icon: ICONS[field.kind] ?? "file" });
    setActive(0);
    setChoices(items.length ? { start, table: null, items: items.slice(0, 8) } : null);
  };

  const take = (item: Completion) => {
    const open = choices();
    if (!open || !area) return;
    const end = area.selectionStart;
    const text = props.text.slice(0, open.start) + item.label + props.text.slice(end);
    props.onText(text);
    const next = open.start + item.label.length;
    setChoices(null);
    queueMicrotask(() => {
      area?.setSelectionRange(next, next);
      setCaret(next);
    });
  };

  const keys: JSX.EventHandler<HTMLTextAreaElement, KeyboardEvent> = (event) => {
    // the Enter that confirms an input method's characters is no key of the editor
    if (isComposingKey(event)) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      setChoices(null);
      props.onRun();
      return;
    }
    const open = choices();
    if (open) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((active() + step + open.items.length) % open.items.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const item = open.items[active()];
        if (item) take(item);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setChoices(null);
        return;
      }
    }
    if (event.key === "Tab" && !event.shiftKey) {
      // two spaces, as SQL is indented; leaving the field takes Esc and then Tab
      event.preventDefault();
      const start = event.currentTarget.selectionStart;
      const end = event.currentTarget.selectionEnd;
      props.onText(`${props.text.slice(0, start)}  ${props.text.slice(end)}`);
      queueMicrotask(() => area?.setSelectionRange(start + 2, start + 2));
    }
  };

  // the list of completions stands under the word it completes
  const spot = () => {
    const open = choices();
    if (!open) return undefined;
    const place = positionOf(props.text, open.start);
    // under the word's own line: on a narrow screen a long line wraps, so the word may stand lower in its line
    const row = drawing?.children[place.line - 1] as HTMLElement | undefined;
    const width = Math.max(row?.clientWidth ?? 0, charWidth());
    const x = (place.column - 1) * charWidth();
    const wrapped = row && row.offsetHeight > 21 ? Math.floor(x / width) : 0;
    const top = (row ? row.offsetTop : 8 + (place.line - 1) * 21) + (wrapped + 1) * 21 + 2;
    return { left: `${38 + x - wrapped * width}px`, top: `${top}px` };
  };

  return (
    <div class="sq-ed" classList={{ focus: focused() }} data-port="">
      <span class="sq-probe" ref={probe} aria-hidden="true">
        0000000000
      </span>
      <div class="sq-lines">
        <div class="sq-code">
          <pre class="code" aria-hidden="true" ref={drawing}>
            <For each={rows()}>
              {(row, index) => (
                <span class="sq-row" classList={{ err: props.problem?.line === index() + 1 }} data-n={index() + 1}>
                  <For each={row}>
                    {(piece) => (
                      <Show when={piece.cls || piece.squig} fallback={piece.text}>
                        <span class={piece.cls} classList={{ squig: piece.squig }}>
                          {piece.text}
                        </span>
                      </Show>
                    )}
                  </For>
                </span>
              )}
            </For>
          </pre>
          <textarea
            ref={(element) => {
              area = element;
              props.ref?.(element);
            }}
            class="sq-input"
            aria-label={props.label}
            spellcheck={false}
            autocapitalize="off"
            autocomplete="off"
            rows={Math.max(lines(), 3)}
            value={props.text}
            onInput={(event) => {
              const element = event.currentTarget;
              props.onText(element.value);
              setCaret(element.selectionStart);
              const typed = (event as InputEvent).data;
              if (typed && /^[A-Za-z0-9_.]$/.test(typed)) offer(element.value, element.selectionStart);
              else setChoices(null);
            }}
            onKeyDown={keys}
            onKeyUp={(event) => setCaret(event.currentTarget.selectionStart)}
            onClick={(event) => {
              setCaret(event.currentTarget.selectionStart);
              setChoices(null);
            }}
            onFocus={() => setFocused(true)}
            onBlur={() => {
              setFocused(false);
              setChoices(null);
            }}
          />
        </div>
      </div>
      <Show when={choices()}>
        {(open) => (
          <div class="sq-ac" style={spot()} role="listbox" aria-label={props.completionsTitle(open().table)}>
            <For each={open().items}>
              {(item, index) => (
                <div
                  class="o"
                  classList={{ on: index() === active() }}
                  role="option"
                  aria-selected={index() === active()}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    take(item);
                  }}
                >
                  <Icon name={item.icon} />
                  <span class="mono">{item.label}</span>
                  <span class="ty">{item.detail}</span>
                </div>
              )}
            </For>
            <div class="foot2">
              <Show when={open().table} fallback={props.completionsTitle(null)}>
                {props.completionsTitle(open().table)}
              </Show>{" "}
              · {props.completionKeys}
            </div>
          </div>
        )}
      </Show>
      <div class="foot">
        <span>{props.readOnly}</span>
        <span class="sp" />
        <span>{props.place(at())}</span>
      </div>
    </div>
  );
}
