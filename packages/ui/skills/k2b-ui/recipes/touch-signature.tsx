// Recipe: apply a signature to a receipt, then confirm the receipt separately.
// This example keeps only an in-memory form draft. The application owns the visit and the save.
import {
  Bar,
  Empty,
  Facts,
  Field,
  Illustration,
  List,
  Notice,
  Pane,
  Row,
  Section,
  SignatureInput,
  type SignatureValue,
  Text,
  Workspace,
} from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";

const items = [
  { id: "R 4382", name: "Stoneware vase" },
  { id: "R 4381", name: "Brass lamp" },
];

export default function Receipt() {
  const [signature, accept] = createSignal<SignatureValue | null>(null);
  const [confirmed, finish] = createSignal(false);
  function confirm() {
    if (!signature()) return;
    accept(null);
    finish(true);
  }
  return (
    <Workspace
      touch
      primary={
        confirmed()
          ? { label: "New example", icon: "refresh", onClick: () => finish(false) }
          : { label: "Confirm receipt", icon: "check", disabled: !signature(), onClick: confirm }
      }
    >
      <Pane label="Receipt" head={<Bar start={<Text type="lead">Receipt</Text>} />}>
        <Show
          when={!confirmed()}
          fallback={
            <Empty
              fill
              illustration={<Illustration name="done" />}
              title="Thank you."
              text="This example did not send or store a signature."
            />
          }
        >
          <Section title="Check your items">
            <Facts
              items={[
                { label: "Receipt", value: "H 2841" },
                { label: "Recipient", value: "Lina Vogt" },
              ]}
            />
            <List label="Items">
              <For each={items}>{(item) => <Row icon="package" lines={[item.name, item.id]} />}</For>
            </List>
          </Section>
          <Section title="Confirm that you received both items">
            <Field label="Signature" required hint="Use sample data only. You can review or remove the signature before confirming.">
              <SignatureInput value={signature()} onChange={accept} allowTyped />
            </Field>
            <Notice tone="note">Sign anywhere in the full-screen view. Done returns to the receipt.</Notice>
          </Section>
        </Show>
      </Pane>
    </Workspace>
  );
}
