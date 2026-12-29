import { createSignal } from "solid-js";
import { Field, Input, Pane, Section, Workspace } from "../src/v2";

/** A note that grows with its words, and one that keeps its line (`still`), each with a field below it. */
export function Demo() {
  const [grows, setGrows] = createSignal("");
  const [still, setStill] = createSignal("");
  return (
    <Workspace>
      <Pane label="Form">
        <Section title="Notes">
          <Field label="Grows">
            <Input multiline rows={1} value={grows()} onInput={setGrows} />
          </Field>
          <Field label="Still">
            <Input multiline rows={1} still value={still()} onInput={setStill} />
          </Field>
          <Field label="Name">
            <Input />
          </Field>
        </Section>
      </Pane>
    </Workspace>
  );
}
