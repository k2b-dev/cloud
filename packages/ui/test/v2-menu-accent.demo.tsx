import { Bar, Menu, Pane, Text, Workspace } from "../src/v2";
import { dataColors } from "../src/v2/palette";

// A "Neu" menu as the home of a base has it: the things to make, and one entry that stands apart in violet, words and
// symbol: making a page or an automation with the assistant. Beside it a menu of every palette colour as an accent, a
// name that is no palette colour, and an accent beside danger and disabled. The names are invented.

export function Demo() {
  return (
    <Workspace head={<Bar start={<Text type="lead">Lager</Text>} />}>
      <Pane label="Lager">
        <Bar
          start={<Text type="lead">Lager</Text>}
          end={
            <>
              <Menu
                items={[
                  ...dataColors.map((name) => ({ label: `Akzent ${name}`, icon: "sparkles", accent: name, onClick: () => {} })),
                  // what is no palette colour leaves the entry in the menu's colours
                  { label: "Akzent lila", icon: "sparkles", accent: "lila" as never, onClick: () => {} },
                  { label: "Akzent gesperrt", icon: "sparkles", accent: "violet", disabled: true },
                  { label: "Akzent löschen", icon: "trash", accent: "violet", danger: true, onClick: () => {} },
                ]}
              >
                Farben
              </Menu>
              <Menu
                icon="plus"
                variant="primary"
                items={[
                  { label: "Tabelle", icon: "table", onClick: () => {} },
                  { label: "Formular", icon: "forms", onClick: () => {} },
                  { label: "Ansicht", icon: "layout-kanban", onClick: () => {} },
                  "separator",
                  { label: "Seite oder Automation mit Gustav", icon: "sparkles", accent: "violet", onClick: () => {} },
                ]}
              >
                Neu
              </Menu>
            </>
          }
        />
        <Text>Die Tabellen und Seiten der Basis.</Text>
      </Pane>
    </Workspace>
  );
}
