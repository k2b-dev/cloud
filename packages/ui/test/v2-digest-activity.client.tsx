import { render } from "solid-js/web";
import { Digest, Pane, Section, Text, Workspace } from "../src/v2";

// A log of what people did (Digest activity) across a whole pane: an entry without a place, one with a place, and one
// with a note the person wrote. Where the list is wide the time stands at the end of the sentence's line, and an entry
// without a place keeps one line; on the phone the time stands on the quiet line under the sentence.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("digest-activity: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Aktivität">
        <Section title="Aktivität">
          <Digest
            label="Aktivität"
            activity={[
              {
                person: { name: "Kim Beispiel" },
                text: (
                  <>
                    <Text weight="strong">Kim Beispiel</Text> hat sich angemeldet
                  </>
                ),
                time: "09:42",
              },
              {
                person: { name: "Sami Beispiel" },
                text: (
                  <>
                    <Text weight="strong">Sami Beispiel</Text> hat <Text weight="strong">Haus Bergmann</Text> angelegt
                  </>
                ),
                time: "gestern, 16:40",
                place: "Kunden",
              },
              {
                person: { name: "Jonas Kern" },
                text: (
                  <>
                    <Text weight="strong">Jonas Kern</Text> hat eine Notiz geschrieben
                  </>
                ),
                time: "heute, 08:40",
                note: "Rücklicht-Kabel war gebrochen, getauscht. Fehlt nur noch der Belag.",
              },
            ]}
          />
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
