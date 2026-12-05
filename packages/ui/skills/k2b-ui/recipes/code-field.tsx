// Recipe: a query to write. A `CodeField` in its `Field` holds the text; the app draws each line with
// `CodeField.Token` (its own small tokenizer here), opens the suggestions of a word as a `popup` of `CodeField.Option`
// and walks them with the keys in `onKeyDown`, before the field's own. The caret's place stands in the status row.
// A failed query marks its line and the word, and the Field says why (see `states` at the end).
import {
  Band,
  Bar,
  Button,
  CodeField,
  type CodeFieldCaret,
  type CodeFieldHandle,
  type CodeTokenProps,
  Field,
  Pane,
  StatusRow,
  Text,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";

const query = `SELECT nummer, titel, schaetzpreis
FROM objekte
WHERE eingang >= '2026-11-01' -- seit November
ORDER BY schaetzpreis DESC
LIMIT 50;`;

type Word = { label: string; detail: string };
const WORDS: readonly Word[] = [
  { label: "COUNT", detail: "Funktion" },
  { label: "COALESCE", detail: "Funktion" },
  { label: "objekte", detail: "Tabelle" },
  { label: "einlieferer", detail: "Tabelle" },
  { label: "eingang", detail: "Spalte" },
  { label: "schaetzpreis", detail: "Spalte" },
  { label: "titel", detail: "Spalte" },
];
const KEYWORDS = new Set(["SELECT", "FROM", "WHERE", "AND", "OR", "ORDER", "BY", "DESC", "ASC", "LIMIT", "JOIN", "ON", "AS"]);

type Piece = { text: string; kind?: CodeTokenProps["kind"] };

/** The words of one line and their kinds: the app's own drawing, here a few rules for SQL. */
const pieces = (line: string): Piece[] => {
  const result: Piece[] = [];
  let rest = line;
  while (rest) {
    const text =
      (/^--.*/.exec(rest) ??
        /^'[^']*'?/.exec(rest) ??
        /^\d+/.exec(rest) ??
        /^[\p{L}_][\p{L}\d_]*/u.exec(rest) ??
        /^[^\p{L}\d_'-]+|^./u.exec(rest))?.[0] ?? rest;
    const kind: Piece["kind"] = text.startsWith("--")
      ? "comment"
      : text.startsWith("'")
        ? "string"
        : /^\d/.test(text)
          ? "number"
          : KEYWORDS.has(text)
            ? "keyword"
            : /^\p{L}/u.test(text) && rest[text.length] === "("
              ? "function"
              : /^[=<>!+*/,;().-]+$/.test(text)
                ? "operator"
                : undefined;
    result.push({ text, kind });
    rest = rest.slice(text.length);
  }
  return result;
};

type Props = { value?: string; error?: { line: number; word: string; text: string }; suggest?: string };

export default function QueryConsole(props: Props) {
  const [value, setValue] = createSignal(props.value ?? query);
  const [caret, setCaret] = createSignal<CodeFieldCaret>({ line: 1, column: 1 });
  // the word being completed: where it starts, what is typed of it, and the choice the keys stand on
  const [open, setOpen] = createSignal<{ at: number; typed: string }>();
  const [active, setActive] = createSignal(0);
  let field: CodeFieldHandle | undefined;
  const matches = createMemo(() => {
    const word = open();
    if (!word) return [];
    const typed = word.typed.toLowerCase();
    return WORDS.filter((each) => each.label.toLowerCase().startsWith(typed) && each.label.toLowerCase() !== typed);
  });
  // a word of two letters or more before the caret asks for suggestions; anything else closes them
  const suggest = (text: string, at: number) => {
    const typed = /[\p{L}_]+$/u.exec(text.slice(0, at))?.[0] ?? "";
    setActive(0);
    setOpen(typed.length >= 2 ? { at: at - typed.length, typed } : undefined);
  };
  if (props.suggest) {
    const at = value().indexOf(props.suggest) + props.suggest.length;
    suggest(value(), at);
  }
  const choose = (word: Word) => {
    const place = open();
    if (!place) return;
    // typed by the field itself: onInput brings the new text, the caret stands after the word, and undo takes it back
    field?.replace(place.at, place.at + place.typed.length, word.label);
    setOpen(undefined);
  };
  return (
    <Workspace head={<Bar start={<Text type="lead">Abfrage</Text>} />}>
      <Pane
        label="Abfrage"
        // the query is a form: its one deed ends the pane, fixed in reach on the phone, never over the text
        footFixed
        foot={
          <Button variant="primary" icon="player-play">
            Ausführen
          </Button>
        }
        status={
          <StatusRow
            lead={`${value().split("\n").length} Zeilen`}
            facts={[
              { before: "Zeile", value: caret().line },
              { before: "Zeichen", value: caret().column },
            ]}
          />
        }
      >
        <Band>
          <Field label="SQL" hint="Tab rückt ein; Escape und dann Tab verlässt das Feld." error={props.error?.text}>
            <CodeField
              value={value()}
              onInput={(next, at, input) => {
                setValue(next);
                // a character an input method still composes asks for nothing yet
                if (input.composing) setOpen(undefined);
                else suggest(next, at);
              }}
              onCaret={setCaret}
              rows={10}
              markedLine={props.error?.line}
              ref={(made) => {
                field = made;
              }}
              // the suggestions take the keys first while they are open; the field keeps all others
              onKeyDown={(event) => {
                const words = matches();
                if (!words.length) return;
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  setActive((now) => (now + (event.key === "ArrowDown" ? 1 : words.length - 1)) % words.length);
                } else if (event.key === "Enter" || event.key === "Tab") {
                  event.preventDefault();
                  choose(words[active()]!);
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  setOpen(undefined);
                }
              }}
              popup={
                open() && matches().length
                  ? {
                      at: open()!.at,
                      active: `query-word-${active()}`,
                      content: (
                        <For each={matches()}>
                          {(word, index) => (
                            <CodeField.Option
                              id={`query-word-${index()}`}
                              label={word.label}
                              detail={word.detail}
                              active={index() === active()}
                              onChoose={() => choose(word)}
                            />
                          )}
                        </For>
                      ),
                    }
                  : undefined
              }
              line={(text, index) => (
                <For each={pieces(text)}>
                  {(piece) => (
                    <Show when={piece.kind || (props.error?.line === index + 1 && piece.text === props.error.word)} fallback={piece.text}>
                      <CodeField.Token kind={piece.kind} mistake={props.error?.line === index + 1 && piece.text === props.error.word}>
                        {piece.text}
                      </CodeField.Token>
                    </Show>
                  )}
                </For>
              )}
            />
          </Field>
        </Band>
      </Pane>
    </Workspace>
  );
}

// The worst case: a line far wider than the field, more lines than it shows, emoji, and words that read from the right.
const worst = [
  `SELECT nummer, titel, schaetzpreis, COALESCE(zuschlag, 0) AS zuschlag, einlieferer.name, einlieferer.ort, einlieferer.telefon, objekte.beschreibung_lang_mit_einem_sehr_langen_spaltennamen FROM objekte JOIN einlieferer ON einlieferer.id = objekte.einlieferer_id`,
  "WHERE titel = 'Spiegel 🪞 mit Rahmen 👨‍👩‍👧' -- Emoji zählen als ein Zeichen",
  "  OR titel = 'مرآة قديمة' OR titel = 'מראה עתיקה'",
  ...Array.from({ length: 28 }, (_, index) => `  OR nummer = ${4100 + index}`),
  "LIMIT 500;",
].join("\n");

// The states Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  failed: () => (
    <QueryConsole
      value={query.replace("schaetzpreis\nFROM", "preis\nFROM")}
      error={{ line: 1, word: "preis", text: "Die Spalte „preis“ gibt es nicht. Gemeint ist vielleicht „schaetzpreis“." }}
    />
  ),
  suggestions: () => <QueryConsole value={query.replace("FROM objekte", "FROM ob")} suggest="FROM ob" />,
  worst: () => <QueryConsole value={worst} />,
};
