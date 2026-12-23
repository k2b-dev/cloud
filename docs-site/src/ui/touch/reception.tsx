import { List, Notice, Row, Section } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { Guest } from "./guest";
import { Review, type Task, type Visit } from "./handover";
import { replaceScene, Screen, scene, workflow } from "./screen";
import { inventory } from "./stock";

export function sample(task: Task = "sign"): Visit {
  return { task, items: task === "contact" ? [] : inventory().slice(0, 2) };
}
function example(key: string): Visit | undefined {
  if (key === "contact") return sample("contact");
  if (key === "receipt") return sample();
  if (key === "signature" || key === "pen-test" || key === "outage" || key === "unconfirmed" || key === "revision") {
    return {
      ...sample(),
      start: key === "pen-test" ? "pen" : "signature",
      outcome: key === "outage" ? "rejected" : key === "unconfirmed" ? "unknown" : key === "revision" ? "changed" : "saved",
    };
  }
}
export default function Reception() {
  const [review, check] = createSignal<Visit>();
  const [visit, begin] = createSignal<Visit | undefined>(example(scene()));
  function resume() {
    begin(undefined);
    if (workflow) replaceScene("reception");
  }
  return (
    <Show
      keyed
      when={visit()}
      fallback={
        <Screen title={workflow ? "Reception" : "Handover"} icon="signature">
          <Section title="For the team">
            <List>
              <Row
                icon="user"
                lines={["Collect contact details", "Ask for a name and a way to get in touch."]}
                onOpen={() => check(sample("contact"))}
              />
              <Row icon="signature" lines={["Sign for a handover", "Check the items and sign for them."]} onOpen={() => check(sample())} />
              <Row
                icon="file-check"
                lines={["Confirm a drop-off", "Check the receipt without signing."]}
                onOpen={() => check(sample("confirm"))}
              />
            </List>
          </Section>
          <Section title="Try a different outcome">
            <List>
              <Row icon="refresh" lines={["Save rejected", "Keep the signature and try again."]} onOpen={() => begin(example("outage"))} />
              <Row icon="cloud-off" lines={["Reply lost", "Check the same attempt."]} onOpen={() => begin(example("unconfirmed"))} />
              <Row
                icon="file-description"
                lines={["Receipt changed", "Read the new revision and sign again."]}
                onOpen={() => begin(example("revision"))}
              />
            </List>
          </Section>
          <Notice tone="note">This example uses fictional data and simulates team sign-in.</Notice>
          <Show keyed when={review()}>
            {(task) => (
              <Review
                visit={task}
                cancel={() => check(undefined)}
                start={() => {
                  check(undefined);
                  begin(task);
                }}
              />
            )}
          </Show>
        </Screen>
      }
    >
      {(task) => <Guest visit={task} resume={resume} />}
    </Show>
  );
}
