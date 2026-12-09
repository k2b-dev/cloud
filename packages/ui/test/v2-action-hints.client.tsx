import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, Button, Chip, Inline, menuKeys, Pane, Section, Text, Tools, Workspace } from "../src/v2";

const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane
          label="Aurora"
          head={
            <Bar
              start="Aurora"
              end={
                <Button icon="device-floppy" keys={menuKeys("mod+s")}>
                  Speichern
                </Button>
              }
            />
          }
        >
          <Section title="Projektstatus">
            <Inline>
              <Chip status="ok" title="Alle sieben Prüfungen sind erfolgreich abgeschlossen.">
                Bereit
              </Chip>
              <Chip tag color="#0f766e" title="Projekt Aurora seit Dezember">
                <span>Aurora</span>
              </Chip>
              <Chip title="Projektübersicht öffnen" href="#project">
                Projekt
              </Chip>
              <Chip title="Nach offenen Aufgaben filtern" onClick={() => {}}>
                Offen
              </Chip>
            </Inline>
            <Text>Kurze Wörter bleiben lesbar. Ihr Titel erklärt die Bedeutung.</Text>
          </Section>
          <Section title="Werkzeuge">
            <Tools>
              <Button variant="text" keys={menuKeys("mod+k")}>
                Suchen
              </Button>
              <Button variant="text" disabled keys={menuKeys("mod+e")}>
                Exportieren
              </Button>
              <Button variant="ghost" icon="copy" label="Kopieren" keys={menuKeys("mod+c")} />
            </Tools>
          </Section>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
