import { Avatar, Chip, Icon, Pane, Row, Text, VirtualList, Workspace } from "../src/v2";

const entries = Array.from({ length: 60 }, (_, index) => index);
const tag = "Jahresabschluss".repeat(12);

export function Demo() {
  return (
    <Workspace detail detailEmpty={{ widen: true }}>
      <Pane.Split>
        <Pane label="Posteingang" width={{ min: 320, default: 432 }}>
          <VirtualList
            label="Unterhaltungen"
            lines={3}
            items={entries}
            rowKey={String}
            row={(item) => (
              <Row
                href={`#entry-${item()}`}
                avatar={{ name: "Karla Beispiel" }}
                select={{ selected: false, active: false, onChange: () => {} }}
                lines={["Karla Beispiel", "Rückfrage zum Angebot", "Liegt die letzte Fassung vor?"]}
                meta="4"
                time="26. Sept. 2025"
                marks={
                  <>
                    {item() % 4 === 2 ? (
                      <Text tone="draft">Entwurf</Text>
                    ) : item() % 4 === 3 ? (
                      <Text tone="draft">Noch ausstehende Bestätigung der Rückfrage zum Angebot</Text>
                    ) : (
                      <Chip tag>{tag}</Chip>
                    )}
                    {item() % 4 !== 0 && (
                      <>
                        <Icon name="paperclip" label="Anhang" />
                        <Icon name="lock" label="Gesperrt" />
                        <Avatar name="Felix Kurz" />
                      </>
                    )}
                  </>
                }
              />
            )}
          />
        </Pane>
      </Pane.Split>
    </Workspace>
  );
}
