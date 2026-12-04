import { Button, List, Menu, Pane, RecordHead, Row, Workspace } from "../src/v2";

export type FoldFixtureProps = {
  /** The record's name: short, or long enough that its deeds no longer fit beside it. */
  name: string;
  /** The record is a detail with its way back, as on a list's page. */
  back?: boolean;
  /** The deeds without a menu of their own: the head and its line each show a "…" of their own for what folds. */
  noMenu?: boolean;
};

// A record's head with more deeds than fit beside a long name (src/v2/record-head-fold.browser.test.ts), in a pane whose
// head scrolls away, so its line folds as well. Drawn in the browser, or on the server and hydrated.
export const Fixture = (props: FoldFixtureProps) => (
  <Workspace>
    <Pane
      headScrolls
      detail={props.back}
      back={props.back ? { label: "Alarme", href: "#alarme" } : undefined}
      label="Alarm"
      head={
        <RecordHead
          mark={{ icon: "alert-triangle", color: "#b45309" }}
          name={props.name}
          meta="Gateway · seit 09:12"
          facts={[{ label: "Stand", value: "offen" }]}
          actions={
            <>
              <Button icon="check">Bestätigen</Button>
              <Button icon="bell-off">Stummschalten</Button>
              <Button icon="share">Teilen</Button>
              <Button icon="pencil">Bearbeiten</Button>
              {props.noMenu ? null : <Menu label="Weitere Aktionen" items={[{ label: "Löschen", icon: "trash" }]} />}
            </>
          }
        />
      }
    >
      <List label="Ereignisse">
        {Array.from({ length: 40 }, (_, index) => (
          <Row lines={[`Ereignis ${index + 1}`, "Gateway"]} />
        ))}
      </List>
    </Pane>
  </Workspace>
);
