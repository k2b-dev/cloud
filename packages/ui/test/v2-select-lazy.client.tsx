import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Field, Select } from "../src/v2";

// Selects whose behaviour loads when a person first reaches for them: one in a required field of a form, one that
// names itself. `__k2Chosen` holds what the second one reported.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Chosen?: string[];
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("select lazy: #root is missing");
window.__k2Chosen = [];
const [status, setStatus] = createSignal("offen");
render(
  () => (
    <div style={{ display: "grid", gap: "16px", padding: "24px", width: "320px" }}>
      <form id="form" onSubmit={(event) => event.preventDefault()}>
        <Field label="Kunde" name="kunde" required>
          <Select placeholder="Kunde wählen" options={["Anna Berg", "Ben Kraus", "Clara Wolf"]} />
        </Field>
      </form>
      <Select
        label="Status"
        value={status()}
        onChange={(next) => {
          setStatus(next);
          window.__k2Chosen!.push(next);
        }}
        options={[
          { value: "offen", label: "Offen" },
          { value: "arbeit", label: "In Arbeit" },
          { value: "fertig", label: "Fertig" },
        ]}
      />
    </div>
  ),
  root,
);
window.__k2Mounted = true;
