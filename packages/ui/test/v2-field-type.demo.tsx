import { DateInput, Input, Pane, Section, Select, Setting, TagsInput, Workspace } from "../src/v2";

// Label-left rows of mixed controls, as a settings page or a form of addresses has them: typed text, a placeholder,
// chips, a selection and a date. Each name stands left, each control beside it; the test reads where every control
// starts and in which type every word inside them stands.

export function Demo() {
  return (
    <Workspace>
      <Pane label="Zustellung">
        <Section title="Ausgehende Nachrichten">
          <Setting label="Absender" hint="So steht es beim Empfänger.">
            <Input value="Tischlerei Lindqvist" />
          </Setting>
          <Setting label="Antwort an">
            <Input type="email" placeholder="antwort@example.org" />
          </Setting>
          <Setting label="An">
            <TagsInput type="email" value={["petra.lindqvist@example.org"]} />
          </Setting>
          <Setting label="Kopie an" hint="Bekommt jede Nachricht verdeckt.">
            <TagsInput type="email" placeholder="Empfänger hinzufügen" />
          </Setting>
          <Setting label="Sprache">
            <Select options={["Deutsch", "English"]} value="Deutsch" />
          </Setting>
          <Setting label="Gültig bis">
            <DateInput value="2026-12-31" />
          </Setting>
        </Section>
      </Pane>
    </Workspace>
  );
}
