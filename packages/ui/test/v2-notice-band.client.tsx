import { render } from "solid-js/web";
import { Button, Dialog, Notice, Pane, Section, Text, Workspace } from "../src/v2";

// Notices as bands from line to line (src/v2/notice-band.browser.test.ts): in a Section, stacked in a pane's column,
// stacked in a Dialog, and one that was a card (`inset`). `__noticeDialog` opens the dialog, else the pane shows alone.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __noticeDialog?: boolean;
  }
}

const dialog = window.__noticeDialog === true;
const root = document.getElementById("root");
if (!root) throw new Error("notice-band: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Einlieferung EL-2612-00001">
        <Section title="Stapel und Listen">
          <Text>Stapel 1 · Fotohalle › Studio 3</Text>
          <Notice tone="note" title="Interne Notiz von Ada Renz" meta="gestern, 15:58">
            Brandt war bei der letzten Lieferung zwei Tage zu spät. Termin schriftlich bestätigen lassen.
          </Notice>
          <Text>Stapel 2 · Annahme › Regal 1</Text>
        </Section>
        <Notice tone="warn">Zwei Listen sind noch nicht erfasst.</Notice>
        <Notice tone="bad" actions={[{ label: "Erneut versuchen", icon: "refresh" }]}>
          Die Zahlen sind gerade nicht verfügbar.
        </Notice>
        <Section title="Zusammenfassung">
          <Text>Angebot Eichenplatten</Text>
        </Section>
        <Notice tone="ai" title="Kurz gesagt" inset>
          Brandt liefert 14 Eichenplatten in KW 49, wenn bis Freitag bestellt wird.
        </Notice>
        <Section title="Abrechnung">
          <Text>Noch nichts abgerechnet.</Text>
        </Section>
      </Pane>
      <Dialog
        title="Liste hinzufügen"
        open={dialog}
        onOpenChange={() => undefined}
        foot={
          <>
            <Button>Abbrechen</Button>
            <Button variant="primary">Hinzufügen</Button>
          </>
        }
      >
        <Notice tone="note">Die Liste übernimmt den Ort des Stapels.</Notice>
        <Notice tone="warn">Der Stapel hat schon drei offene Listen.</Notice>
        <Text>Die neue Liste bekommt die nächste freie Nummer.</Text>
      </Dialog>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
