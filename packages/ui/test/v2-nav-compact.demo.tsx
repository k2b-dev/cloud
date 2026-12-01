import { Nav, Pane, Text, Workspace } from "../src/v2";

// A sidebar as the approved compact mockup draws it (01.12.): the app's name with its search, two groups with labels,
// plain entries with counts, a fold with a quiet line under its name that holds the open entry one level further in,
// and an entry at the foot. The numbers of nav-compact.browser.test come from that mockup.
export function Demo() {
  return (
    <Workspace
      sidebar={
        <Nav
          title="Auftrag"
          icon="briefcase"
          actions={[{ label: "Im Auftrag suchen", icon: "search", onClick: () => {} }]}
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
                  ],
                },
              ],
            },
          ]}
          foot={[{ label: "Papierkorb", icon: "trash", href: "#papierkorb" }]}
        />
      }
    >
      <Pane label="Liste">
        <Text>Wir bekommen</Text>
      </Pane>
    </Workspace>
  );
}
