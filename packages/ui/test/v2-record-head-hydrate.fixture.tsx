import { Bar, Button, Menu, Pane, RecordHead, Tabs, Text, Workspace } from "../src/v2";

/**
 * A record's head with every slot that takes JSX, as a pane's head (`actions`, `problem`, `tabs`), as the head of a pane
 * whose head scrolls away (its line has its own deeds) and in the start of a head bar (`switcher`), made on the server
 * and hydrated (src/v2/record-head-hydration.browser.test.ts, #5378).
 */
export const Fixture = () => (
  <Workspace>
    <Pane.Split>
      <Pane
        label="Einlieferung"
        head={
          <RecordHead
            name="Einlieferung EL-2611-00038"
            facts={[{ label: "Stand", value: "offen" }]}
            actions={
              <>
                <Button icon="printer">Laufzettel</Button>
                <Menu label="Weitere Aktionen" items={[{ label: "Stornieren", icon: "x" }]} />
              </>
            }
            problem={
              <>
                Eine Nummer fehlt. <Text href="#klaeren">Klären</Text>
              </>
            }
            tabs={
              <Tabs
                label="Bereiche"
                items={[
                  { label: "Übersicht", current: true },
                  { label: "Artikel", count: 34 },
                ]}
              />
            }
          />
        }
      />
      <Pane
        label="Auftrag"
        headScrolls
        head={
          <RecordHead
            name="Auftrag A-2612-00007"
            meta={
              <>
                Auftrag von <Text href="#customer">Lea Sommer</Text>
              </>
            }
            facts={[{ label: "Stand", value: "in Arbeit" }]}
            actions={<Button icon="tag">Etikett</Button>}
            problem={
              <>
                Ein Preis fehlt. <Text href="#pruefen">Prüfen</Text>
              </>
            }
            tabs={
              <Tabs
                label="Teile"
                items={[
                  { label: "Positionen", current: true },
                  { label: "Verlauf", count: 3 },
                ]}
              />
            }
          />
        }
      />
      <Pane
        label="Chat"
        head={
          <Bar
            start={
              <RecordHead
                name="Werkstatt"
                meta={<Text href="#company">Bau AG</Text>}
                switcher={
                  <Menu variant="text" label="Thread" items={[{ label: "Allgemein", onClick: () => {} }]}>
                    Allgemein
                  </Menu>
                }
              />
            }
          />
        }
      />
    </Pane.Split>
  </Workspace>
);
