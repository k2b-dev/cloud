import { Bar, Button, Menu, Pane, RecordHead, Tabs, Text, Workspace } from "../src/v2";

/**
 * A record's head with every slot that takes JSX, as a pane's head (`actions`, `problem`, `tabs`) and in the start of a
 * head bar (`switcher`), made on the server and hydrated (src/v2/record-head-hydration.browser.test.ts, #5378).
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
        label="Chat"
        head={
          <Bar
            start={
              <RecordHead
                name="Werkstatt"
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
