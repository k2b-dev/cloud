import { render } from "solid-js/web";
import { Bar, Button, Inline, Pane, Section, Text, Workspace } from "../src/v2";

// A task for a wide screen only (`Pane wideOnly`, `Button wideOnly`; test of src/v2/wide-only.browser.test.ts): a table's
// settings, with the deed that opens them in another pane's head. On the phone the settings say one sentence in place
// of their content, and the deed is not there. `window.__k2WideCase`, set before it mounts: "text" (the pane holds loose
// words, as while it loads), "center" (two centred starts ending in a section, one for a wide screen only) or "note"
// (the phone's note with a title and a way out).

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2WideCase?: "text" | "center" | "note";
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("wide only: #root is missing");
const start = (wideOnly?: string) => (
  <Pane label={wideOnly ? "Einrichten" : "Start"} center wideOnly={wideOnly}>
    <Text type="lead">Lege die erste Tabelle an.</Text>
    <Section title="Vorlagen">
      <Text>Kunden, Aufträge, Lager</Text>
    </Section>
  </Pane>
);
render(
  () =>
    window.__k2WideCase === "note" ? (
      <Workspace>
        <Pane
          label="Felder"
          wideOnly={{
            title: "Tabellen richtest du am Computer ein",
            text: "Felder, Regeln und Darstellung brauchen Platz. Auf dem Telefon arbeitest du mit den Datensätzen.",
            action: { label: "Zur Tabelle", href: "#tabelle" },
          }}
        >
          <Section title="Felder">
            <Text>Name, Firma, E-Mail</Text>
          </Section>
        </Pane>
      </Workspace>
    ) : window.__k2WideCase === "text" ? (
      <Workspace>
        <Pane label="Felder" wideOnly="Tabellen richtest du am Computer ein.">
          Wird geladen …
        </Pane>
      </Workspace>
    ) : window.__k2WideCase === "center" ? (
      <Workspace>
        <Pane.Split>
          {start()}
          {start("Tabellen richtest du am Computer ein.")}
        </Pane.Split>
      </Workspace>
    ) : (
      <Workspace>
        <Pane.Split>
          <Pane
            label="Kunden"
            head={
              <Bar
                start={<Text type="lead">Kunden</Text>}
                end={
                  <Inline>
                    <Text muted wideOnly>
                      zuletzt heute
                    </Text>
                    <Button variant="ghost" icon="settings" label="Tabelle einrichten" href="#einrichten" wideOnly />
                  </Inline>
                }
              />
            }
            status={<Bar phoneOnly start={<Text muted>zuletzt heute, am Telefon</Text>} />}
          >
            <Text>12 Kunden</Text>
          </Pane>
          <Pane label="Felder" head={<Bar start={<Text type="lead">Felder</Text>} />} wideOnly="Tabellen richtest du am Computer ein.">
            <Section title="Felder">
              <Text>Name, Firma, E-Mail</Text>
            </Section>
          </Pane>
        </Pane.Split>
      </Workspace>
    ),
  root,
);
window.__k2Mounted = true;
