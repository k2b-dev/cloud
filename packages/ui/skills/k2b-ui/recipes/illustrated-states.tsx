// Recipe: a main page that is empty, failed or opened for the first time, with a spot illustration above its title,
// sentence and one way out, in the middle of the place. The picture follows the app's colour and the theme by itself;
// pick the motif that says what the place is, never draw one. Dense lists, toolbars and dialogs keep the round sign.
// The head and a quiet line of facts stay in every state, so nothing above the place moves; the line says who shares the
// folder and never repeats what the state says (no "0 Dateien" above "Dieser Ordner ist leer"). One main action per
// screen: the empty folder's "Hochladen" is the one the floating button repeats (`floats`), so on the phone only the
// floating button offers it.
import { Bar, Button, Empty, Facts, Failed, Illustration, Nav, Pane, Text, Workspace } from "@k2b/ui/v2";

type State = "empty" | "failed" | "search" | "locked" | "welcome";

const folders = [
  { label: "Zuletzt", icon: "clock" },
  { label: "Meine Dateien", icon: "folders", current: true },
  { label: "Geteilt", icon: "users" },
  { label: "Papierkorb", icon: "trash" },
];

export default function Folder(props: { state?: State }) {
  const state = () => props.state ?? "empty";
  return (
    <Workspace
      primary={{ label: "Hochladen", icon: "upload", href: "#hochladen" }}
      sidebar={
        <Nav
          title="Dateien"
          icon="folder"
          primary={{ label: "Hochladen", icon: "upload", href: "#hochladen" }}
          groups={[{ items: folders.map((folder) => ({ ...folder, href: `#${folder.icon}` })) }]}
        />
      }
      head={
        <Bar
          start={<Text weight="strong">{state() === "welcome" ? "Meine Dateien" : "Neubau Halle 3"}</Text>}
          end={
            <>
              <Button variant="ghost" icon="search" label="Suchen" />
              <Button variant="ghost" icon="dots" label="Weitere Aktionen" />
            </>
          }
        />
      }
    >
      <Pane label="Neubau Halle 3">
        <Facts
          inline
          items={
            state() === "locked"
              ? [{ label: "Angelegt von", value: "Mara Schulz" }]
              : [
                  { label: "Geteilt mit", value: "Team Bau" },
                  { label: "Personen", value: "3" },
                ]
          }
        />
        {state() === "failed" ? (
          <Failed
            illustration={<Illustration name="error" />}
            title="Konnte nicht geladen werden"
            text="Die Verbindung zum Server ist unterbrochen. Was du schon gespeichert hast, bleibt erhalten."
            onRetry={() => location.reload()}
          />
        ) : state() === "search" ? (
          <Empty
            illustration={<Illustration name="search" />}
            title="Nichts gefunden für „Angebot 2027“"
            text="Prüf die Schreibweise oder such in allen Ordnern."
            action={{ label: "In allen Ordnern suchen", icon: "search", href: "#alle" }}
          />
        ) : state() === "locked" ? (
          <Empty
            illustration={<Illustration name="lock" />}
            title="Kein Zugriff auf diesen Ordner"
            text="Mara Schulz hat ihn angelegt und kann dich hinzufügen."
            action={{ label: "Zugriff anfragen", icon: "key", href: "#anfragen" }}
          />
        ) : state() === "welcome" ? (
          <Empty
            illustration={<Illustration name="welcome" />}
            title="Willkommen in Dateien"
            text="Leg deinen ersten Ordner an oder lade Dateien hoch, die du schon hast."
            action={{ label: "Ordner anlegen", icon: "folder-plus", href: "#neu" }}
          />
        ) : (
          <Empty
            illustration={<Illustration name="folder" />}
            title="Dieser Ordner ist leer"
            text="Zieh Dateien hierher oder lade sie hoch."
            action={{ label: "Hochladen", icon: "upload", href: "#hochladen", floats: true }}
          />
        )}
      </Pane>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  failed: () => <Folder state="failed" />,
  "no results": () => <Folder state="search" />,
  "no access": () => <Folder state="locked" />,
  "first start": () => <Folder state="welcome" />,
};
