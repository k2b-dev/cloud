import { createSignal, For, onMount } from "solid-js";
import { Field, Input, Pane, Section, Workspace } from "../src/v2";

// Field.Swap alone and as a cell of a row, its versions with one, two and three fields, in a form that can be locked as
// a whole. `__cell` chooses the version, `__lock` disables the group around the form.

declare global {
  interface Window {
    __cell?: (shown: "one" | "two" | "three") => void;
    __lock?: (locked: boolean) => void;
  }
}

const Text = (props: { label: string; hint?: string; disabled?: boolean }) => (
  <Field label={props.label} hint={props.hint}>
    <Input name={props.label.toLowerCase()} disabled={props.disabled} />
  </Field>
);

export function Demo() {
  const [shown, setShown] = createSignal<"one" | "two" | "three">("one");
  const [locked, setLocked] = createSignal(false);
  onMount(() => {
    window.__cell = setShown;
    window.__lock = setLocked;
  });
  const Swap = () => (
    <Field.Swap
      shown={shown()}
      versions={{
        one: <Text label="Group" />,
        // the second field is disabled by itself
        two: (
          <>
            <Text label="Address" />
            <Text label="Key" hint="In one line" disabled />
          </>
        ),
        three: (
          <>
            <Text label="Host" />
            <Text label="Port" />
            <Text label="Path" />
          </>
        ),
      }}
    />
  );
  const cases = {
    alone: () => <Swap />,
    row: () => (
      <Field.Row>
        <Text label="Name" />
        <Swap />
      </Field.Row>
    ),
    pair: () => (
      <Field.Row pair>
        <Text label="Name" />
        <Swap />
      </Field.Row>
    ),
  };
  return (
    <Workspace>
      <Pane label="Source">
        <Section title="Source">
          <fieldset disabled={locked()}>
            <For each={Object.entries(cases)}>{([name, place]) => <div data-case={name}>{place()}</div>}</For>
          </fieldset>
        </Section>
      </Pane>
    </Workspace>
  );
}
