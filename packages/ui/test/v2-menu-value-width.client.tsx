import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Bar, Button, Menu, Pane, Text, Workspace } from "../src/v2";

// A calendar's head as W3's port draws it: the chosen view names its menu ("Monat ▾"), and "Heute" stands beside it.
// Choosing another view changes the words; the button keeps its width, so "Heute" does not move.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2ChooseView?: (value: string) => void;
  }
}

const views = [
  { label: "Tag", value: "day" },
  { label: "Woche", value: "week" },
  { label: "Monat", value: "month" },
  { label: "Terminübersicht", value: "agenda" },
];

const root = document.getElementById("root");
if (!root) throw new Error("menu-value-width: #root is missing");
const [view, setView] = createSignal("month");
window.__k2ChooseView = setView;
render(
  () => (
    <Workspace
      head={
        <Bar
          start={<Text type="lead">November 2026</Text>}
          end={
            <>
              <Menu label="Ansicht" items={[{ title: "", choice: view(), onChoose: setView, items: views }]}>
                {views.find((entry) => entry.value === view())!.label}
              </Menu>
              <Button>Heute</Button>
            </>
          }
        />
      }
    >
      <Pane label="Kalender">
        <Text>Der Kalender.</Text>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
