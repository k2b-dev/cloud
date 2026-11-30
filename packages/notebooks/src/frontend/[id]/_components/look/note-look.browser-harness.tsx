import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import type { NoteLook } from "../../../../lib/note-appearance";
import NoteLookHead from "./NoteLook";
import { createNoteLook } from "./note-look";

/**
 * A note's look above a stand-in for its text, as the note page draws it: the look, then the editor's host with the
 * title as its first line. The address picks the look (`look`, JSON) and a reader (`reader=1`); the test answers the
 * API requests itself.
 */
function Harness() {
  const params = new URLSearchParams(window.location.search);
  const look = JSON.parse(params.get("look") ?? '{"icon":null,"cover":null}') as NoteLook;
  const store = createNoteLook({
    notebookId: "Book01",
    noteId: "Note01",
    look,
    images: [
      { id: "Att001", filename: "rampe.svg" },
      { id: "Att002", filename: "halle.svg" },
    ],
    locale: () => "de",
  });
  return (
    <LocaleProvider locale="de">
      {/* the editor theme's column, which app.css narrows beside the comments as on the note page */}
      <style>{".cm-content{max-width:min(100%,var(--notebook-measure));margin-inline:auto;padding-block:4px}"}</style>
      <div
        class="notebook-document-surface nb-note"
        data-comments=""
        style={{ "--notebook-measure": "42rem", display: "flex", height: "100dvh", "flex-direction": "column" }}
      >
        <div data-harness-scroller style={{ flex: "1", "min-height": "0", "overflow-y": "auto" }}>
          <NoteLookHead store={store} canEdit={params.get("reader") !== "1"} me="me" />
          <div class="notebook-comments-host">
            <div class="cm-editor">
              <div class="cm-scroller" style={{ padding: "0 1rem 1rem" }}>
                <div class="cm-content">
                  <div class="cm-line" data-title style={{ "font-size": "30px", "font-weight": "650", "line-height": "1.25" }}>
                    Wareneingang
                  </div>
                  <div class="cm-line" style={{ "font-size": "16px", "line-height": "1.6" }}>
                    Der Wareneingang ist die erste Station im Lager. Hier prüfen wir jede Lieferung, bevor sie ins System gebucht wird.
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </LocaleProvider>
  );
}

render(() => <Harness />, document.getElementById("root")!);
