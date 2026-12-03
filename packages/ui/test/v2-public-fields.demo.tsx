import { createSignal } from "solid-js";
import { Button, Check, Choice, Field, Icon, Input, Pane, Section, Select, Text, Workspace } from "../src/v2";

export const consent = "Ich bin einverstanden, dass die Werkstatt mich zu diesem Auftrag kontaktiert.";
export const consentError = "Bitte bestätige das, damit wir dich erreichen können.";

export function Demo() {
  const [invalid, setInvalid] = createSignal(true);
  const error = () => (invalid() ? consentError : undefined);
  return (
    <Workspace>
      <Pane label="Auftrag">
        <Section title="Angaben">
          <Field label="Kostenrahmen" name="amount">
            <Input value="150,00" align="end" end="€" />
          </Field>
          <Field label="Pause" name="hours">
            <Input value="8" end={<Text type="meta">Std.</Text>} />
          </Field>
          <Field label="Stempel" name="symbol">
            <Input value="Werkstatt" end={<Icon name="lock" />} />
          </Field>
          <Field label="Adresse" name="button">
            <Input value="example.org" end={<Button variant="ghost" icon="copy" label="Kopieren" />} />
          </Field>
          <Field label="Name" name="default">
            <Input value="Mia" />
          </Field>
          <Field name="consent" error={error()} required>
            <Check label={consent} />
          </Field>
          <Field label={null} name="plain-consent">
            <Check label="Benachrichtigen" />
          </Field>
          <Field name="self-named">
            <Input label="Eigene Bezeichnung" />
          </Field>
          <Field label="Bestätigung" name="labelled-consent" error={error()}>
            <Check label="Ich bestätige die Angaben" checked />
          </Field>
          <Field label="Abholung" error={error()}>
            <Choice name="pickup" options={["Ich bringe es vorbei", "Bitte abholen"]} value="Ich bringe es vorbei" />
          </Field>
          <Field label="Teile" error={error()}>
            <Choice name="parts" multiple options={["Bremsen", "Kette"]} value={["Bremsen"]} />
          </Field>
          <Field.Row>
            <Field label="Name" name="row-name">
              <Input />
            </Field>
            <Field label={null} name="row-consent" error={error()}>
              <Check label="Rückfragen erlauben" />
            </Field>
          </Field.Row>
          <fieldset disabled>
            <Field label="Gesperrt" name="locked">
              <Input value="Mia" />
            </Field>
            <Field label="Gesperrte Auswahl" name="locked-select">
              <Select options={["Rad", "Rolle"]} value="Rad" />
            </Field>
            <Field label="Gesperrter Weg" name="locked-choice">
              <Choice name="locked-way" options={["Bringen", "Holen"]} value="Bringen" />
            </Field>
          </fieldset>
          <Field label="Falsch" name="wrong" error="Bitte prüfen.">
            <Input value="x" />
          </Field>
          <Button onClick={() => setInvalid((value) => !value)}>Fehler wechseln</Button>
        </Section>
      </Pane>
    </Workspace>
  );
}
