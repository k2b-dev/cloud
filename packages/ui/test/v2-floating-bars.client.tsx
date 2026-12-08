import { render } from "solid-js/web";
import { ActionBar, Button, Pane, Popover, SelectionBar, Text, UnsavedBar, Workspace } from "../src/v2";

// The floating bars side by side, each in a pane of its own: what is chosen, unsaved changes, and the actions on one
// thing, and an app's own floating toolbar (`k2-floatbar`) with a popover whose button keeps the popover's colours
// (test of their one look, src/v2/floating-bars.browser.test.ts).

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("floating-bars: #root is missing");
render(
  () => (
    <Workspace>
      <Pane.Split>
        <Pane label="Auswahl" width={{ min: 420, default: 480 }}>
          <Text>Retouren</Text>
          <SelectionBar
            count={7}
            all={{ total: 24, selected: false, onSelect: () => {} }}
            actions={[
              { label: "Geprüft", icon: "checks", primary: true, onClick: () => {} },
              { label: "Drucken", icon: "printer", onClick: () => {} },
            ]}
            more={[{ label: "Ablehnen", icon: "ban", danger: true, onClick: () => {} }]}
            onClear={() => {}}
          />
        </Pane>
        <Pane label="Einstellungen" width={{ min: 420, default: 480 }}>
          <Text>Space</Text>
          <UnsavedBar changes={{ count: () => 1, discard: () => {}, save: async () => {} }} />
        </Pane>
        <Pane label="Vorschau">
          <Text>Angebot Küche Lindqvist</Text>
          {/* an app's own floating toolbar: 32 px controls 6 px inside 44 px, concentric */}
          <div
            class="k2-floatbar"
            role="toolbar"
            aria-label="Werkzeuge"
            style={{
              display: "inline-flex",
              "align-self": "flex-start",
              width: "max-content",
              "align-items": "center",
              gap: "2px",
              height: "44px",
              padding: "0 6px",
              "box-sizing": "border-box",
              "border-radius": "calc(var(--k2-r-control) + 6px)",
            }}
          >
            <Button icon="bold" label="Fett" />
            <Popover label="Mehr" content={<Button>Im Popover</Button>} />
            {/* a bar inside a popover of the bar: it starts its own scope, its button keeps the bar's colours and size */}
            <Popover
              label="Werkzeugleiste"
              content={
                <div
                  class="k2-floatbar"
                  role="toolbar"
                  aria-label="Innere Werkzeuge"
                  style={{ display: "inline-flex", "align-items": "center", height: "44px", padding: "0 6px", "box-sizing": "border-box" }}
                >
                  <Button>Innen</Button>
                </div>
              }
            />
          </div>
          {/* the same toolbar in a dialog: its own buttons keep the bar's colours, the popover in it keeps its own */}
          <div role="dialog" aria-label="Dialog" style={{ display: "flex", "flex-direction": "column" }}>
            <div
              class="k2-floatbar"
              role="toolbar"
              aria-label="Werkzeuge im Dialog"
              style={{
                display: "inline-flex",
                "align-self": "flex-start",
                width: "max-content",
                "align-items": "center",
                gap: "2px",
                height: "44px",
                padding: "0 6px",
                "box-sizing": "border-box",
                "border-radius": "calc(var(--k2-r-control) + 6px)",
              }}
            >
              <Button icon="italic" label="Kursiv" />
              <Popover label="Mehr im Dialog" content={<Button>Im Dialog-Popover</Button>} />
            </div>
          </div>
          <ActionBar
            label="Aktionen für Angebot"
            actions={[
              { label: "Link kopieren", icon: "link", onClick: () => {} },
              { label: "Öffnen", icon: "external-link", primary: true, keys: "↵", onClick: () => {} },
            ]}
          />
        </Pane>
      </Pane.Split>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
