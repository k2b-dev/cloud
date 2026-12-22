// Recipe: use the same illustration and sentence in a pane or a section with room to spare.
// The translator places the one action in the sentence. Keep controls in a menu to a single line.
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
            text="Die Verbindung ist unterbrochen. {action}?"
            retryLabel="Noch einmal versuchen"
            onRetry={() => location.reload()}
          />
        ) : state() === "search" ? (
          <Empty
            illustration={<Illustration name="search" />}
            title="Nichts gefunden für „Angebot 2027“"
            text="Prüf die Schreibweise oder {action}."
            inlineAction={{ label: "such in allen Ordnern", href: "#alle" }}
          />
        ) : state() === "locked" ? (
          <Empty
            illustration={<Illustration name="lock" />}
            title="Kein Zugriff auf diesen Ordner"
            text="Du kannst Mara Schulz {action}."
            inlineAction={{ label: "um Zugriff bitten", href: "#anfragen" }}
          />
        ) : state() === "welcome" ? (
          <Empty
            illustration={<Illustration name="welcome" />}
            title="Willkommen in Dateien"
            text="Hier kannst du {action}."
            inlineAction={{ label: "deinen ersten Ordner anlegen", href: "#neu" }}
          />
        ) : (
          <Empty
            illustration={<Illustration name="folder" />}
            title="Dieser Ordner ist leer"
            text="Zieh Dateien hierher oder {action}."
            inlineAction={{ label: "wähle sie aus", href: "#hochladen" }}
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
