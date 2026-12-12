import { Choice, Field, Input, Pane, Section, Select, Workspace } from "../src/v2";

// A receipt AI has read: two values it read, two the person must look at (one of them also wrong), one the person
// confirmed, and one plain field to compare with.
export function Demo() {
  return (
    <Workspace>
      <Pane label="Beleg">
        <Section title="Beleg">
          <Field label="Betrag" optional="EUR" source="ai">
            <Input value="128,40" />
          </Field>
          <Field label="Lieferant" source="ai">
            <Select options={["Bürobedarf Nord", "Druckerei Süd"]} value="Bürobedarf Nord" />
          </Field>
          <Field label="Rechnungsnummer" source="needs" hint="Zwei Nummern stehen auf dem Beleg.">
            <Input value="RE-2041" />
          </Field>
          <Field label="IBAN" source="needs" error="Die IBAN ist zu kurz.">
            <Input value="DE12 3456" />
          </Field>
          <Field label="Kategorie" source="needs">
            <Choice name="kategorie" options={["Material", "Reise"]} />
          </Field>
          <Field label="Datum" source="confirmed">
            <Input value="04.12.2026" />
          </Field>
          <Field label="Notiz">
            <Input value="Für das Lager" />
          </Field>
        </Section>
      </Pane>
    </Workspace>
  );
}
