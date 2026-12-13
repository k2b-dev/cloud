import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { Avatar, Button, Chip, Pane, RecordHead, Text, Workspace } from "../src/v2";

// A record's head with five facts (src/v2/record-head-facts.browser.test.ts), as Mail's reader has them: where it
// stands, who has it, what is linked, its tags with "+", and who reads along. Beside a list of 760 px, so the record is
// about as wide as Mail's reader at 1440 px (692 px) and the fifth wraps. While the page is open, the fifth fact comes
// and goes (`window.__reading`), and the face of who has it comes and goes (`window.__face`).

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** The fifth fact comes (true) or goes (false). */
    __reading?: (reading: boolean) => void;
    /** Who has it shows a face (true) or only a name (false). */
    __face?: (face: boolean) => void;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("record-head-facts: #root is missing");
const amounts = location.search === "?amounts";
const [reading, setReading] = createSignal(true);
const [face, setFace] = createSignal(true);
window.__reading = setReading;
window.__face = setFace;
render(
  () => (
    <Workspace>
      <Pane.Split>
        <Pane label="Unterhaltungen" width={{ fixed: 760 }}>
          <Text>Liste</Text>
        </Pane>
        <Pane
          detail
          headScrolls
          label="Angebot Eichenplatten – Liefertermin"
          back={{ label: "Alle E-Mails", href: "#" }}
          head={
            amounts ? (
              <RecordHead
                name="Rechnung"
                actions={
                  <Button icon="file-check" wideOnly>
                    Rechnung ausstellen
                  </Button>
                }
                meta="Entwurf von Mia Müller, 3. Dez. 2026, 10:30 Uhr · gespeichert um 10:30 Uhr · Buchhaltung und Kundenservice"
                facts={[
                  { label: "Betrag", value: <Chip amount="in">146.908.575,94 €</Chip> },
                  { label: "Stand", value: <Chip>Bereit zur Prüfung durch den Kundenservice</Chip> },
                  {
                    label: "Ausgang",
                    value: (
                      <Chip amount="out" variant="mark">
                        9.146.908.575.123,94 €
                      </Chip>
                    ),
                  },
                ]}
              />
            ) : (
              <RecordHead
                name="Angebot Eichenplatten – Liefertermin"
                meta="3 Nachrichten · Holzwerk Brandt · seit Di, 10:00"
                facts={[
                  { label: "Stand", value: "Wartet auf Antwort", status: "warn" },
                  {
                    label: "Zuständig",
                    value: (
                      <>
                        <Show when={face()}>
                          <Avatar name="Mira Solberg" decorative />
                        </Show>
                        Mira Solberg
                      </>
                    ),
                  },
                  { label: "Verknüpft", value: "Angebot 4471 prüfen" },
                  {
                    label: "Tags",
                    value: (
                      <>
                        Angebot
                        <Button variant="ghost" icon="plus" label="Tag hinzufügen" />
                      </>
                    ),
                  },
                  ...(reading()
                    ? [
                        {
                          label: "Liest mit",
                          value: (
                            <>
                              <Avatar name="Ada Renz" decorative />
                              Ada Renz
                            </>
                          ),
                        },
                      ]
                    : []),
                ]}
              />
            )
          }
        >
          {Array.from({ length: 40 }, (_, index) => (
            <Text>Absatz {index + 1}</Text>
          ))}
        </Pane>
      </Pane.Split>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
