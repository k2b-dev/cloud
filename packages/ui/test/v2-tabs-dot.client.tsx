import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Bar, Pane, Tabs, Text, Workspace } from "../src/v2";

// Views with a state (Tab dot): "Ablauf" has changes not saved yet, "Prüfung" a failed check, the last tab "Archiv"
// waits for something. The test switches the unsaved dot on and off (`__k2Unsaved`); no tab may move.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Unsaved?: (on: boolean) => void;
  }
}

const [unsaved, setUnsaved] = createSignal(true);
window.__k2Unsaved = setUnsaved;

const root = document.getElementById("root");
if (!root) throw new Error("tabs-dot: #root is missing");
render(
  () => (
    <Workspace
      head={
        <Bar
          start={
            <Tabs
              label="Bereiche"
              items={[
                { label: "Allgemein", current: true, href: "#allgemein" },
                {
                  label: "Ablauf",
                  count: 3,
                  href: "#ablauf",
                  dot: unsaved() ? { status: "app", label: "nicht gespeichert" } : undefined,
                },
                { label: "Prüfung", href: "#pruefung", dot: { status: "bad", label: "fehlgeschlagen" } },
                { label: "Anbindungen", href: "#anbindungen" },
                { label: "Benachrichtigungen", href: "#benachrichtigungen" },
                { label: "Archiv", count: 12, href: "#archiv", dot: { status: "warn", label: "wartet" } },
              ]}
            />
          }
        />
      }
    >
      <Pane label="Einstellungen">
        <Text>Inhalt</Text>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
