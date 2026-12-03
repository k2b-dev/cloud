import { createSignal } from "solid-js";
import { Bar, type MenuEntry, Nav, navRail, Pane, Text, Workspace } from "../src/v2";

declare global {
  interface Window {
    /** Gives the sidebar a search field, or takes it: a field has no symbol, so the sidebar cannot be a rail. */
    __railSearch?: (shown: boolean) => void;
    /** Gives the fold "Rechnungsausgang" another name. */
    __railRename?: (name: string) => void;
    /** Lets the sidebar narrow to its rail, or not. */
    __railOn?: (on: boolean) => void;
    /** Gives the sidebar its main action, or only two other ones. */
    __railPrimary?: (shown: boolean) => void;
  }
}

// The rail of a sidebar that collapses (Valentin 02.12.: the sidebar never disappears): the compact mockup's places with
// a symbol each, its folds with one too. `?worst` brings names that never fit, four-digit counts and a state beside one.
const worst = () => typeof location !== "undefined" && location.search.includes("worst");
const long = (words: string) => (worst() ? `${words} mit einem sehr langen Namen, der in keine Seitenleiste dieser Breite passt` : words);
const many = (count: number) => (worst() ? count * 1000 + 234 : count);
const choices: readonly MenuEntry[] = [
  { title: long("Bearbeiten mit einer Überschrift, die länger ist als das Menü breit"), items: [{ label: "Umbenennen" }] },
];

export function Demo() {
  const [search, setSearch] = createSignal(false);
  const [on, setOn] = createSignal(true);
  const [primary, setPrimary] = createSignal(true);
  const [name, setName] = createSignal("Rechnungsausgang");
  if (typeof window !== "undefined") {
    window.__railSearch = setSearch;
    window.__railRename = setName;
    window.__railOn = setOn;
    window.__railPrimary = setPrimary;
  }
  return (
    <Workspace
      collapsible={on() && navRail}
      head={<Bar start={<Text type="lead">Wir bekommen</Text>} />}
      primary={{ label: "Neue Rechnung", icon: "plus", onClick: () => {} }}
      sidebar={
        <Nav
          title="Auftrag"
          icon="briefcase"
          search={search() ? { label: "Suchen", value: "", onInput: () => {} } : undefined}
          actions={[
            { label: "Im Auftrag suchen", icon: "search", onClick: () => {} },
            ...(primary() ? [] : [{ label: "Hilfe", icon: "help", onClick: () => {} }]),
          ]}
          primary={primary() ? { label: "Neue Rechnung", icon: "plus", onClick: () => {} } : undefined}
          groups={[
            {
              label: "Kunden",
              items: [
                { label: long("Kunden"), icon: "users", href: "#kunden" },
                { label: long("Nachrichten"), icon: "messages", count: many(7), href: "#nachrichten" },
                { label: long("Klärfälle"), icon: "help-hexagon", count: many(3), dot: "bad", href: "#klaerfaelle" },
              ],
            },
            {
              label: "Rechnungen",
              items: [
                { label: long("Alle Belege"), icon: "files", href: "#alle" },
                {
                  label: long(name()),
                  icon: "file-export",
                  hint: "Belege, die wir schreiben",
                  items: [
                    { label: long("Wir bekommen"), icon: "arrow-down-left", count: many(7), href: "#bekommen", current: true },
                    { label: "Wir zahlen", icon: "arrow-up-right", count: many(2), href: "#zahlen" },
                    { label: "Abrechnungen", icon: "calculator", count: many(5), href: "#abrechnungen" },
                    { label: "Mahnungen", icon: "bell-ringing", count: many(3), href: "#mahnungen" },
                  ],
                },
                {
                  label: long("Rechnungseingang"),
                  icon: "file-import",
                  hint: "Belege, die wir bekommen",
                  count: many(3),
                  items: [
                    { label: "Eingang zahlen", icon: "arrow-up-right", count: many(3), href: "#ein-zahlen" },
                    { label: "Eingang bekommen", icon: "arrow-down-left", href: "#ein-bekommen" },
                  ],
                },
              ],
            },
            {
              label: "Geld",
              items: [
                { label: "Fälligkeiten", icon: "calendar-due", count: many(9), href: "#faellig" },
                { label: "Konten", icon: "building-bank", href: "#konten", menu: choices },
                { label: "Offene Posten", icon: "arrows-join-2", count: many(12), href: "#opos" },
              ],
            },
          ]}
          foot={[{ label: "Einstellungen", icon: "settings", href: "#einstellungen" }]}
        />
      }
    >
      <Pane label="Liste">
        <Text>Wir bekommen</Text>
      </Pane>
    </Workspace>
  );
}
