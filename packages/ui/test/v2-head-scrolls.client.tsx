import { render } from "solid-js/web";
import DeliveryRecord from "../skills/k2b-ui/recipes/record-scroll";
import { attachWorkspaces, Button, Dialog, List, Menu, Pane, RecordHead, Row, Workspace } from "../src/v2";

declare global {
  interface Window {
    __k2Live?: boolean;
    /**
     * `render`: an island that Solid makes in the browser; `attach`: a server page that only attaches its workspace;
     * `sheet`: a phone's sheet that asks for a head that scrolls away, which it does not take; `dialog`: a record whose
     * deed opens a dialog; `split`: a record beside its list, with its way back, as a list and its detail stand.
     */
    __headLive: "render" | "attach" | "sheet" | "dialog" | "split";
  }
}

// The recipe of src/v2/head-scrolls.browser.test.ts made live: made anew by Solid in the browser, or the server's page attached.
const root = document.getElementById("root");
if (!root) throw new Error("head-scrolls: #root is missing");
if (window.__headLive === "render") {
  root.replaceChildren();
  render(() => <DeliveryRecord />, root);
} else if (window.__headLive === "dialog") {
  root.replaceChildren();
  render(
    () => (
      <Workspace>
        <Pane
          headScrolls
          label="Einlieferung EL-2611-00038"
          head={
            <RecordHead
              name="Einlieferung EL-2611-00038"
              facts={[
                { label: "Stand", value: "Teilweise im Verkauf" },
                { label: "Listen", value: "2 von 3 fertig" },
              ]}
              actions={
                <Button onClick={() => void Dialog.confirm({ title: "Einlieferung stornieren?", confirm: "Stornieren" })}>
                  Stornieren
                </Button>
              }
            />
          }
        >
          <List label="Listen">
            {Array.from({ length: 30 }, (_, index) => (
              <Row lines={[`BR4${index}`, "Fertig"]} />
            ))}
          </List>
        </Pane>
      </Workspace>
    ),
    root,
  );
} else if (window.__headLive === "split") {
  root.replaceChildren();
  render(
    () => (
      <Workspace>
        <Pane.Split>
          <Pane label="Einlieferungen">
            <List label="Einlieferungen">
              <Row lines={["EL-2611-00038", "Teilweise im Verkauf"]} />
            </List>
          </Pane>
          <Pane
            detail
            headScrolls
            label="Einlieferung EL-2611-00038"
            back={{ label: "Einlieferungen", href: "#einlieferungen" }}
            head={
              <RecordHead
                name="Einlieferung EL-2611-00038"
                facts={[{ label: "Stand", value: "Teilweise im Verkauf" }]}
                actions={
                  <>
                    <Button icon="archive" drop>
                      Archivieren
                    </Button>
                    <Button icon="printer">Laufzettel</Button>
                    <Menu label="Weitere Aktionen" items={[{ label: "Stornieren", icon: "x" }]} />
                  </>
                }
              />
            }
          >
            <List label="Listen">
              {Array.from({ length: 40 }, (_, index) => (
                <Row lines={[`BR4${index}`, "Fertig"]} />
              ))}
            </List>
          </Pane>
        </Pane.Split>
      </Workspace>
    ),
    root,
  );
} else if (window.__headLive === "sheet") {
  root.replaceChildren();
  render(
    () => (
      <Workspace>
        <Pane
          detail
          phone="sheet"
          headScrolls
          label="Einlieferung EL-2611-00038"
          back={{ label: "Einlieferungen", href: "#einlieferungen" }}
          head={<RecordHead name="Einlieferung EL-2611-00038" facts={[{ label: "Stand", value: "Teilweise im Verkauf" }]} />}
        >
          <List label="Listen">
            {Array.from({ length: 30 }, (_, index) => (
              <Row lines={[`BR4${index}`, "Fertig"]} />
            ))}
          </List>
        </Pane>
      </Workspace>
    ),
    root,
  );
} else attachWorkspaces();
window.__k2Live = true;
