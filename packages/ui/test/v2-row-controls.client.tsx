import { createSignal, For, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import {
  Button,
  Check,
  Chip,
  Dialog,
  Inline,
  Input,
  List,
  Menu,
  Pane,
  Popover,
  Row,
  type RowProps,
  Section,
  Table,
  Text,
  Tools,
  Workspace,
} from "../src/v2";

// Rows that a press anywhere chooses (`select.mode: "row"`) and that hold controls of their own
// (src/v2/row-controls.browser.test.ts): a button, a menu, a box or a link in each line, among the marks and at the end.
// `?beside` draws rows with controls close to each other and short links alone instead (`besides`, `alones`), `?wraps`
// rows with links that take more than one line (`wraps`).
// `?panel` draws such a list in a panel and in a dialog.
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
const galerie = () => to("Galerie Spree und Werkstatt Nord in der alten Halle am Kanal hinter dem Hafen");
/** A first link in an element of the application, and behind it a link that takes more than one line. */
const behindCode = () => (
  <>
    <code>{to("RE-2041")}</code> für {galerie()}
  </>
);
const field = () => <Input label="Menge" value="12" />;
const box = () => <input type="checkbox" aria-label="Geprüft" />;
const stop = () => <span tabindex="0">Hinweis</span>;
/** A link that takes more than one line, alone and beside other controls. */
const wraps: Record<string, () => Pick<RowProps, "lines" | "time" | "marks" | "states" | "end" | "wrapMiddle">> = {
  title: () => ({ lines: [galerie(), "Eiche"], time: "1.240 €" }),
  "title behind words": () => ({ lines: [<>Lieferung für die {galerie()}</>, "Eiche"] }),
  "line 2": () => ({ lines: ["Kommode", galerie()] }),
  "line 2 behind words": () => ({ lines: ["Kommode", <>Rechnung und Lieferschein an {galerie()}</>] }),
  "line 2 of 3": () => ({ lines: ["Kommode", galerie(), "Lager"], wrapMiddle: true }),
  "both lines": () => ({ lines: [galerie(), <>Rechnung und Lieferschein an {galerie()}</>], time: to("9 €") }),
  "three lines": () => ({ lines: [to("Kommode"), <>Rechnung und Lieferschein an {galerie()}</>, to("Lager")], wrapMiddle: true }),
  "two in parts of a line": () => ({
    lines: [
      <>
        <b>{to("Werkstatt für Möbel und Leuchten")}</b> an <span>{galerie()}</span>
      </>,
      "Eiche",
    ],
  }),
  "behind a link in code": () => ({ lines: ["Kommode", behindCode()] }),
  "behind a link in code, title": () => ({ lines: [behindCode(), "Eiche"] }),
  "behind a link in code, states": () => ({ lines: ["Kommode", "Eiche"], states: behindCode() }),
  "behind a button in small": () => ({
    lines: [
      "Kommode",
      <>
        <small>
          <Button variant="text" onClick={pressed("Ändern")}>
            Ändern
          </Button>
        </small>{" "}
        für <em>{galerie()}</em>
      </>,
    ],
  }),
  "below a field": () => ({ lines: [field(), galerie()] }),
  "below a field in code": () => ({ lines: [<code>{field()}</code>, galerie()] }),
  "below a box": () => ({ lines: [box(), galerie()] }),
  "below a word with a tabindex": () => ({ lines: [stop(), galerie()] }),
  "line 2 of 3 below a field": () => ({ lines: [field(), galerie(), "Lager"], wrapMiddle: true }),
  "a short link below a field": () => ({ lines: [field(), to("Rechnung 12")] }),
  "a short link below a word with a tabindex": () => ({ lines: [stop(), to("Rechnung 12")] }),
  "beside buttons": () => ({
    lines: [galerie(), galerie()],
    time: "9 €",
    marks: symbol("lock", "Sperre"),
    end: symbol("mail", "Schreiben"),
  }),
};
/** The phone form of a `Table` with these lines. */
const phones: Record<string, () => readonly [JSX.Element, JSX.Element]> = {
  "line 2": () => ["Kommode", galerie()],
  "behind a link in code": () => ["Kommode", behindCode()],
  "below a word with a tabindex": () => [stop(), galerie()],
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
        <Section title="Tabellen">
          <For each={Object.entries(phones)}>
            {([name, lines]) => (
              <div data-case={`wraps/table, ${name}`}>
                <Table
                  label={name}
                  rows={[name]}
                  rowKey={(row) => row}
                  select={{ mode: "row", selected: [], onChange: () => {}, all: "Alle", row: (row) => row }}
                  columns={[{ title: "Auftrag", cell: (row) => row, rest: true }]}
                  phone={() => ({ lines: lines() })}
                />
              </div>
            )}
          </For>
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

/** Such a list in something that opens: the controls of its rows are theirs there too. */
const Opened = (props: { place: string }) => {
  const [on, setOn] = createSignal(false);
  return (
    <List label={props.place}>
      <Row
        lines={[`Zeile ${props.place}`, to(`Rechnung ${props.place}`)]}
        end={symbol("mail", `Schreiben ${props.place}`)}
        select={{ mode: "row", selected: on(), onChange: setOn }}
      />
    </List>
  );
};
const Panels = () => {
  const [dialog, setDialog] = createSignal(false);
  return (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane label="Aufträge">
          <Popover label="Auswahl" title="Auswahl" content={<Opened place="Panel" />} />
          <Button onClick={() => setDialog(true)}>Fenster</Button>
          <Dialog
            title="Aufträge wählen"
            open={dialog()}
            onOpenChange={setDialog}
            foot={<Button onClick={() => setDialog(false)}>Fertig</Button>}
          >
            <Opened place="Dialog" />
          </Dialog>
        </Pane>
      </Workspace>
    </LocaleProvider>
  );
};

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
render(() => (query.has("beside") ? <Beside /> : query.has("wraps") ? <Wraps /> : query.has("panel") ? <Panels /> : <Fixture />), root);
window.__k2Mounted = true;
