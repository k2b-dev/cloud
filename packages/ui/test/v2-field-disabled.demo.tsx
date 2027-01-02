import { createSignal } from "solid-js";
import { Button, ColorInput, DateInput, Field, Input, Pane, Section, Select, TagsInput, TimeInput, Workspace } from "../src/v2";

// One field of each kind that a form locks while it saves, each with a value; the button locks and frees them, so the
// Select is also seen with its list loaded.
export function Demo() {
  const [locked, setLocked] = createSignal(true);
  return (
    <Workspace>
      <Pane label="Neue Base">
        <form onSubmit={(event) => event.preventDefault()}>
          <Section title="Base">
            <Button onClick={() => setLocked(!locked())}>Sperren</Button>
            <Field label="Name">
              <Input value="Werkstatt" disabled={locked()} />
            </Field>
            <Field label="Vorlage">
              <Select options={["Leer", "Kunden"]} value="Leer" disabled={locked()} />
            </Field>
            <Field label="Uhrzeit" name="uhrzeit">
              <TimeInput value="09:30" disabled={locked()} />
            </Field>
            <Field label="Tag" name="tag">
              <DateInput value="2026-12-15" disabled={locked()} />
            </Field>
            <Field label="Empfänger">
              <TagsInput value={["ada@example.org"]} disabled={locked()} />
            </Field>
            <Field label="Farbe">
              <ColorInput value="#0f766e" disabled={locked()} />
            </Field>
          </Section>
        </form>
      </Pane>
    </Workspace>
  );
}
