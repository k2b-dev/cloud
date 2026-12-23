import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Field, Select } from "../src/v2";

// Selects whose behaviour loads apart from the page: a required one in a form, one that keeps its own choice (and is
// put back by the form's reset), one with several values whose caller holds them, one whose caller holds the value, and
// one with its own name in a field that only gives it an error. `__k2Chosen` holds what the caller's select reported,
// `__k2Several` what the one with several values reported.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Chosen?: string[];
    __k2Several?: string[][];
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("select lazy: #root is missing");
window.__k2Chosen = [];
window.__k2Several = [];
const [status, setStatus] = createSignal("offen");
const [checks, setChecks] = createSignal<string[]>(["pdf", "ust"]);
render(
  () => (
    <div style={{ display: "grid", gap: "16px", padding: "24px", width: "320px" }}>
      <form id="form" onSubmit={(event) => event.preventDefault()}>
        <Field label="Kunde" name="kunde" required>
          <Select placeholder="Kunde wählen" options={["Anna Berg", "Ben Kraus", "Clara Wolf"]} />
        </Field>
        <Field label="Farbe" name="farbe">
          <Select
            value="rot"
            options={[
              { value: "rot", label: "Rot" },
              { value: "blau", label: "Blau" },
            ]}
          />
        </Field>
        <Field label="Pflicht" name="pflicht" required>
          <Select
            multiple
            placeholder="Feld wählen"
            value={checks()}
            onChange={(next) => {
              setChecks(next);
              window.__k2Several!.push(next);
            }}
            options={[
              { value: "ust", label: "USt" },
              { value: "brutto", label: "Brutto" },
              { value: "pdf", label: "PDF" },
            ]}
          />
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
      {/* a field without a label of its own: it gives the select its error, the select keeps its own name */}
      <Field error="Wähle eine andere Stufe.">
        <Select
          label="Stufe"
          value="eins"
          options={[
            { value: "eins", label: "Eins" },
            { value: "zwei", label: "Zwei" },
          ]}
        />
      </Field>
      <Select
        label="Account"
        value="Operating account for customer service · ending in 4821"
        options={["Operating account for customer service · ending in 4821"]}
      />
    </div>
  ),
  root,
);
window.__k2Mounted = true;
