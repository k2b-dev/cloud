import { render } from "solid-js/web";
import { Button, List, Pane, RecordHead, Row, Section, Workspace } from "../src/v2";

// A record's head with a deed under its facts (src/v2/record-head-deeds.browser.test.ts): an open shared link, as the
// approved Files mockup draws it, with its facts, "Widerrufen" in the row under them, its own deeds ("Kopieren" and
// the way out) and a column of accesses long enough for the head to condense. `__deedsName` names the record,
// `__deedsCondense` lets the head condense, `__deedsRevoked` counts the presses of "Widerrufen".

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __deedsName?: string;
    __deedsCondense?: boolean;
    __deedsRevoked?: number;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("record-head-deeds: #root is missing");
window.__deedsRevoked = 0;
render(
  () => (
    <Workspace>
      <Pane
        label="Freigabe"
        head={
          <RecordHead
            condense={window.__deedsCondense ?? false}
            mark={{ icon: "link", color: "#2563eb" }}
            name={window.__deedsName ?? "Front für Kundin"}
            meta="Download-Link · von dir am 01.12.2026"
            facts={[
              { label: "Gültig bis", value: "15.12.2026" },
              { label: "Aufrufe", value: "3 aus 2 Netzen" },
              { label: "Passwort", value: "keins" },
            ]}
            deeds={
              <Button danger icon="link-off" onClick={() => (window.__deedsRevoked = (window.__deedsRevoked ?? 0) + 1)}>
                Widerrufen
              </Button>
            }
            actions={
              <>
                <Button icon="copy">Kopieren</Button>
                <Button icon="x" variant="ghost" label="Schließen" closes />
              </>
            }
          />
        }
      >
        <Pane.Split>
          <Pane label="Inhalt">
            <Section title="Inhalt">
              <p>Ansicht Front Eiche.jpg</p>
            </Section>
          </Pane>
          <Pane label="Aufrufe" width={{ min: 360, default: 560 }}>
            <List label="Aufrufe">
              {Array.from({ length: 40 }, (_, index) => (
                <Row lines={[`Aufruf ${index + 1}`, "aus dem Netz der Werkstatt"]} />
              ))}
            </List>
          </Pane>
        </Pane.Split>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
