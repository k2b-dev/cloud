import { Bar, Field, Icon, Inline, Input, Pane, Section, Setting, Text, Workspace } from "../src/v2";

export const longLabel = "W".repeat(60);
export const MarkedLabel = () => (
  <>
    {longLabel}
    <span> *</span>
  </>
);

export const installation = "W".repeat(120);

/** A public form's worst case, including the same controls in label-left settings rows. */
export function Demo() {
  return (
    <Workspace>
      <Pane
        label="Anfrage"
        head={
          <Bar
            start={
              <Inline>
                <Icon name="forms" />
                <Text title={installation}>{installation}</Text>
              </Inline>
            }
            end={<Text>Formular</Text>}
          />
        }
      >
        <Section title="Anfrage senden">
          <Field.Row>
            <Field label={<MarkedLabel />} labelText={longLabel} name="first" required>
              <Input />
            </Field>
            <Field label={longLabel} name="second">
              <Input />
            </Field>
          </Field.Row>
          <Field.Row>
            <Field label="Name" name="short">
              <Input />
            </Field>
            <Field label="Abteilung" name="optional" optional="optional">
              <Input />
            </Field>
          </Field.Row>
          <Field label={longLabel} name="action" action={{ label: "Zurücksetzen" }}>
            <Input />
          </Field>
        </Section>
        <Section title="Zustellung">
          <Setting label={longLabel} name="setting">
            <Input />
          </Setting>
          <Setting label={<MarkedLabel />} labelText={longLabel} name="setting-action" action={{ label: "Zurücksetzen" }}>
            <Input />
          </Setting>
          <Setting label="Sprache" name="setting-short">
            <Input />
          </Setting>
        </Section>
      </Pane>
    </Workspace>
  );
}
