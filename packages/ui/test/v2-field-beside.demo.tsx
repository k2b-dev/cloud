import { Check, Choice, Field, Input, Pane, Section, Workspace } from "../src/v2";

export function Demo() {
  return (
    <Workspace>
      <Pane label="Teilen">
        <Section title="Öffentlich teilen">
          <Field.Beside>
            <Field label="Name" hint="Sieht, wer den Link öffnet.">
              <Input value="Angebot Küche Lindqvist" />
            </Field>
            <Field label="Gültig">
              <Choice name="valid" options={["1 Tag", "7 Tage", "30 Tage"]} value="7 Tage" />
            </Field>
            <Field label="Passwort" optional="optional" error="Mindestens 8 Zeichen.">
              <Input type="password" />
            </Field>
            <Field label="Ansprechpartnerin vor Ort für die Montage" hint="Wer die Monteure einlässt." action={{ label: "Leeren" }}>
              <Input />
            </Field>
            <Field label="Notiz">
              <Input multiline rows={3} />
            </Field>
            <Check label="Herunterladen erlauben" />
          </Field.Beside>
        </Section>
      </Pane>
    </Workspace>
  );
}
