import { For } from "solid-js";
import { Chip, Icon, List, Menu, Pane, Row, Text, Workspace } from "../src/v2";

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
        {/* a domain: three lines, worded marks and a menu after the action (Core's domains) */}
        <List label="Domains">
          <For each={[false, true]}>
            {(failed) => (
              <Row
                icon="world"
                lines={["workshop.example.org", "Primäre Domain", "Geprüft vor 12 Minuten"]}
                marks={
                  failed ? (
                    <>
                      <Chip status="bad">DNS fehlgeschlagen</Chip>
                      <Chip status="bad">Zertifikat fehlgeschlagen</Chip>
                    </>
                  ) : (
                    <Text>● Erreichbar</Text>
                  )
                }
                action={{ label: "Prüfen", icon: "refresh", onClick: () => undefined }}
                end={<Menu label="Mehr" items={[]} />}
              />
            )}
          </For>
        </List>
      </Pane>
    </Workspace>
  );
}
