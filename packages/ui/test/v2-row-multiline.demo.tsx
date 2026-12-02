import { For } from "solid-js";
import { Icon, List, Pane, Row, Workspace } from "../src/v2";

export function Demo() {
  return (
    <Workspace>
      <Pane label="Angebote">
        <For each={[false, true]}>
          {(lead) => (
            <List label={lead ? "Mit Zeichen" : "Ohne Zeichen"}>
              <For each={[2, 3, "no-time"] as const}>
                {(lines) => (
                  <Row
                    icon={lead ? "file-invoice" : undefined}
                    lines={
                      lines === 2
                        ? ["Kundenkonto Hauptsitz", "Angebot versendet"]
                        : ["Kundenkonto Hauptsitz", "Angebot versendet", "Antwort wird erwartet"]
                    }
                    time={lines === "no-time" ? undefined : lines === 2 ? "12:45" : "1.280,00 €"}
                    marks={
                      <>
                        <Icon name="paperclip" />
                        <Icon name="star" />
                      </>
                    }
                    action={{ label: "Ansehen", icon: "eye", onClick: () => undefined }}
                  />
                )}
              </For>
            </List>
          )}
        </For>
      </Pane>
    </Workspace>
  );
}
