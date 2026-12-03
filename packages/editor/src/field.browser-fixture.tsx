import { LocaleProvider } from "@k2b/ui";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { MarkdownField } from "./field";

// Instructions in a MarkdownField, as a settings dialog places them (field.browser.test.ts): German, ten rows, with a
// paragraph, a numbered list, a heading, a quote and a bulleted list. The test sets the value as a form's "Discard"
// would, and the field's `disabled`; `#max=<n>` sets its `maxLength`.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Value?: string;
    __k2SetValue?: (value: string) => void;
    __k2SetDisabled?: (disabled: boolean) => void;
  }
}

const fieldFixtureValue =
  "**Prüfe jedes Angebot, bevor es rausgeht.**\n\n1. Preise gegen die Preisliste in *preisliste*.\n2. Gültigkeit immer 14 Tage.\n3. Montage getrennt ausweisen.\n\n## Danach\n\n> Lieber einmal mehr nachfragen.\n\n- Kunde informieren";

const root = document.getElementById("root");
if (!root) throw new Error("field: #root is missing");
const max = /#max=(\d+)/.exec(location.hash)?.[1];
const [value, setValue] = createSignal(fieldFixtureValue);
const [disabled, setDisabled] = createSignal(false);
window.__k2SetValue = setValue;
window.__k2SetDisabled = setDisabled;
render(
  () => (
    <LocaleProvider locale="de">
      <div style={{ padding: "24px", "max-width": "760px" }}>
        <MarkdownField
          label="Anweisungen"
          value={value()}
          rows={10}
          disabled={disabled()}
          maxLength={max ? Number(max) : undefined}
          onChange={(next) => {
            setValue(next);
            window.__k2Value = next;
          }}
        />
      </div>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
