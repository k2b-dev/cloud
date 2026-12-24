import { Button, Chip, Dialog, Facts, List, Row } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import { Screen } from "./screen";

const guests = ["Ada Kern", "Leonie von der Linden-Westerfeld", "Samir Hahn", "Nora Pfeil"];
export default function TicketRows() {
  const [inside, admit] = createSignal(["Ada Kern"]);
  const [guest, open] = createSignal<string>();
  return (
    <Screen title="Row" icon="user-circle">
      <List label="Guests">
        <For each={guests}>
          {(name, i) => (
            <Row
              mark={{ icon: "ticket" }}
              lines={[name, "E-" + (1264 + i())]}
              strong
              marks={<Chip status={inside().includes(name) ? "ok" : "open"}>{inside().includes(name) ? "Inside" : "Expected"}</Chip>}
              end={<Button label={"Details for " + name} variant="ghost" icon="chevron-right" onClick={() => open(name)} />}
            />
          )}
        </For>
      </List>
      <Show when={guest()}>
        {(name) => (
          <Dialog
            open
            title={name()}
            onOpenChange={() => open(undefined)}
            foot={
              <Show when={!inside().includes(name())} fallback={<Button onClick={() => open(undefined)}>Done</Button>}>
                <Button
                  variant="primary"
                  icon="check"
                  onClick={() => {
                    admit([...inside(), name()]);
                    open(undefined);
                  }}
                >
                  Admit
                </Button>
              </Show>
            }
          >
            <Facts
              items={[
                { label: "Ticket", value: "E-" + (1264 + guests.indexOf(name())) },
                { label: "Status", value: inside().includes(name()) ? "Inside" : "Expected" },
              ]}
            />
          </Dialog>
        )}
      </Show>
    </Screen>
  );
}
