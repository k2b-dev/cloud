import { Field, Input, Pane, Section, Workspace } from "../src/v2";

/** The same field with its hint, and with a short error that replaced it: the error keeps the hint's room. */
const hint = "Alle, die in diesem Notizbuch schreiben dürfen, können damit neue Notizen beginnen. Datum und Name füllen sich selbst.";

export function Demo() {
  return (
    <Workspace>
      <Pane label="Formular">
        <Section title="Felder">
          <Field label="Name der Vorlage" hint={hint}>
            <Input value="Wochenplanung" />
          </Field>
          <Field label="Name der Vorlage" hint={hint} error="Nicht gespeichert.">
            <Input value="Wochenplanung" />
          </Field>
          <Field label="Name der Vorlage" error="Nicht gespeichert.">
            <Input value="Wochenplanung" />
          </Field>
        </Section>
      </Pane>
    </Workspace>
  );
}
