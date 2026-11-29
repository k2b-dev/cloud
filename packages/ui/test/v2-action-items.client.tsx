import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { List, Pane, Row, StatusRow, Workspace } from "../src/v2";

// A selection of mails whose last deed is "Später" with its times (Mail's "Später ›", #4157): an `Action` with `items`.
// The test sets the column's width: wide, every deed stands and "Später" opens its times; narrow, "Später" folds into
// the bar's "…" as a submenu (seven deeds, so it folds at 320 px in any engine's letters). Every deed writes its words
// to `window.__k2Deeds`.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Deeds?: string[];
  }
}

const deed = (words: string) => () => {
  window.__k2Deeds = [...(window.__k2Deeds ?? []), words];
};

const root = document.getElementById("root");
if (!root) throw new Error("action items: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane
          label="Posteingang"
          status={
            <StatusRow
              lead=""
              selection={{
                count: "3 ausgewählt",
                actions: [
                  { label: "Archivieren", icon: "archive", onClick: deed("Archivieren") },
                  { label: "Verschieben", icon: "folder-symlink", onClick: deed("Verschieben") },
                  { label: "Löschen", icon: "trash", onClick: deed("Löschen") },
                  { label: "Als gelesen markieren", icon: "mail-opened", onClick: deed("Als gelesen markieren") },
                  { label: "Markieren", icon: "flag", onClick: deed("Markieren") },
                  { label: "Weiterleiten", icon: "arrow-forward", onClick: deed("Weiterleiten") },
                  {
                    label: "Später",
                    icon: "clock",
                    items: [
                      { label: "In einer Stunde", onClick: deed("In einer Stunde") },
                      { label: "Morgen früh", onClick: deed("Morgen früh") },
                      { label: "Nächste Woche", onClick: deed("Nächste Woche") },
                    ],
                  },
                ],
                clear: { label: "Auswahl aufheben", onClick: () => {} },
              }}
            />
          }
        >
          <List label="Nachrichten">
            <Row lines={["Angebot Lackfabrik Nordhaus"]} />
          </List>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
