import { createMemo, createSignal, For, type JSX } from "solid-js";
import { isServer } from "solid-js/web";
import { CodeField, type CodeFieldCaret, type CodeFieldHandle, type CodeTokenProps, Field } from "../src/v2";

// A query in a `CodeField`, drawn by a small tokenizer (keywords, functions, strings, numbers, operators, and comments,
// also a block comment over several lines), with a word marked as a mistake, a popup of three suggestions that the
// keys walk, and a text that describes the field. The server renders it, the browser brings it to life.

export type CodeFixtureProps = {
  value: string;
  readOnly?: boolean;
  marked?: number;
  mistake?: string;
  field?: boolean;
  /** With `field`, the Field says the query is wrong. */
  wrong?: boolean;
  /** The app writes each finished text back in capitals, as an app that normalizes what was typed. */
  upper?: boolean;
  /** A foot inside the frame: "Nur lesen" and where the caret stands. */
  foot?: boolean;
  /** The field without its own frame, as the area it stands in. */
  plain?: boolean;
  /** The popup stands open from the first render, at this place. */
  popupAt?: number;
  /** The popup holds 30 choices, more than it shows. */
  many?: boolean;
};

declare global {
  interface Window {
    __k2Hydrated?: boolean;
    /** Set before the client runs: the props the server rendered with. */
    __k2CodeProps?: CodeFixtureProps;
    __code: {
      value: () => string;
      setValue: (value: string) => void;
      caret: () => CodeFieldCaret | undefined;
      /** The keys `onKeyDown` saw, in order. */
      keys: string[];
      /** Every `onInput`: the text, the caret, and whether an input method still composes. */
      inputs: [string, number, boolean][];
      handle: () => CodeFieldHandle | undefined;
      setPopupAt: (at: number | undefined) => void;
      /** How often the browser made each foot (`foot`, `popup-foot`), a component of its own. */
      made: Record<string, number>;
    };
  }
}

type Piece = { text: string; kind?: CodeTokenProps["kind"] };
const KEYWORDS = new Set(["SELECT", "FROM", "WHERE", "AND", "OR", "ORDER", "BY", "LIMIT", "JOIN", "ON", "AS", "GROUP"]);
const TABLES = new Set(["kunden", "tabelle"]);

/** The pieces of one line, and whether a block comment is still open at its end. */
export const tokens = (line: string, open: boolean): { pieces: Piece[]; open: boolean } => {
  const pieces: Piece[] = [];
  let at = 0;
  let comment = open;
  const push = (text: string, kind?: Piece["kind"]) => {
    if (text) pieces.push({ text, kind });
  };
  while (at < line.length) {
    if (comment) {
      const end = line.indexOf("*/", at);
      const stop = end < 0 ? line.length : end + 2;
      push(line.slice(at, stop), "comment");
      comment = end < 0;
      at = stop;
      continue;
    }
    const rest = line.slice(at);
    if (rest.startsWith("/*")) {
      comment = true;
      continue;
    }
    const match =
      /^--.*/.exec(rest) ??
      /^'[^']*'?/.exec(rest) ??
      /^\d+(?:\.\d+)?/.exec(rest) ??
      /^[A-Za-z_]\w*/.exec(rest) ??
      /^[=<>!+\-*/,;().]/.exec(rest) ??
      /^[^A-Za-z_\d'=<>!+\-*/,;().]+/u.exec(rest);
    const text = match?.[0] ?? rest[0]!;
    const kind: Piece["kind"] = text.startsWith("--")
      ? "comment"
      : text.startsWith("'")
        ? "string"
        : /^\d/.test(text)
          ? "number"
          : KEYWORDS.has(text)
            ? "keyword"
            : TABLES.has(text)
              ? "table"
              : /^[A-Za-z_]/.test(text) && rest[text.length] === "("
                ? "function"
                : /^[=<>!+\-*/,;().]$/.test(text)
                  ? "operator"
                  : undefined;
    push(text, kind);
    at += text.length;
  }
  return { pieces, open: comment };
};

const suggestions = ["COUNT", "COALESCE", "CONCAT"];
const many = [...suggestions, ...Array.from({ length: 27 }, (_, index) => `FUNKTION_${index + 1}`)];

