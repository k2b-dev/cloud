import { Choice, Field, SegmentedControl, Select } from "../src/v2";

const levels = [
  { value: "eins", label: "Eins" },
  { value: "zwei", label: "Zwei" },
];
const views = [
  { value: "liste", label: "Liste" },
  { value: "karte", label: "Karte" },
];
const areas = [
  { value: "alle", label: "Alle", href: "#alle" },
  { value: "offen", label: "Offen", href: "#offen" },
];

/**
 * Controls named by their own `label` in a Field that only gives an error, and controls in a Field with a label of its
 * own, which names them alone: a Select and a SegmentedControl (a choice and links), made on the server and hydrated
 * (src/v2/field-name.browser.test.ts). The last field holds a group of choices and a Select: a press on the label of
 * a group moves nothing, though the Select alone would take the focus.
 */
export const Fixture = () => (
  <div style={{ display: "grid", gap: "16px", padding: "24px", width: "360px" }}>
    <Field error="Wähle eine andere Stufe.">
      <Select label="Stufe" value="eins" options={levels} />
    </Field>
    <Field error="Wähle eine andere Ansicht.">
      <SegmentedControl label="Ansicht" value="liste" options={views} />
    </Field>
    <Field error="Wähle einen anderen Bereich.">
      <SegmentedControl label="Bereich" value="alle" options={areas} />
    </Field>
    <Field label="Farbe">
      <Select label="Eigene Farbe" value="eins" options={levels} />
    </Field>
    <Field label="Sicht">
      <SegmentedControl label="Eigene Sicht" value="liste" options={views} />
    </Field>
    <Field label="Teil">
      <SegmentedControl label="Eigener Teil" value="alle" options={areas} />
    </Field>
    <Field label="Rückmeldung">
      <Choice name="wege" options={["Anruf", "E-Mail"]} />
      <Select label="Zeit" value="eins" options={levels} />
    </Field>
  </div>
);
