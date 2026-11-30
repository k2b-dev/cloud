import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Band, Bar, List, Nav, Pane, Row, Text, Workspace } from "../src/v2";

// A list with the page's top above it (a mirror's figure and its last sync) and a detail that opens and closes in
// place (`window.__k2Detail`): the top spans the list and the detail, and keeps its place whatever opens.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Detail?: (open: boolean) => void;
    __k2Start?: boolean;
    __k2Side?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("workspace-top: #root is missing");
const [open, setOpen] = createSignal(window.__k2Start ?? false);
window.__k2Detail = setOpen;
const rows = Array.from({ length: 40 }, (_, index) => `host-${String(index + 1).padStart(2, "0")}.werkstatt.example`);
render(
  () => (
    <Workspace
      sidebar={
        window.__k2Side ? (
          <Nav
            title="Administration"
            icon="settings"
            groups={[{ items: [{ label: "Hosts", icon: "server", href: "#", current: true }] }]}
          />
        ) : undefined
      }
      detail={open() ? 400 : undefined}
      top={
        <Band>
          <Text type="lead">41 Hosts aus FreeIPA</Text>
          <Text muted>Abgeglichen vor 12 Minuten · Zeitplan: alle 5 Minuten</Text>
        </Band>
      }
    >
      <Pane.Split>
        <Pane label="Hosts" width={open() ? { min: 360, default: 560 } : undefined}>
          <List label="Hosts">
            {rows.map((name) => (
              <Row icon="server" lines={[name]} href={`#${name}`} />
            ))}
          </List>
        </Pane>
        {open() ? (
          <Pane
            detail
            label="host-01.werkstatt.example"
            back={{ label: "Hosts", href: "#" }}
            head={<Bar start={<Text type="lead">host-01</Text>} />}
          >
            <Row lines={["Büro OG · Debian 13"]} />
          </Pane>
        ) : null}
      </Pane.Split>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
