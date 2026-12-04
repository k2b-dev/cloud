import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Avatar, Pane, RecordHead, Text, Workspace } from "../src/v2";

// A record's head with five facts (src/v2/record-head-facts.browser.test.ts), as Mail's reader has them: where it
// stands, who has it, what is linked, its tags, and who reads along, which comes and goes while the page is open
// (`window.__reading`). Beside a list of 760 px, so the record is about as wide as Mail's reader at 1440 px (692 px)
// and the fifth wraps. Who has it and who reads along show their faces, as in Mail.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** Who reads along comes (true) or goes (false). */
    __reading?: (reading: boolean) => void;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("record-head-facts: #root is missing");
const [reading, setReading] = createSignal(true);
window.__reading = setReading;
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
            <RecordHead
              name="Angebot Eichenplatten – Liefertermin"
              meta="3 Nachrichten · Holzwerk Brandt · seit Di, 10:00"
              facts={[
                { label: "Stand", value: "Wartet auf Antwort", status: "warn" },
                {
                  label: "Zuständig",
                  value: (
                    <>
                      <Avatar name="Mira Solberg" decorative />
                      Mira Solberg
                    </>
                  ),
                },
                { label: "Verknüpft", value: "Angebot 4471 prüfen" },
                { label: "Tags", value: "Angebot" },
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
