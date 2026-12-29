import { createSignal, For, onMount } from "solid-js";
import { Dynamic } from "solid-js/web";
import { Check, Field, Input, Pane, Section, Workspace } from "../src/v2";

// Field.Swap alone and as a cell of a row, its versions with one, two and three fields, in a form that can be locked as
// a whole. `__cell` chooses the version, `__lock` disables the group around the form. Then every kind of single field
// beside a label that wraps, once directly in the row and once as a version; `__line` chooses it.

declare global {
  interface Window {
    __cell?: (shown: "one" | "two" | "three") => void;
    __lock?: (locked: boolean) => void;
    __line?: (kind: "short" | "long" | "box") => void;
  }
}

const Text = (props: { label: string; hint?: string; disabled?: boolean }) => (
  <Field label={props.label} hint={props.hint}>
    <Input name={props.label.toLowerCase()} disabled={props.disabled} />
  </Field>
);

const singles = {
  short: () => (
    <Field label="Group" hint="Any" action={{ label: "Reset", onClick: () => {} }}>
      <Input name="group" />
    </Field>
  ),
  long: () => (
    <Field label="The group of people who may read what this source sends to us every day" action={{ label: "Reset", onClick: () => {} }}>
      <Input name="readers" />
    </Field>
  ),
  box: () => (
    <Field hint="At six">
      <Check label="Every day" />
    </Field>
  ),
};

export function Demo() {
  const [shown, setShown] = createSignal<"one" | "two" | "three">("one");
  const [locked, setLocked] = createSignal(false);
  const [line, setLine] = createSignal<keyof typeof singles>("short");
  onMount(() => {
    window.__cell = setShown;
    window.__lock = setLocked;
    window.__line = setLine;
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
        <Section title="Lines">
          <For each={[false, true]}>
            {(pair) => (
              <>
                <div data-line="field">
                  <Field.Row pair={pair}>
                    <Text label="The name under which everybody in the workshop finds this source again after a year" />
                    <Dynamic component={singles[line()]} />
                  </Field.Row>
                </div>
                <div data-line="version">
                  <Field.Row pair={pair}>
                    <Text label="The name under which everybody in the workshop finds this source again after a year" />
                    <Field.Swap shown={line()} versions={{ short: singles.short(), long: singles.long(), box: singles.box() }} />
                  </Field.Row>
                </div>
              </>
            )}
          </For>
        </Section>
      </Pane>
    </Workspace>
  );
}
