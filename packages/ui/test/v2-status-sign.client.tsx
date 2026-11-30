import { render } from "solid-js/web";
import { Bar, Button, List, Pane, Row, Spark, StatusRow, Text, Workspace } from "../src/v2";

// A list of sources whose status row says how they stand (Pulse's sources): a sign of the state before the statement,
// two key figures after it, and a filter at the end. `window.__k2StatusSign` set before it holds the variant: "head"
// gives the pane a head, so the row stands in the head's block; "plain" leaves the figures and the sign out; "spark"
// is Mail's kept conversations: the lead, two figures and a spark of 30 days as the only part of the end.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2StatusSign?: string;
  }
}

const flags = (window.__k2StatusSign ?? "").split(" ");
const plain = flags.includes("plain");
const spark = flags.includes("spark");
const days = Array.from({ length: 30 }, (_, day) => (day * 7) % 11);
const root = document.getElementById("root");
if (!root) throw new Error("status-sign: #root is missing");
render(
  () => (
    <Workspace>
      <Pane
        label="Quellen"
        head={
          flags.includes("head") ? (
            <Bar
              start={
                <Text type="row" weight="strong">
                  Quellen
                </Text>
              }
            />
          ) : undefined
        }
        status={
          spark ? (
            <StatusRow
              lead="214 aufbewahrte Unterhaltungen"
              select={{ label: "Alle auswählen" }}
              facts={[
                { value: 38, after: "neu in 30 Tagen" },
                { before: "zuletzt", value: "gestern", after: "von Jana Petersen" },
              ]}
              filters={<Spark values={days} label="Aufbewahrt je Tag, 30 Tage" />}
            />
          ) : (
            <StatusRow
              status={plain ? undefined : "warn"}
              lead="2 Quellen brauchen dich"
              facts={
                plain
                  ? undefined
                  : [
                      { value: 14, after: "aktuell" },
                      { before: "zuletzt", value: "vor 5 Min." },
                    ]
              }
              filters={
                <>
                  <Button icon="filter" pressed={false}>
                    Fehler
                  </Button>
                  <Button icon="plus">Neue Quelle</Button>
                </>
              }
            />
          )
        }
      >
        <List>
          <Row lines={["Buchhaltung", "aktuell"]} icon="database" />
          <Row lines={["Lager", "Fehler beim Abruf"]} icon="database" />
        </List>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
