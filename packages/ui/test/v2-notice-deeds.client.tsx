import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Notice, Pane, Text, Workspace } from "../src/v2";

// A notice with four deeds over a note (`Notice deeds`, test of src/v2/notice-deeds.browser.test.ts), as a device copy
// that could not be saved: `window.__k2NoticeDeeds` holds every deed taken. `window.__k2NoticeCase`, set before it
// mounts, picks other deeds: "short", "long" and "overlong" names, "bare" (no sign), "beside" (deeds and a primary at
// once).

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2NoticeDeeds: string[];
    __k2NoticeCase?: "short" | "long" | "overlong" | "bare" | "beside";
  }
}

window.__k2NoticeDeeds = [];
const take = (label: string) => ({ label, onClick: () => window.__k2NoticeDeeds.push(label) });
type Four = readonly [string, string, string, string];
const lists: Record<"four" | "short" | "long" | "overlong", Four> = {
  four: ["Erneut versuchen", "In diesem Tab bearbeiten", "Text kopieren", "Verwerfen"],
  short: ["Ja", "Nein", "Später", "OK"],
  // names that take two lines in a column of a phone of 320 px
  long: ["Änderungen behalten", "In diesem Tab bearbeiten", "Text kopieren", "Alles verwerfen"],
  // a name longer than two lines there
  overlong: [
    "Änderungen in diesem Browser wiederherstellen",
    "In diesem Tab weiter bearbeiten und die andere Fassung verwerfen",
    "Text kopieren",
    "Verwerfen",
  ],
};
const which = window.__k2NoticeCase;
const names = which === "short" || which === "long" || which === "overlong" ? lists[which] : lists.four;
const root = document.getElementById("root");
if (!root) throw new Error("notice deeds: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane label="Notiz">
          <Notice
            tone="warn"
            icon={window.__k2NoticeCase === "bare" ? false : undefined}
            deeds={[take(names[0]), take(names[1]), take(names[2]), take(names[3])]}
            {...(window.__k2NoticeCase === "beside" ? { primary: take("Neu laden") } : {})}
          >
            Dieses Gerät konnte deine Änderungen nicht speichern. Eine Kopie liegt noch hier, bis du sie behältst oder verwirfst.
          </Notice>
          <Text>Kühlkette prüfen: Die Lieferung aus Hamburg kommt am Donnerstag.</Text>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
