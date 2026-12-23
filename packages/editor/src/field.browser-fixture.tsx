import { LocaleProvider } from "@k2b/ui";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { MarkdownField } from "./field";

// Instructions in a MarkdownField, as a settings dialog places them (field.browser.test.ts): German, ten rows, with a
// paragraph, a numbered list, a heading, a quote and a bulleted list. The test sets the value as a form's "Discard"
// would, and the field's `disabled`. The address's hash sets more: `max=<n>` its `maxLength`, `md=<text>` its Markdown,
// `off` disabled from the start, `two` a second field below it ("Notizen"), `send` an `onSubmit` that counts, `ph=<text>`
// its placeholder.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Value?: string;
    __k2Value2?: string;
    /** How often the first field reported a change. */
    __k2Changes?: number;
    /** How often the first field was sent (`send`). */
    __k2Sent?: number;
    __k2SetValue?: (value: string) => void;
    __k2SetDisabled?: (disabled: boolean) => void;
  }
}

const fieldFixtureValue =
  "**Prüfe jedes Angebot, bevor es rausgeht.**\n\n1. Preise gegen die Preisliste in *preisliste*.\n2. Gültigkeit immer 14 Tage.\n3. Montage getrennt ausweisen.\n\n## Danach\n\n> Lieber einmal mehr nachfragen.\n\n- Kunde informieren";

const root = document.getElementById("root");
if (!root) throw new Error("field: #root is missing");
const hash = new URLSearchParams(location.hash.slice(1));
const max = hash.get("max");
const [value, setValue] = createSignal(hash.get("md") ?? fieldFixtureValue);
const [second, setSecond] = createSignal("Zweites Feld.");
const [disabled, setDisabled] = createSignal(hash.has("off"));
window.__k2SetValue = setValue;
window.__k2SetDisabled = setDisabled;
render(
  () => (
    <LocaleProvider locale="de">
      <div style={{ padding: "24px", "max-width": "760px", display: "grid", gap: "16px" }}>
        <MarkdownField
          label="Anweisungen"
          value={value()}
          rows={hash.has("actions") || hash.has("arrow") ? 2 : 10}
          maxRows={hash.has("arrow") ? 10 : undefined}
          send={hash.has("arrow") ? { label: "Senden", busy: disabled() } : undefined}
          actions={
            hash.has("actions")
              ? (insert) => (
                  <button type="button" onClick={() => insert("@")}>
                    Insert @
                  </button>
                )
              : undefined
          }
          placeholder={hash.get("ph") ?? undefined}
          disabled={disabled()}
          maxLength={max ? Number(max) : undefined}
          onSubmit={hash.has("send") ? () => (window.__k2Sent = (window.__k2Sent ?? 0) + 1) : undefined}
          onChange={(next) => {
            setValue(next);
            window.__k2Value = next;
            window.__k2Changes = (window.__k2Changes ?? 0) + 1;
          }}
        />
        {hash.has("two") ? (
          <MarkdownField
            label="Notizen"
            value={second()}
            rows={3}
            onChange={(next) => {
              setSecond(next);
              window.__k2Value2 = next;
            }}
          />
        ) : null}
      </div>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
