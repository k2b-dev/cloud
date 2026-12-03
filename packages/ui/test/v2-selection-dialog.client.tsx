import { For } from "solid-js";
import { render } from "solid-js/web";
import { Button, Dialog, Pane, Row, SelectionBar, Text, Workspace } from "../src/v2";

// A list in a dialog with what is chosen in it, the dialog in a wide pane (test of src/v2/selection-dialog.browser.test.ts):
// its bar measures the dialog, not the pane around it, and stands above the dialog's foot. `window.__k2Rows`, set
// before the fixture mounts, is how many entries the list has (3 by default).

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Rows?: number;
  }
}

const things = ["Stuhl Eiche", "Tisch Nussbaum", "Lampe Messing", "Regal Kiefer", "Sessel Leder", "Spiegel Gold"];
const root = document.getElementById("root");
if (!root) throw new Error("selection-dialog: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Retouren">
        <Text>Retouren</Text>
        <Dialog
          title="Retouren prüfen"
          open
          onOpenChange={() => {}}
          foot={
            <>
              <Button>Abbrechen</Button>
              <Button variant="primary">Fertig</Button>
            </>
          }
        >
          <For each={Array.from({ length: window.__k2Rows ?? 3 }, (_, index) => index)}>
            {(index) => <Row lines={[`R-${1042 + index} · ${things[index % things.length]}`]} />}
          </For>
          <SelectionBar
            count={3}
            all={{ total: 12, selected: false, onSelect: () => {} }}
            actions={[
              { label: "Geprüft", icon: "checks", primary: true, onClick: () => {} },
              { label: "Drucken", icon: "printer", onClick: () => {} },
              { label: "Etikett erstellen", icon: "tag", onClick: () => {} },
            ]}
            more={[{ label: "Ablehnen", icon: "ban", danger: true, onClick: () => {} }]}
            onClear={() => {}}
          />
        </Dialog>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
