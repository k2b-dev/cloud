import { Button, Dialog, Facts, List, Notice, Row, Tools } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import { thumbnail } from "./art";
import type { Item } from "./stock";

export type Task = "contact" | "sign" | "confirm";
export type Outcome = "saved" | "rejected" | "unknown" | "missing" | "changed";
export type Visit = { task: Task; items: readonly Item[]; outcome?: Outcome; start?: "signature" | "pen" };

export function Summary(props: { items: readonly Item[]; revision?: number }) {
  return (
    <>
      <Facts
        items={[
          { label: "Owner", value: props.items[0]?.owner },
          { label: "Receipt", value: "H 2841 · Revision " + (props.revision ?? 1) },
        ]}
      />
      <List label="Items">
        <For each={props.items}>
          {(item) => <Row mark={{ icon: "package", image: thumbnail(item.kind) }} lines={[item.name, item.code]} />}
        </For>
      </List>
    </>
  );
}

export function Review(props: { visit: Visit; cancel: () => void; start: () => void }) {
  const canProceed = () =>
    props.visit.task === "contact" ||
    (!!props.visit.items.length &&
      props.visit.items.every((item) => !item.done && !item.hold && item.owner === props.visit.items[0].owner));
  return (
    <Dialog
      open
      title="Review handover"
      onOpenChange={props.cancel}
      foot={
        <Tools>
          <Button onClick={props.cancel}>Cancel</Button>
          <Show when={canProceed()}>
            <Button variant="primary" icon="arrow-right" onClick={props.start}>
              Hand over
            </Button>
          </Show>
        </Tools>
      }
    >
      <Show when={canProceed()} fallback={<Notice tone="warn">Select available items for one owner at a time.</Notice>}>
        <Notice tone="note">The guest will see only this task. The team must sign in again to return.</Notice>
      </Show>
      <Show
        when={props.visit.task !== "contact"}
        fallback={
          <List>
            <Row lines={["Contact details", "Name, email address and optional phone number"]} icon="user" />
          </List>
        }
      >
        <Summary items={props.visit.items} />
      </Show>
    </Dialog>
  );
}
