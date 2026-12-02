import { createSignal, Show } from "solid-js";
import { Bar, Button, List, Menu, type MenuEntry, Nav, Pane, Row, Text, Workspace } from "../src/v2";

declare global {
  interface Window {
    /** The deeds of the sidebar a person chose, in order. */
    __navDeeds?: string[];
    /** Puts another row in the place of the sidebar's one, as a list that loads anew does. */
    __navReplaceRow?: () => void;
  }
}

const did = (deed: string) => () => {
  window.__navDeeds = [...(window.__navDeeds ?? []), deed];
};
const create = { label: "Neue Rechnung", icon: "plus", onClick: did("create") };
const choices: readonly MenuEntry[] = [
  { label: "Rechnung", onClick: did("rechnung") },
  { label: "Weitere", items: [{ label: "Gutschrift", onClick: did("gutschrift") }] },
];

// A sidebar as the approved compact mockup draws it (01.12.): the app's name with its search, two groups with labels,
// plain entries with counts, a fold with a quiet line under its name that holds the open entry one level further in,
// and groups of money with amounts as counts; its main action ("Neue Rechnung") also stands in the head while the
// sidebar is collapsed or a drawer. The numbers of nav-compact.browser.test come from that mockup.
export function Frame(props: { headless?: boolean }) {
  const [row, setRow] = createSignal("Küchenfront Eiche");
  if (typeof window !== "undefined") window.__navReplaceRow = () => setRow("Küchenfront Nussbaum");
  return (
    <Workspace
      head={props.headless ? undefined : <Bar start={<Text type="lead">Wir bekommen</Text>} />}
      primary={create}
      sidebar={
        <Nav
          title="Auftrag"
          icon="briefcase"
          actions={[{ label: "Im Auftrag suchen", icon: "search", onClick: did("search") }]}
          primary={props.headless ? { ...create, items: choices } : create}
          list={
            props.headless ? (
              <List label="Zuletzt">
                <Menu.Context items={choices}>
                  <Show when={row()} keyed>
                    {(name) => <Row lines={[name]} href="#kuechenfront" />}
                  </Show>
                </Menu.Context>
              </List>
            ) : undefined
          }
          groups={[
            {
              label: "Kunden",
              items: [
                { label: "Kunden", icon: "users", href: "#kunden" },
                { label: "Nachrichten", icon: "messages", count: 7, href: "#nachrichten" },
                { label: "Klärfälle", icon: "help-hexagon", count: 3, href: "#klaerfaelle" },
              ],
            },
            {
              label: "Rechnungen",
              items: [
                { label: "Alle Belege", icon: "files", href: "#alle" },
                {
                  label: "Rechnungsausgang",
                  hint: "Belege, die wir schreiben",
                  items: [
                    { label: "Wir bekommen", icon: "arrow-down-left", count: 7, href: "#bekommen", current: true },
                    { label: "Wir zahlen", icon: "arrow-up-right", count: 2, href: "#zahlen" },
                    { label: "Abrechnungen", icon: "calculator", count: 5, href: "#abrechnungen" },
                    { label: "Mahnungen", icon: "bell-ringing", count: 3, href: "#mahnungen" },
                  ],
                },
                {
                  label: "Rechnungseingang",
                  hint: "Belege, die wir bekommen",
                  count: 3,
                  items: [
                    { label: "Eingang zahlen", icon: "arrow-up-right", count: 3, href: "#ein-zahlen" },
                    { label: "Eingang bekommen", icon: "arrow-down-left", href: "#ein-bekommen" },
                  ],
                },
              ],
            },
            {
              label: "Geld",
              items: [
                { label: "Fälligkeiten", icon: "calendar-due", count: 9, href: "#faellig" },
                { label: "Konten", icon: "building-bank", href: "#konten", menu: choices },
                { label: "Offene Posten", icon: "arrows-join-2", count: 12, href: "#opos" },
              ],
            },
            {
              label: "Bargeld",
              items: [
                { label: "Bürokasse", icon: "cash-register", count: "412,50 €", href: "#kasse-buero" },
                { label: "Kasse Laden", icon: "cash-register", count: "186,00 €", href: "#kasse-laden" },
              ],
            },
          ]}
        />
      }
    >
      <Pane label="Liste">
        <Text>Wir bekommen</Text>
        {props.headless ? <Button>Beleg öffnen</Button> : undefined}
      </Pane>
    </Workspace>
  );
}

export const Demo = () => <Frame />;
