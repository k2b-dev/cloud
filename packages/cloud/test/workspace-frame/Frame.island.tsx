import { Bar, Nav, navRail, Pane, Text, Workspace } from "@k2b/ui/v2";

declare global {
  interface Window {
    /** The deeds of the sidebar a person chose, in order. */
    __frameDeeds?: string[];
  }
}

const did = (deed: string) => () => {
  window.__frameDeeds = [...(window.__frameDeeds ?? []), deed];
};

/** An app's whole frame in one island, as Mail and Grids draw theirs: the browser renders it again over the server's. */
export default function Frame() {
  return (
    <Workspace
      collapsible={navRail}
      head={<Bar start={<Text type="lead">Offene Aufträge</Text>} />}
      sidebar={
        <Nav
          title="Auftrag"
          icon="briefcase"
          actions={[{ label: "In Auftrag suchen", icon: "search", onClick: did("search") }]}
          primary={{ label: "Neuer Auftrag", icon: "plus", onClick: did("create") }}
          groups={[{ items: [{ label: "Offen", icon: "inbox", href: "/app/frame", current: true }] }]}
        />
      }
    >
      <Pane label="Liste">
        <Text>Küchenfront Eiche</Text>
      </Pane>
    </Workspace>
  );
}
