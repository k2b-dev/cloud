import { createSignal, onMount } from "solid-js";
import { Button, Check, Field, Input, Pane, Rating, Section, Select, Workspace } from "../src/v2";

// Two and three versions in one place, low and high ones in turn: whichever shows, others that are taller and shorter
// lie before and after it. `__show` chooses. Every word of a version starts with its name.

type Pair = "low" | "high";
type Trio = "first" | "second" | "third";

declare global {
  interface Window {
    __show?: (pair: "low" | "high", trio: "first" | "second" | "third") => void;
  }
}

const Low = (props: { name: string }) => (
  <Field label={`${props.name} text`}>
    <Input />
  </Field>
);
const High = (props: { name: string }) => (
  <>
    <Field label={`${props.name} stars`}>
      <Rating value={3} />
    </Field>
    <Field label={`${props.name} list`}>
      <Select options={["One", "Two"]} value="One" />
    </Field>
    <Field label={`${props.name} lines`}>
      <Input multiline />
    </Field>
    <Field>
      <Check label={`${props.name} box`} />
    </Field>
    <Button>{`${props.name} button`}</Button>
  </>
);

export function Demo() {
  const [pair, setPair] = createSignal<Pair>("low");
  const [trio, setTrio] = createSignal<Trio>("first");
  onMount(() => {
    window.__show = (pair, trio) => {
      setPair(pair);
      setTrio(trio);
    };
  });
  return (
    <Workspace>
      <Pane label="Source">
        <Section title="Two and three">
          <Button>Before</Button>
          <Field.Swap shown={pair()} versions={{ low: <Low name="low" />, high: <High name="high" /> }} />
          <Field.Swap
            shown={trio()}
            versions={{ first: <Low name="first" />, second: <High name="second" />, third: <Low name="third" /> }}
          />
          <Button>After</Button>
        </Section>
      </Pane>
    </Workspace>
  );
}
