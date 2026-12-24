import { Button, Inline, List, Notice, Row, Section, SectionBody, Steps } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import { back, navigate, Screen, scene } from "./screen";

const checkpoints = ["Clear exit", "Extinguisher", "First aid", "Wrap-up"];
export default function NavigationSample() {
  const [step, go] = createSignal(0);
  const [visited, record] = createSignal(0);
  function next() {
    const target = step() + 1;
    record(Math.max(visited(), target));
    go(target);
  }
  return (
    <Show
      when={scene() === "steps"}
      fallback={
        <Screen title="Menu" icon="menu-2" back={() => back("list")}>
          <Notice tone="note">Open the menu at the bottom left to find a component. Back takes you to the list.</Notice>
          <List label="Shortcuts">
            <Row icon="list" lines={["List", "Select a person or open the detail."]} onOpen={() => navigate("list")} />
            <Row icon="signature" lines={["SignatureInput", "Sign or enter a name."]} onOpen={() => navigate("signatureinput")} />
          </List>
        </Screen>
      }
    >
      <Screen title="Steps" icon="route">
        <Section
          title={step() === checkpoints.length ? "Round complete" : step() + 1 + " of " + checkpoints.length + " · " + checkpoints[step()]}
        >
          <Steps
            label="Checkpoints"
            items={checkpoints.map((label, i) => ({ label, state: i === step() ? "now" : i < visited() ? "done" : "next" }))}
          />
          <SectionBody separate>
            <Inline wrap>
              <Button icon="arrow-left" disabled={!step()} onClick={() => go(step() - 1)}>
                Previous
              </Button>
              <Show
                when={step() < checkpoints.length}
                fallback={
                  <Button
                    onClick={() => {
                      go(0);
                      record(0);
                    }}
                  >
                    New round
                  </Button>
                }
              >
                <Button variant="primary" icon="arrow-right" onClick={next}>
                  Next
                </Button>
              </Show>
            </Inline>
          </SectionBody>
        </Section>
        <Show when={visited()}>
          <Section title="Completed">
            <List>
              <For each={checkpoints.slice(0, visited())}>{(name, i) => <Row lines={[name]} icon="check" onOpen={() => go(i())} />}</For>
            </List>
          </Section>
        </Show>
      </Screen>
    </Show>
  );
}
