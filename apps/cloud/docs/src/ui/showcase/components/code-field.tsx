import { CodeField, type CodeFieldCaret, Field } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const kindOf = (word: string) =>
  word.startsWith("'")
    ? "string"
    : /^\d/.test(word)
      ? "number"
      : /^(select|from|where|and|or|order|by|desc|limit)$/i.test(word)
        ? "keyword"
        : undefined;

/** Splits a line into words and gives each one the colour of its kind. */
const colour = (line: string, mistake?: string) =>
  line.split(/('[^']*'|\w+)/).map((part, index) =>
    index % 2 ? (
      <CodeField.Token kind={kindOf(part)} mistake={part === mistake}>
        {part}
      </CodeField.Token>
    ) : (
      part
    ),
  );

export default showcase(CodeField, {
  lead: "A query, a formula or a piece of code to write, with line numbers and colours.",
  start: { label: "Query", colours: true, rows: 2, hint: false, error: false, foot: false, readOnly: false },
  options: [
    "label",
    { name: "colours", label: "Colours" },
    { name: "rows", min: 2, max: 10 },
    "hint",
    "error",
    { name: "foot", label: "Row at the foot" },
    { name: "readOnly", label: "Read only" },
  ],
  variants: {
    Query: {},
    Error: { error: true },
    "Caret position": { foot: true },
    "Read only": { readOnly: true, foot: true },
    "Plain text": { label: "Script", colours: false },
  },
  defaults: { rows: 3 },
  place: "field",
  height: 300,
  example: (p) => {
    const [query, setQuery] = createSignal("SELECT total, 'EUR'\nFROM invoices LIMIT 50");
    const [caret, setCaret] = createSignal<CodeFieldCaret>({ line: 1, column: 1 });
    return (
      <Field
        label={p.label}
        hint={p.hint ? "Press Escape, then Tab, to leave the field." : undefined}
        error={p.error ? "There is no table “invoices”." : undefined}
      >
        <CodeField
          value={query()}
          onInput={setQuery}
          line={p.colours ? (line) => colour(line, p.error ? "invoices" : undefined) : undefined}
          markedLine={p.error ? 2 : undefined}
          rows={p.rows}
          readOnly={p.readOnly}
          onCaret={p.foot ? setCaret : undefined}
          foot={
            p.foot ? (
              <>
                <span>{p.readOnly ? "Read only" : "SQL"}</span>
                <span>
                  Line {caret().line}, column {caret().column}
                </span>
              </>
            ) : undefined
          }
        />
      </Field>
    );
  },
});
