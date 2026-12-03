import { LocaleProvider } from "@k2b/ui";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { MarkdownField } from "./field";

// Instructions in a MarkdownField, as a settings dialog places them (field.browser.test.ts): German, six rows.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Value?: string;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("field: #root is missing");
const [value, setValue] = createSignal(
  "**Prüfe jedes Angebot, bevor es rausgeht.**\n\n1. Preise gegen die Preisliste in *preisliste*.\n2. Gültigkeit immer 14 Tage.\n3. Montage getrennt ausweisen.",
);
render(
  () => (
    <LocaleProvider locale="de">
      <div style={{ padding: "24px", "max-width": "760px" }}>
        <MarkdownField
          label="Anweisungen"
          value={value()}
          rows={6}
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
