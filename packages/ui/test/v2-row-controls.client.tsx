import { createSignal, For, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Button, Check, Chip, Inline, List, Menu, Pane, Row, Section, Table, Text, Tools, Workspace } from "../src/v2";

// Rows that a press anywhere chooses (`select.mode: "row"`) and that hold controls of their own
// (src/v2/row-controls.browser.test.ts): a button, a menu, a box or a link in each line, among the marks and at the end.
// `?long` draws the table in a window of its visible rows, `?groups` in groups, `?touch` in a workspace for fingers.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** What was pressed, by its name, in the order of the presses. */
    __k2RowPressed: string[];
    __k2RowsChosen?: () => readonly string[];
  }
}

window.__k2RowPressed = [];
const pressed = (name: string) => () => void window.__k2RowPressed.push(name);
// a link says that it was followed, and the page stays
document.addEventListener("click", (event) => {
  const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
  if (!link) return;
  event.preventDefault();
  window.__k2RowPressed.push(link.textContent ?? "");
});

const to = (words: string) => <Text href={`#${words}`}>{words}</Text>;
const symbol = (icon: string, label: string) => <Button variant="ghost" icon={icon} label={label} onClick={pressed(label)} />;

type Entry = { key: string; first: () => JSX.Element; second: () => JSX.Element; time?: () => JSX.Element; marks?: () => JSX.Element };
const Boxed = () => {
  const [on, setOn] = createSignal(false);
  return (
    <Check
      label="Geprüft"
      checked={on()}
      onChange={(next) => {
        setOn(next);
        pressed("Geprüft")();
      }}
    />
  );
};
const entries: Entry[] = [
  { key: "words", first: () => "Falk & Söhne", second: () => "Zwei Stühle, abgeholt", time: () => "40 €" },
  { key: "first", first: () => to("Galerie Spree"), second: () => "Vier Leuchten für das Treppenhaus", time: () => "60 €" },
  { key: "second", first: () => "Lena Weber", second: () => to("Rechnung 12"), time: () => "80 €" },
  { key: "both", first: () => to("Haus am Park"), second: () => to("Rechnung 13"), time: () => "90 €" },
  { key: "mark", first: () => "Jonas Roth", second: () => "Ein Schrank", time: () => "20 €", marks: () => symbol("phone", "Anrufen") },
  {
    key: "tools",
    first: () => "Mira Adler",
    second: () => "Regal und Tisch",
    time: () => "30 €",
    marks: () => (
      <Tools>
        {symbol("phone", "Mira anrufen")}
        {symbol("mail", "Mira schreiben")}
      </Tools>
    ),
  },
  {
    key: "menu",
    first: () => "Ole Brandt",
    second: () => "Ein Teppich, 3 × 4 m",
    time: () => "35 €",
    marks: () => <Menu label="Mehr zu Ole" items={[{ label: "Drucken", onClick: pressed("Drucken") }, { label: "Teilen" }]} />,
  },
  {
    key: "inline",
    first: () => "Kommode",
    second: () => (
      <Inline>
        <Text>Lager</Text>
        {to("Platz 4")}
        {symbol("lock", "Sperre zeigen")}
        <Menu label="Mehr zur Kommode" items={[{ label: "Umlagern", onClick: pressed("Umlagern") }]} />
      </Inline>
    ),
    time: () => "45 €",
  },
  {
    key: "off",
    first: () => "Spiegel",
    second: () => "Mit Rahmen",
    marks: () => <Button variant="ghost" icon="trash" label="Löschen" disabled onClick={pressed("Löschen")} />,
  },
  {
    key: "reason",
    first: () => "Lampe",
    second: () => "Messing",
    marks: () => <Button variant="ghost" icon="lock" label="Freigeben" disabled reason="Nur die Leitung" onClick={pressed("Freigeben")} />,
  },
  { key: "box", first: () => "Vase", second: () => "Blau", marks: () => <Boxed /> },
  {
    key: "chip",
    first: () => "Bank",
    second: () => "Eiche",
    marks: () => (
      <Chip pressed={false} onClick={pressed("Offen")}>
        Offen
      </Chip>
    ),
  },
];

const query = new URLSearchParams(location.search);
const long = query.has("long");
const rows = long
  ? Array.from({ length: 40 }, (_, round) => entries.map((entry) => ({ ...entry, key: `${entry.key}-${round}` }))).flat()
  : entries;

const vitrine = () => to("Eine Vitrine mit vier Türen und sechs Böden aus Glas für die Galerie");
const invoice = () => to("Rechnung an die Galerie Spree und die Werkstatt Nord zusammen");

const Fixture = () => {
  const [selected, setSelected] = createSignal<readonly string[]>([]);
  const [three, setThree] = createSignal(false);
  window.__k2RowsChosen = () => [...selected(), ...(three() ? ["three"] : [])];
  return (
    <LocaleProvider locale="de">
      <Workspace touch={query.has("touch") ? { back: { label: "Zurück", onClick: () => {} } } : undefined}>
        <Pane label="Aufträge">
          <Table
            label="Aufträge"
            rows={rows}
            rowKey={(row) => row.key}
            virtual={long ? {} : undefined}
            group={
              query.has("groups")
                ? (row) =>
                    /^(words|first|second|both)/.test(row.key) ? { key: "a", head: () => "Heute" } : { key: "b", head: () => "Morgen" }
                : undefined
            }
            select={{ mode: "row", selected: selected(), onChange: setSelected, all: "Alle", row: (row) => row.key }}
            rowAction={(row) =>
              row.key.startsWith("first") ? { icon: "chevron-right", label: "Öffnen", onClick: pressed("Öffnen") } : undefined
            }
            columns={[
              { title: "Auftrag", cell: (row) => row.key, rest: true },
              { title: "Betrag", cell: (row) => row.time?.() },
            ]}
            phone={(row) => ({ lines: [row.first(), row.second()], time: row.time?.(), marks: row.marks?.() })}
          />
          <Section title="Drei Zeilen">
            <List label="Drei Zeilen">
              <For each={["three"]}>
                {() => (
                  <Row
                    lines={["Schreibtisch", to("Werkstatt Nord"), "Kommt am 4. Mai"]}
                    marks={symbol("bell", "Erinnern")}
                    end={<span id="end-words">12 €</span>}
                    select={{ mode: "row", selected: three(), onChange: setThree }}
                  />
                )}
              </For>
            </List>
          </Section>
          <Section title="Lange Zeilen">
            <List label="Lange Zeilen" cut>
              <Row lines={[vitrine(), invoice()]} select={{ mode: "row", selected: false, onChange: () => {} }} />
              <Row lines={[vitrine(), invoice(), "Kommt am 4. Mai"]} select={{ mode: "row", selected: false, onChange: () => {} }} />
            </List>
          </Section>
        </Pane>
      </Workspace>
    </LocaleProvider>
  );
};

const root = document.getElementById("root");
if (!root) throw new Error("row controls: #root is missing");
render(() => <Fixture />, root);
window.__k2Mounted = true;
