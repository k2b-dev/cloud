import { createSignal, For, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Button, Check, Chip, Icon, Inline, List, Menu, Pane, Row, type RowProps, Section, Table, Text, Tools, Workspace } from "../src/v2";

// Rows that a press anywhere chooses (`select.mode: "row"`) and that hold controls of their own
// (src/v2/row-controls.browser.test.ts): a button, a menu, a box or a link in each line, among the marks and at the end.
// `?beside` draws rows with controls close to each other and short links alone instead (`besides`, `alones`), `?wraps`
// rows with links that take more than one line (`wraps`).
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

/** Controls close to each other, some in different places of the row: what is seen of each one is its own. */
const besides: Record<string, () => Pick<RowProps, "lines" | "time" | "marks" | "end">> = {
  "end and marks": () => ({ lines: ["Kommode", "Eiche"], time: "9 €", marks: symbol("lock", "Sperre"), end: symbol("mail", "Schreiben") }),
  "end and time": () => ({ lines: ["Kommode", "Eiche"], time: to("9 €"), end: symbol("mail", "Schreiben") }),
  "end and time, one line": () => ({ lines: ["Kommode"], time: to("9 €"), end: symbol("mail", "Schreiben") }),
  "end, time and marks": () => ({
    lines: [to("Kommode"), to("Eiche")],
    time: to("9 €"),
    marks: symbol("lock", "Sperre"),
    end: symbol("mail", "Schreiben"),
  }),
  "time and marks": () => ({ lines: ["Kommode", "Eiche"], time: to("9 €"), marks: symbol("lock", "Sperre") }),
  "three lines": () => ({
    lines: [to("Kommode"), to("Eiche"), to("Lager")],
    time: to("9 €"),
    marks: symbol("lock", "Sperre"),
    end: symbol("mail", "Schreiben"),
  }),
  surfaces: () => ({
    lines: ["M+E Zeit", "Zeile"],
    time: "9 €",
    marks: <Button icon="lock" label="Sperre" />,
    end: <Button icon="mail" label="Schreiben" />,
  }),
  "surfaces, one off": () => ({
    lines: ["M+E Zeit", "Zeile"],
    time: "9 €",
    marks: <Button icon="lock" label="Sperre" disabled />,
    end: <Button icon="mail" label="Schreiben" />,
  }),
  "off at the end": () => ({
    lines: ["Kommode", "Eiche"],
    time: to("9 €"),
    marks: symbol("lock", "Sperre"),
    end: <Button variant="ghost" icon="mail" label="Schreiben" disabled />,
  }),
  "off beside the end": () => ({
    lines: ["Kommode", "Eiche"],
    time: "9 €",
    marks: <Button variant="ghost" icon="lock" label="Sperre" disabled />,
    end: symbol("mail", "Schreiben"),
  }),
  "marked beside the end": () => ({
    lines: ["Kommode", "Eiche"],
    time: "9 €",
    marks: <Menu label="Sperre" marked items={[{ label: "Drucken" }]} />,
    end: symbol("mail", "Schreiben"),
  }),
  "link and tools": () => ({
    lines: [
      "Kommode",
      <Inline>
        {to("Lager")}
        <Tools>
          {symbol("lock", "Sperre")}
          {symbol("mail", "Schreiben")}
        </Tools>
      </Inline>,
    ],
  }),
  "link and tools, one off": () => ({
    lines: [
      "Kommode",
      <Inline>
        {to("Lager")}
        <Tools>
          <Button variant="ghost" icon="lock" label="Sperre" disabled />
          {symbol("mail", "Schreiben")}
        </Tools>
      </Inline>,
    ],
  }),
  "link and tools at the end": () => ({
    lines: ["Kommode", "Eiche"],
    end: (
      <Inline>
        {to("Lager")}
        <Tools>
          {symbol("lock", "Sperre")}
          {symbol("mail", "Schreiben")}
        </Tools>
      </Inline>
    ),
  }),
  "links in other parts": () => ({
    lines: [
      "Kommode",
      <>
        <b>{to("Lea")}</b> <span>{to("Ina")}</span>
      </>,
    ],
  }),
};
/** A short link with nothing beside it: its area is 40 px wide and high. */
const alones: Record<string, () => Pick<RowProps, "lines" | "meta" | "end">> = {
  "line 1 of 2": () => ({ lines: [to("Ina"), "Eiche"] }),
  "line 2 of 2": () => ({ lines: ["Kommode", to("Ina")] }),
  "line 1 of 3": () => ({ lines: [to("Ina"), "Eiche", "Lager"] }),
  "line 2 of 3": () => ({ lines: ["Kommode", to("Ina"), "Lager"] }),
  "line 3 of 3": () => ({ lines: ["Kommode", "Eiche", to("Ina")] }),
  meta: () => ({ lines: ["Kommode", "Eiche"], meta: to("Ina") }),
  inline: () => ({ lines: ["Kommode", <Inline>{to("Ina")}</Inline>] }),
  "inline after words": () => ({
    lines: [
      "Kommode",
      <Inline>
        <Text>Lager</Text>
        {to("Ina")}
      </Inline>,
    ],
  }),
  end: () => ({ lines: ["Kommode", "Eiche"], end: to("Ina") }),
};
const hall = () => to("Werkstatt für Möbel und Leuchten in der alten Halle am Hafen");
const north = () => to("Galerie Spree und Werkstatt Nord in der Halle am Hafen");
const spree = () => to("Galerie Spree und Werkstatt Nord in der alten Halle am Kanal");
/** A first link in an element of the application, and behind it a link that takes more than one line. */
const behind = (around: (first: JSX.Element) => JSX.Element) => (
  <>
    {around(to("RE-2041"))} für {spree()}
  </>
);
const behindPart = () => (
  <>
    <Text muted>Rechnung und Lieferschein an</Text> <Text weight="strong">{spree()}</Text>
  </>
);
const behindSymbol = () => (
  <>
    <Icon name="truck" /> <Text>{spree()}</Text>
  </>
);
/** The phone form of a `Table` with these second lines. */
const Phones = (props: { lines: Record<string, () => JSX.Element> }) => (
  <Section title="Tabellen">
    <For each={Object.entries(props.lines)}>
      {([name, line]) => (
        <div data-case={`wraps/${name}`}>
          <Table
            label={name}
            rows={[name]}
            rowKey={(row) => row}
            select={{ mode: "row", selected: [], onChange: () => {}, all: "Alle", row: (row) => row }}
            columns={[{ title: "Auftrag", cell: (row) => row, rest: true }]}
            phone={() => ({ lines: ["Kommode", line()] })}
          />
        </div>
      )}
    </For>
  </Section>
);
/** A link that takes more than one line. Under "free" no control stands before it; the others have a second control. */
const wraps: Record<string, () => Pick<RowProps, "lines" | "time" | "marks" | "end" | "wrapMiddle">> = {
  "free, title": () => ({ lines: [hall(), "Eiche"], time: "1.240 €" }),
  "free, title alone": () => ({ lines: [hall()] }),
  "free, title behind words": () => ({ lines: [<>Lieferung für die {north()}</>, "Eiche"] }),
  "free, line 2": () => ({ lines: ["Kommode", to("Rechnung und Lieferschein an die Galerie Spree und die Werkstatt Nord")] }),
  "free, line 2 behind words": () => ({ lines: ["Kommode", <>Rechnung und Lieferschein an {north()}</>] }),
  "free, in a part of line 2": () => ({
    lines: [
      "Kommode",
      <>
        Rechnung und Lieferschein an <b>{north()}</b>
      </>,
    ],
  }),
  "words before a part": () => ({ lines: ["Kommode", behindPart()] }),
  "a symbol before a part": () => ({ lines: ["Kommode", behindSymbol()] }),
  "free, small words": () => ({
    lines: [
      "Kommode",
      <>
        Rechnung und Lieferschein an <small>{spree()}</small>
      </>,
    ],
  }),
  "free, line 2 between parts": () => ({
    lines: [
      "Kommode",
      <>
        <Icon name="truck" /> <Text muted>Lieferung an</Text> {spree()} <Text muted>am 3.</Text>
      </>,
    ],
  }),
  "free, line 2 of 3": () => ({ lines: ["Kommode", <>Rechnung und Lieferschein an {north()}</>, "Lager"], wrapMiddle: true }),
  "two in a line": () => ({
    lines: [
      "Kommode",
      <>
        Von {to("Werkstatt für Möbel und Leuchten")} an {north()}
      </>,
    ],
  }),
  "two in parts of a line": () => ({
    lines: [
      <>
        <b>{to("Werkstatt für Möbel und Leuchten")}</b> an <span>{north()}</span>
      </>,
      "Eiche",
    ],
  }),
  "behind code": () => ({ lines: ["Kommode", behind((first) => <code>{first}</code>)] }),
  "behind small": () => ({ lines: ["Kommode", behind((first) => <small>{first}</small>)] }),
  "behind i, title": () => ({ lines: [behind((first) => <i>{first}</i>), "Eiche"] }),
  "behind cite in q": () => ({
    lines: [
      "Kommode",
      behind((first) => (
        <q>
          <cite>{first}</cite>
        </q>
      )),
    ],
  }),
  "behind a button in small": () => ({
    lines: [
      "Kommode",
      <>
        <small>
          <Button variant="text" onClick={pressed("Ändern")}>
            Ändern
          </Button>
        </small>{" "}
        für <em>{spree()}</em>
      </>,
    ],
  }),
  "before a part with a link": () => ({
    lines: [
      "Kommode",
      <>
        <Text muted>Lieferung für die</Text> {north()} <small>{to("Ina")}</small>
      </>,
    ],
  }),
  "both lines": () => ({ lines: [hall(), <>Rechnung und Lieferschein an {north()}</>], time: to("9 €") }),
  "three lines": () => ({ lines: [to("Kommode"), <>Rechnung und Lieferschein an {north()}</>, to("Lager")], wrapMiddle: true }),
  "beside buttons": () => ({
    lines: [hall(), north()],
    time: "9 €",
    marks: symbol("lock", "Sperre"),
    end: symbol("mail", "Schreiben"),
  }),
};
const Cases = (props: { title: string; cut?: boolean; rows: Record<string, () => Omit<RowProps, "select">> }) => (
  <Section title={props.title}>
    <For each={Object.entries(props.rows)}>
      {([name, row]) => (
        <div data-case={`${props.title}/${name}`}>
          <List label={name} cut={props.cut}>
            <Row {...row()} select={{ mode: "row", selected: false, onChange: () => {} }} />
          </List>
        </div>
      )}
    </For>
  </Section>
);
const Wraps = () => (
  <LocaleProvider locale="de">
    <Workspace touch={query.has("touch") ? { back: { label: "Zurück", onClick: () => {} } } : undefined}>
      <Pane label="Aufträge">
        <Cases title="wraps" rows={wraps} />
        <Phones
          lines={{
            "table, words before a part": behindPart,
            "table, a symbol before a part": behindSymbol,
            "table, behind code": () => behind((first) => <code>{first}</code>),
          }}
        />
        <Section title="Tabelle">
          <div data-case="wraps/free, table">
            <Table
              label="Tabelle"
              rows={["first", "second"]}
              rowKey={(row) => row}
              select={{ mode: "row", selected: [], onChange: () => {}, all: "Alle", row: (row) => row }}
              columns={[{ title: "Auftrag", cell: (row) => row, rest: true }]}
              phone={(row) => ({
                lines: row === "first" ? [hall(), "Eiche"] : ["Kommode", <>Rechnung und Lieferschein an {north()}</>],
                time: "1.240 €",
              })}
            />
          </div>
        </Section>
      </Pane>
    </Workspace>
  </LocaleProvider>
);
const Beside = () => (
  <LocaleProvider locale="de">
    <Workspace touch={query.has("touch") ? { back: { label: "Zurück", onClick: () => {} } } : undefined}>
      <Pane label="Aufträge">
        <Cases title="beside" rows={besides} />
        <Cases title="alone" rows={alones} />
        <Cases title="alone, cut" cut rows={alones} />
        <Section title="Langer Bestand">
          <div data-case="alone, long">
            <Table
              label="Langer Bestand"
              rows={Array.from({ length: 40 }, (_, index) => `${index}`)}
              rowKey={(row) => row}
              virtual={{}}
              select={{ mode: "row", selected: [], onChange: () => {}, all: "Alle", row: (row) => row }}
              columns={[{ title: "Auftrag", cell: (row) => row, rest: true }]}
              phone={(row) => ({ lines: Number(row) % 2 ? [to("Ina"), "Eiche"] : ["Kommode", to("Ina")] })}
            />
          </div>
        </Section>
      </Pane>
    </Workspace>
  </LocaleProvider>
);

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
render(() => (query.has("beside") ? <Beside /> : query.has("wraps") ? <Wraps /> : <Fixture />), root);
window.__k2Mounted = true;
