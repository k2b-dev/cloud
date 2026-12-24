import { isComposingKey } from "@k2b/stdlib/browser";
import {
  Button,
  Check,
  Choice,
  Field,
  Input,
  List,
  Notice,
  Row,
  Section,
  SectionBody,
  SegmentedControl,
  SignatureInput,
  type SignatureValue,
  Tools,
} from "@k2b/ui/v2";
import { createSignal, For, Match, Show, Switch } from "solid-js";
import { Screen, scene } from "./screen";

function NameField() {
  const [name, edit] = createSignal("");
  const [error, warn] = createSignal("");
  const [accepted, save] = createSignal(false);
  let input: HTMLInputElement | HTMLTextAreaElement | undefined;
  const submit = () => {
    if (!name().trim()) {
      warn("Enter your first and last name.");
      input?.focus();
    } else save(true);
  };
  return (
    <Screen title="Field" icon="forms" primary={{ label: "Check details", icon: "check", onClick: submit }}>
      <Section title="Contact details">
        <Field label="First and last name" required hint="Use a fictional name." error={error() || undefined}>
          <Input
            autocomplete="off"
            ref={(el) => {
              input = el;
            }}
            placeholder="Lina Vogt"
            value={name()}
            onInput={(text) => {
              edit(text);
              warn("");
              save(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !isComposingKey(e)) submit();
            }}
          />
        </Field>
      </Section>
      <Show when={accepted()}>
        <Notice tone="note">Details checked. No data was sent.</Notice>
      </Show>
    </Screen>
  );
}

function Notes() {
  const [value, save] = createSignal("");
  const [draft, edit] = createSignal("");
  return (
    <Screen title="Textarea" icon="align-left">
      <Section title="Inspection notes">
        <Field label="Note" optional="Optional">
          <Input multiline rows={3} value={draft()} onInput={edit} placeholder="What did you notice?" />
        </Field>
        <SectionBody separate>
          <Tools>
            <Button disabled={draft() === value()} onClick={() => edit(value())}>
              Cancel
            </Button>
            <Button variant="primary" icon="check" disabled={draft() === value()} onClick={() => save(draft())}>
              Save
            </Button>
          </Tools>
        </SectionBody>
      </Section>
      <Notice tone="note">{value() ? "Saved note · " + value() : "No saved note"}</Notice>
    </Screen>
  );
}

function Checkpoint() {
  const [answer, choose] = createSignal("Clear");
  const [verified, check] = createSignal(false);
  return (
    <Screen title="Choice" icon="circle-check">
      <Section title="Workshop">
        <Field label="Is the escape route clear?" required>
          <Choice name="exit" options={["Clear", "Obstructed", "Unable to check"]} value={answer()} onChange={choose} />
        </Field>
        <Check label="Checked by the team" checked={verified()} onChange={check} />
      </Section>
      <Notice tone="note">{answer() + " · " + (verified() ? "Checked" : "Not checked yet")}</Notice>
    </Screen>
  );
}

function Attendance() {
  const guests = [
    { name: "Lina Vogt", status: "Expected" },
    { name: "Ada Kern", status: "Inside" },
    { name: "Nora Pfeil", status: "Expected" },
  ];
  const [filter, choose] = createSignal("All");
  const [note, edit] = createSignal("");
  return (
    <Screen title="SegmentedControl" icon="switch-horizontal">
      <Section title="Guest list">
        <SectionBody>
          <SegmentedControl
            label="Filter guests"
            value={filter()}
            onChange={choose}
            options={["All", "Inside", "Expected"].map((label) => ({ label, value: label }))}
          />
        </SectionBody>
        <List>
          <For each={guests.filter((g) => filter() === "All" || g.status === filter())}>
            {(person) => <Row lines={[person.name, person.status]} avatar={{ name: person.name }} />}
          </For>
        </List>
      </Section>
      <Field label="Team note" hint="Change the filter to check that your draft stays here.">
        <Input value={note()} onInput={edit} placeholder="Two more guests expected" />
      </Field>
    </Screen>
  );
}

export function SampleSignature() {
  const [value, accept] = createSignal<SignatureValue | null>(null);
  return (
    <Screen title="SignatureInput" icon="signature">
      <Section title="Sign for a handover">
        <Field label="Signature" required hint="Use sample data only. This example does not save signatures.">
          <SignatureInput value={value()} onChange={accept} />
        </Field>
      </Section>
      <Show when={value()}>
        {(entry) => (
          <Notice tone="note">
            {entry().kind === "typed" ? "Name applied to the sample." : "Signature applied to the sample."} Confirm the receipt separately.
          </Notice>
        )}
      </Show>
    </Screen>
  );
}

export default function FormSamples() {
  return (
    <Switch>
      <Match when={scene() === "field"}>
        <NameField />
      </Match>
      <Match when={scene() === "textarea"}>
        <Notes />
      </Match>
      <Match when={scene() === "choice"}>
        <Checkpoint />
      </Match>
      <Match when={scene() === "segmentedcontrol"}>
        <Attendance />
      </Match>
      <Match when={scene() === "signatureinput"}>
        <SampleSignature />
      </Match>
    </Switch>
  );
}
