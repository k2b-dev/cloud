import { For } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Button, Chip, type Fact, Facts, Inline, Pane, Section, Text, Workspace } from "../src/v2";

// Linked values among facts (src/v2/facts-links.browser.test.ts): the same rows in every form of `Facts`, some values
// links and some words, each one line, two lines, under a long name, with a copy button and with an end.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const long = "Werkstatt für Möbel und Leuchten, Abteilung Restaurierung und Versand, Hof 3";
const items = (): Fact[] => [
  { label: "Auftrag", value: "2026-114" },
  { label: "Kunde", value: <Text href="#kunde">Bäckerei Roth</Text> },
  { label: "Ort", value: "Lager Süd" },
  { label: "Lieferant", value: <Text href="#lieferant">{long}</Text> },
  { label: "Ansprechperson für Rückfragen zur Lieferung", value: <Text href="#person">Lena Weber</Text> },
  { label: "E-Mail", value: <Text href="mailto:lena@example.org">lena@example.org</Text>, copy: "lena@example.org" },
  {
    label: "Rechnung",
    value: (
      <Inline>
        <Text href="#rechnung">RE-12</Text>
        <Text muted>offen</Text>
      </Inline>
    ),
  },
  { label: "Notiz", value: long },
];
const ends = (): Fact[] =>
  items().map((item, index) =>
    Object.defineProperty({ ...item }, "end", {
      enumerable: true,
      get: () => (index % 2 ? <Button variant="ghost" icon="pencil" label="Ändern" /> : "12 €"),
    }),
  );
const amounts = (): Fact[] => [
  { label: "Netto", value: <Text href="#netto">100,00 €</Text> },
  { label: "Steuer", value: "19,00 €", sign: "+" },
  { label: "Gutschrift", value: <Text href="#gutschrift">5,00 €</Text>, sign: "−" },
];
// a button that is a link stands like the same button without one
const buttons = (): Fact[] => [
  { label: "Auftrag", value: "2026-114" },
  {
    label: "Taste",
    value: (
      <Button variant="text" flush>
        Einstellungen
      </Button>
    ),
  },
  {
    label: "Linktaste",
    value: (
      <Button variant="text" flush href="#einstellungen">
        Einstellungen
      </Button>
    ),
  },
  { label: "Linkmarke", value: <Chip href="#offen">Offen</Chip> },
];
const forms = {
  fixed: () => <Facts fixedLabels items={items()} />,
  plain: () => <Facts items={items()} />,
  ends: () => <Facts fixedLabels items={ends()} />,
  lines: () => <Facts fixedLabels lines items={items()} />,
  inline: () => <Facts inline items={items().slice(0, 3)} />,
  buttons: () => <Facts fixedLabels items={buttons()} />,
  "buttons-plain": () => <Facts items={buttons()} />,
  "buttons-lines": () => <Facts fixedLabels lines items={buttons()} />,
  "buttons-inline": () => <Facts inline items={buttons().slice(1)} />,
  total: () => <Facts items={amounts()} total={{ label: "Summe", value: "114,00 €" }} />,
};

const root = document.getElementById("root");
if (!root) throw new Error("facts links: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane label="Auftrag">
          <For each={Object.entries(forms)}>
            {([name, form]) => (
              <Section title={name}>
                <div data-case={name}>{form()}</div>
              </Section>
            )}
          </For>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