/** A foot as a component of its own that counts how often the browser makes it. */
const Counted = (props: { name: string; children: JSX.Element }) => {
  if (!isServer) window.__code.made[props.name] = (window.__code.made[props.name] ?? 0) + 1;
  return <>{props.children}</>;
};

/** With `field`, the code field is the control of a required `Field` named "query" in a form. */
const InField = (props: { field?: boolean; wrong?: boolean; children: JSX.Element }) =>
  props.field ? (
    <form id="code-form">
      <Field label="Abfrage" name="query" required error={props.wrong ? "Die Abfrage fehlt." : undefined}>
        {props.children}
      </Field>
    </form>
  ) : (
    <>{props.children}</>
  );

export const Fixture = (props: CodeFixtureProps) => {
  const [value, setValue] = createSignal(props.value);
  const [caret, setCaret] = createSignal<CodeFieldCaret>();
  const [popupAt, setPopupAt] = createSignal<number | undefined>(props.popupAt);
  const [active, setActive] = createSignal(0);
  const words = props.many ? many : suggestions;
  const keys: string[] = [];
  const inputs: [string, number, boolean][] = [];
  let handle: CodeFieldHandle | undefined;
  // whether a block comment is open at the start of each line
  const opens = createMemo(() => {
    const result: boolean[] = [];
    let open = false;
    for (const line of value().split("\n")) {
      result.push(open);
      open = tokens(line, open).open;
    }
    return result;
  });
  if (!isServer) window.__code = { value, setValue, caret, keys, inputs, handle: () => handle, setPopupAt, made: {} };
  return (
    <div style={{ display: "grid", gap: "8px", padding: "16px", width: "100%", "box-sizing": "border-box", "align-content": "start" }}>
      <InField field={props.field} wrong={props.wrong}>
        <CodeField
          label="Abfrage"
          value={value()}
          onInput={(next, at, input) => {
            inputs.push([next, at, input.composing]);
            setValue(props.upper && !input.composing ? next.toUpperCase() : next);
          }}
          onCaret={setCaret}
          readOnly={props.readOnly}
          plain={props.plain}
          markedLine={props.marked}
          describedBy="code-error"
          foot={
            props.foot ? (
              <Counted name="foot">
                <span>Nur lesen</span>
                <span>{`Zeile ${caret()?.line ?? 1}, Zeichen ${caret()?.column ?? 1}`}</span>
              </Counted>
            ) : undefined
          }
          ref={(made) => {
            handle = made;
          }}
          onKeyDown={(event) => {
            keys.push(event.key);
            if (popupAt() === undefined) return;
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setActive((now) => (now + 1) % words.length);
            }
            if (event.key === "Escape") {
              event.preventDefault();
              setPopupAt(undefined);
            }
          }}
          popup={
            popupAt() === undefined
              ? undefined
              : {
                  at: popupAt()!,
                  active: `suggestion-${active()}`,
                  foot: (
                    <Counted name="popup-foot">
                      <b>Funktionen</b> · ↵ einsetzen · Esc schließen
                    </Counted>
                  ),
                  content: (
                    <For each={words}>
                      {(word, index) => (
                        <CodeField.Option
                          id={`suggestion-${index()}`}
                          label={word}
                          icon="math-function"
                          detail="Funktion"
                          active={index() === active()}
                          onChoose={() => {
                            const at = popupAt()!;
                            handle?.replace(at, at, word);
                            setPopupAt(undefined);
                          }}
                        />
                      )}
                    </For>
                  ),
                }
          }
          line={(text, index) => (
            <For each={tokens(text, opens()[index] ?? false).pieces}>
              {(piece) =>
                piece.kind || piece.text === props.mistake ? (
                  <CodeField.Token kind={piece.kind} mistake={piece.text === props.mistake}>
                    {piece.text}
                  </CodeField.Token>
                ) : (
                  piece.text
                )
              }
            </For>
          )}
        />
      </InField>
      <p id="code-error">Die Abfrage ist in Zeile 2 fehlgeschlagen.</p>
      <button type="button">Danach</button>
    </div>
  );
};
