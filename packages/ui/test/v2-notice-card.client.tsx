import { render } from "solid-js/web";
import { Notice, Pane, Section, Text, Workspace } from "../src/v2";

// The reader of a conversation as the approved Mail mockup draws it (Notice inset): the summary by AI and an internal
// note stand as cards on the text edges of the reading column, a failed figure with its way out below them.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("notice-card: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Angebot Eichenplatten">
        <Notice tone="ai" title="Kurz gesagt" inset>
          Brandt liefert 14 Eichenplatten in KW 49, wenn bis Freitag bestellt wird. Offen ist nur, ob die Kanten geölt kommen.
        </Notice>
        <Section title="Henrik Brandt">
          <Text>Guten Tag Frau Solberg, die 14 Platten können wir in KW 49 liefern.</Text>
        </Section>
        <Notice tone="note" title="Interne Notiz von Ada Renz" meta="gestern, 15:58" icon={false} inset>
          Brandt war bei der letzten Lieferung zwei Tage zu spät. Termin schriftlich bestätigen lassen.
        </Notice>
        <Notice tone="bad" inset actions={[{ label: "Erneut versuchen", icon: "refresh" }]}>
          Die Zahlen sind gerade nicht verfügbar.
        </Notice>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
