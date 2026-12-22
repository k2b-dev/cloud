import { Check, Field, Input, Pane, Section, Workspace } from "../src/v2";

export function Demo() {
  return (
    <Workspace>
      <Pane label="Formular">
        <Section title="Felder">
          {[
            {},
            { hint: "Nur dieses Feld hat einen Hinweis, der über mehrere Zeilen laufen darf." },
            { error: "Bitte eine vollständige Adresse eingeben, damit wir dich erreichen können." },
            { action: { label: "Zurücksetzen" }, hint: "Der Hinweis steht unter dem Wert." },
          ].map((extra) => (
            <Field.Row>
              <Field label={"W".repeat(60)} {...extra}>
                <Input />
              </Field>
              <Field label="Breite" optional="px">
                <Input type="number" />
              </Field>
            </Field.Row>
          ))}
          <Field.Row>
            <Field label="Vorname">
              <Input />
            </Field>
            <Field label="Nachname">
              <Input />
            </Field>
          </Field.Row>
          <Field.Row>
            <Field label="Name">
              <Input />
            </Field>
            <Check label="Benachrichtigen" />
            <span>Weitere Angaben</span>
          </Field.Row>
          <Field.Row>
            <Input label="Kontaktverlauf" />
          </Field.Row>
          <Field.Row>
            <Check label="Benachrichtigen" />
            <span>Weitere Angaben</span>
          </Field.Row>
          <Field.Row>{null}</Field.Row>
          <Field label="Beschreibung">
            <Input multiline rows={1} />
          </Field>
        </Section>
      </Pane>
    </Workspace>
  );
}
