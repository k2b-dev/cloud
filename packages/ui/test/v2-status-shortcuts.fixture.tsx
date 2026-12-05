import { Button, List, menuKeys, Pane, Row, StatusRow, Workspace } from "../src/v2";

/**
 * A column of categories whose status row names the column's keys at its end, before a filter: ↑ ↓ choose, → ← open
 * and close a level, ⌘ ↵ (Strg + ↵ elsewhere) takes the chosen one. `long` gives it a long lead and two figures, which
 * keep their whole width before any shortcut takes room.
 */
export const Fixture = (props: { long?: boolean }) => (
  <Workspace>
    <Pane
      label="Kategorien"
      status={
        <StatusRow
          lead={props.long ? "128 Kategorien ohne Zuordnung in drei Lagern" : "15 Kategorien"}
          facts={
            props.long
              ? [
                  { value: 12, after: "neu" },
                  { before: "zuletzt", value: "gestern" },
                ]
              : undefined
          }
          shortcuts={[
            { keys: [menuKeys("arrowup"), menuKeys("arrowdown")], label: "Wählen" },
            { keys: [menuKeys("arrowright"), menuKeys("arrowleft")], label: "Auf- und zuklappen" },
            { keys: menuKeys("mod+enter"), label: "Übernehmen" },
          ]}
          filters={
            <Button icon="filter" pressed={false}>
              Leere
            </Button>
          }
        />
      }
    >
      <List>
        <Row lines={["Holz"]} icon="package" />
        <Row lines={["Beschläge"]} icon="package" />
      </List>
    </Pane>
  </Workspace>
);
