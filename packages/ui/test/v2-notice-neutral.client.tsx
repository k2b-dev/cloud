import { render } from "solid-js/web";
import { Notice, Pane, Section, Text, Workspace } from "../src/v2";

// A neutral notice beside a note (Notice tone="neutral"): words to read that are no warning, as a band and as a card.
// The note stays yellow; the neutral one is grey, framed by the line of the page, with a quiet sign.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("notice-neutral: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Wareneingang">
        <Notice tone="neutral" title="Inventur am Freitag">
          Am 12.12. nimmt das Lager ab 14 Uhr nichts an.
        </Notice>
        <Notice tone="neutral">Lieferungen von Brandt kommen ab Januar dienstags.</Notice>
        <Section title="Henrik Brandt">
          <Text>Guten Tag Frau Solberg, die 14 Platten können wir in KW 49 liefern.</Text>
        </Section>
        <Notice tone="neutral" title="Interne Notiz von Ada Renz" meta="gestern, 15:58" inset>
          Termin schriftlich bestätigen lassen.
        </Notice>
        <Notice tone="note" title="Interne Notiz von Ada Renz" meta="gestern, 15:58" inset>
          Brandt war bei der letzten Lieferung zwei Tage zu spät.
        </Notice>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
