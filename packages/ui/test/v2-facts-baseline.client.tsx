import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Avatar, Button, Chip, type Fact, Facts, Inline, Menu, Pane, Section, Text, Workspace } from "../src/v2";

// Facts whose value is a text action or a menu, between rows of words (src/v2/facts-baseline.browser.test.ts), once in
// a plain list and once with one label column (`fixedLabels`), which keeps label and value side by side on the phone.
// `data-line` marks the words that stand on the first line of a value.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2SetLoading?: (loading: boolean) => void;
  }
}

const [loading, setLoading] = createSignal(false);
window.__k2SetLoading = setLoading;
const line = (words: string) => <span data-line="">{words}</span>;
const items = (): Fact[] => [
  { label: "Name", value: line("Anna Berg") },
  {
    label: "Kontakt",
    value: (
      <Button variant="text" flush>
        {line("Kontakt ändern")}
      </Button>
    ),
  },
  {
    label: "Vorlage",
    value: (
      <Menu label="Andere Vorlage" variant="text" flush items={[{ label: "Regal" }, { label: "Tisch" }]}>
        {line("Tisch, vier Beine")}
      </Menu>
    ),
  },
  {
    label: "Modell",
    value: (
      <Menu label="Anderes Modell" variant="ghost" flush items={[{ label: "Groß" }, { label: "Klein" }]}>
        {line("Mittel")}
      </Menu>
    ),
  },
  {
    label: "Quelle",
    value: (
      <Inline>
        <Text>{line("Verzeichnis")}</Text>
        <Chip status="warn">Prüfen</Chip>
        <Button variant="text">{line("Einrichten")}</Button>
      </Inline>
    ),
  },
  { label: "Holz", value: line("Nussbaum, geölt") },
  {
    label: "Rabatt",
    hint: "Standard",
    value: (
      <Button variant="text" flush>
        {line("Rabatt wählen")}
      </Button>
    ),
  },
  {
    label: "Hinweis",
    value: (
      <>
        {line(
          "Die Platte liegt mit der Maserung quer, die Beine stehen auf Gummi, und die Kante ist auf allen vier Seiten von Hand gefast. ".repeat(
            3,
          ),
        )}
        <Button variant="text">Hinweis ändern</Button>
      </>
    ),
  },
  {
    label: "Bild",
    value: (
      <Inline wrap>
        <Avatar name="Anna Berg" lines={2} />
        <Button variant="text">{line("Bild ändern")}</Button>
      </Inline>
    ),
  },
  { label: "Termin", value: line("14. Januar 2027") },
];

const root = document.getElementById("root");
if (!root) throw new Error("facts baseline: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane label="Auftrag">
          <Section title="Kunde">
            <div id="plain">
              <Facts items={items()} loading={loading()} />
            </div>
          </Section>
          <Section title="Auftrag">
            <div id="fixed">
              <Facts fixedLabels items={items()} loading={loading()} />
            </div>
          </Section>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
