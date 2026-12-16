import { render } from "solid-js/web";
import { Bar, Button, Menu, Pane, RecordHead, Tabs, Text, Workspace } from "../src/v2";

// A record's own head (RecordHead as a pane's head), as Accounts' account record has it (accounts-v2-mockup v4): the
// person, one quiet line, the deeds, four facts and the tabs. Beside it, a pane whose head bar holds a RecordHead in
// its start, which stays the identity in the bar's line.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("object-head: #root is missing");
render(
  () => (
    <Workspace>
      <Pane.Split>
        <Pane
          detail
          label="Milan Horvat"
          back={{ label: "Personen", href: "#" }}
          head={
            <RecordHead
              avatar={{ name: "Milan Horvat" }}
              name={root.dataset.name ?? "Milan Horvat"}
              kinds={root.dataset.name ? ["Privatkunde"] : undefined}
              meta="milan.horvat · Vollkonto · Login · Lokal"
              actions={
                <>
                  <Button icon="pencil">Bearbeiten</Button>
                  <Button variant="ghost" icon="x" label="Schließen" href="#" closes />
                  <Menu label="Weitere Aktionen" items={[{ label: "Sperren", icon: "lock" }]} />
                </>
              }
              facts={[
                { label: "Status", value: "Aktiv", status: "ok" },
                { label: "Zuletzt angemeldet", value: "20.11., 08:00", hint: "vor 8 Tagen" },
                { label: "Läuft ab", value: "31.03.2027" },
                { label: "Gruppen", value: "7", hint: "direkt" },
              ]}
              problem="Das Passwort läuft in 3 Tagen ab"
              note={{
                tone: "bad",
                icon: "alert-triangle",
                title: "Morgen löscht die Cloud dieses Konto",
                text: "Es endet am 03.12.2026. Gelöscht wird mit allen Gruppen und Freigaben; zurückholen geht nicht.",
                action: { label: "Verlängern" },
              }}
              tabs={
                <Tabs
                  label="Bereiche des Kontos"
                  items={[
                    { label: "Überblick", icon: "layout-grid", current: true },
                    { label: "Gruppen", icon: "users-group", count: 7 },
                    { label: "API Keys", icon: "key", count: 2 },
                    { label: "Geräte", icon: "device-laptop", count: 1 },
                  ]}
                />
              }
            />
          }
        >
          <Text>Angaben</Text>
        </Pane>
        <Pane
          side
          label="Lauf"
          width={{ fixed: 360 }}
          head={
            <Bar
              start={
                <RecordHead
                  mark={{ icon: "player-play", color: "#0891b2" }}
                  name="Nachtlauf"
                  ids={[{ label: "Kunde", value: "K7R2M", href: "/customers/K7R2M", copy: true }]}
                  meta="Job · Notizbücher"
                />
              }
            />
          }
        >
          <Text>Lauf</Text>
        </Pane>
      </Pane.Split>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
