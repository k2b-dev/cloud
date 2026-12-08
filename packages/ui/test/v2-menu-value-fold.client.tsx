import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, FilterBar, List, Menu, Pane, Path, Row, StatusRow, Text, Workspace } from "../src/v2";
import { defineListQuery, type ListQueryStateOf } from "../src/v2/list-query";

// Menus named by a value in tight places (test of src/v2/menu-value-fold.browser.test.ts):
// - a head whose menu has one very long option (a translation) while a short one is chosen;
// - a menu with two choices that share an option's words ("Tag"), whose button shows the chosen view;
// - a selection whose last deed is a text style named by its value ("Normal"), which folds into the bar's "…";
// - with `window.__k2FoldFilter` (set before it mounts), a pane whose head holds an empty FilterBar in its row and, at
//   its end, the menu with the very long option.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2FoldView?: (value: string) => void;
    __k2FoldFilter?: boolean;
  }
}

const style = [
  {
    title: "Stil",
    choice: "normal",
    onChoose: () => {},
    items: [
      { label: "Normal", value: "normal" },
      { label: "Überschrift der ersten Ebene für sehr lange Kapitelnamen", value: "h1" },
    ],
  },
];
const [view, setView] = createSignal("day");
window.__k2FoldView = setView;
const views = [
  { label: "Tag", value: "day" },
  { label: "Woche", value: "week" },
];

const cards = defineListQuery({
  key: "cards-fold",
  fields: {},
  sort: { options: { due: { label: "Fällig" } }, default: { field: "due", direction: "asc" } },
});
const [filter, setFilter] = createSignal<ListQueryStateOf<typeof cards>>(cards.parse("").state);
const filtered = () => (
  <Pane
    label="Karten"
    head={
      <Bar
        start={<Path label="Ort" items={[{ label: "Werkstatt" }]} />}
        end={
          <Menu name="Textstil" items={style}>
            Normal
          </Menu>
        }
      />
    }
    status={<FilterBar query={cards} state={filter()} onChange={setFilter} />}
  >
    <List label="Karten">
      <Row lines={["Hof fegen"]} />
    </List>
  </Pane>
);

const root = document.getElementById("root");
if (!root) throw new Error("menu value fold: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        {window.__k2FoldFilter ? (
          filtered()
        ) : (
          <Pane
            label="Kapitel"
            head={
              <Bar
                start={<Text type="lead">Kapitel</Text>}
                end={
                  <>
                    <Menu name="Textstil" items={style}>
                      Normal
                    </Menu>
                    <Menu
                      name="Ansicht"
                      items={[
                        // the first choice shares the words "Tag" with the second, but chooses something else
                        {
                          title: "Gruppieren",
                          choice: "",
                          onChoose: () => {},
                          items: [
                            { label: "Tag", value: "group-day" },
                            { label: "Kalenderwoche des Jahres", value: "group-week" },
                          ],
                        },
                        { title: "Ansicht", choice: view(), onChoose: setView, items: views },
                      ]}
                    >
                      {views.find((entry) => entry.value === view())!.label}
                    </Menu>
                  </>
                }
              />
            }
            status={
              <StatusRow
                lead=""
                selection={{
                  count: "3 ausgewählt",
                  actions: [
                    { label: "Archivieren", icon: "archive", onClick: () => {} },
                    { label: "Verschieben", icon: "folder-symlink", onClick: () => {} },
                    { label: "Löschen", icon: "trash", onClick: () => {} },
                    { label: "Als gelesen markieren", icon: "mail-opened", onClick: () => {} },
                    { label: "Weiterleiten", icon: "arrow-forward", onClick: () => {} },
                    {
                      label: "Normal",
                      icon: "typography",
                      items: [
                        {
                          ...style[0]!,
                          items: [
                            { label: "Normal", value: "normal" },
                            { label: "H1", value: "h1" },
                          ],
                        },
                      ],
                    },
                  ],
                  clear: { label: "Auswahl aufheben", onClick: () => {} },
                }}
              />
            }
          >
            <List label="Kapitel">
              <Row lines={["Einleitung"]} />
            </List>
          </Pane>
        )}
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
