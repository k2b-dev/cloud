import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Bar, Button, Menu, Pane, Text, Workspace } from "../src/v2";

// A calendar's head as W3's port draws it: the chosen view names its menu ("Monat ▾"), and "Heute" stands beside it.
// Choosing another view changes the words; the button keeps its width, so "Heute" does not move. An editor's text style
// beside them shows a short value ("H2") that is no option's words: it names its `values` and its `name` ("Textstil").

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2ChooseView?: (value: string) => void;
    __k2SetStyle?: (value: string) => void;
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
const styles = ["Normal", "H1", "H2", "H3", "H4", "H5", "H6"];
// the caret's style: H4 to H6 show though the menu offers only Normal and H1 to H3
const [style, setStyle] = createSignal("Normal");
window.__k2SetStyle = setStyle;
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
              <Menu
                name="Textstil"
                values={styles}
                items={[
                  {
                    title: "Textstil",
                    choice: style(),
                    onChoose: setStyle,
                    items: [
                      { label: "Normaler Text", value: "Normal" },
                      { label: "Überschrift 1", value: "H1" },
                      { label: "Überschrift 2", value: "H2" },
                      { label: "Überschrift 3", value: "H3" },
                    ],
                  },
                ]}
              >
                {style()}
              </Menu>
              <Button>Fett</Button>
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
