import { render } from "solid-js/web";
import { Notice, Pane, Workspace } from "../src/v2";

// Every tone of a notice (Notice tone), as a band without a title, with a title, and with a title and who and when: the
// words are one size in every tone, so a warning reads as large as a note.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const tones = ["neutral", "note", "ai", "warn", "bad"] as const;

const root = document.getElementById("root");
if (!root) throw new Error("notice-tones: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Wareneingang">
        {tones.map((tone) => (
          <Notice tone={tone}>Lieferungen von Brandt kommen ab Januar dienstags.</Notice>
        ))}
        {tones.map((tone) => (
          <Notice tone={tone} title="Inventur am Freitag">
            Am 12.12. nimmt das Lager ab 14 Uhr nichts an.
          </Notice>
        ))}
        {tones.map((tone) => (
          <Notice tone={tone} title="Interne Notiz von Ada Renz" meta="gestern, 15:58">
            Termin schriftlich bestätigen lassen.
          </Notice>
        ))}
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
