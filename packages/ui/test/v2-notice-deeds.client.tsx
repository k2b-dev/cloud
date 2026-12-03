import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Notice, Pane, Text, Workspace } from "../src/v2";

// A notice with four deeds over a note (`Notice deeds`, test of src/v2/notice-deeds.browser.test.ts), as a device copy
// that could not be saved: `window.__k2NoticeDeeds` holds every deed taken.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2NoticeDeeds: string[];
  }
}

window.__k2NoticeDeeds = [];
const take = (label: string) => ({ label, onClick: () => window.__k2NoticeDeeds.push(label) });
const root = document.getElementById("root");
if (!root) throw new Error("notice deeds: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane label="Notiz">
          <Notice
            tone="warn"
            deeds={[take("Erneut versuchen"), take("In diesem Tab bearbeiten"), take("Text kopieren"), take("Verwerfen")]}
          >
            Dieses Gerät konnte deine Änderungen nicht speichern. Eine Kopie liegt noch hier, bis du sie behältst oder
            verwirfst.
          </Notice>
          <Text>Kühlkette prüfen: Die Lieferung aus Hamburg kommt am Donnerstag.</Text>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
