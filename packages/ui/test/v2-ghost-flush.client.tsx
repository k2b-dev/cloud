import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Button, Chip, Inline, Pane, Popover, Text, Workspace } from "../src/v2";

// Ghost buttons with words that start a value (`flush`), as Cloud's people picker and Grids' record draw them: a value
// column with a line of text, a picker whose "Hinzufügen" wraps to the next line under its chips, one that follows a
// chip on the same line, and a "Datei hinzufügen" alone. The test measures where their words stand.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("ghost flush: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane label="Datensatz">
          {/* the column stands inside the pane's edge, as a record's values do */}
          <div id="column" style={{ width: "260px", display: "grid", gap: "12px", margin: "16px 24px" }}>
            <Text>Anna Berg</Text>
            <div id="wrapped">
              <Inline wrap>
                <Chip remove={{ name: "Ada Lovelace entfernen", onClick: () => {} }}>Ada Lovelace</Chip>
                <Chip remove={{ name: "Grace Hopper entfernen", onClick: () => {} }}>Grace Hopper</Chip>
                <Popover title="Personen" variant="ghost" flush icon="plus" content={<Text>Suche</Text>}>
                  Hinzufügen
                </Popover>
              </Inline>
            </div>
            <div id="beside">
              <Inline wrap>
                <Chip>Ada</Chip>
                <Popover title="Personen" variant="ghost" flush icon="plus" content={<Text>Suche</Text>}>
                  Hinzufügen
                </Popover>
              </Inline>
            </div>
            <div id="alone">
              <Button variant="ghost" flush icon="upload">
                Datei hinzufügen
              </Button>
            </div>
            <div id="rtl" dir="rtl" style={{ display: "grid", "justify-items": "start", gap: "12px" }}>
              <Text>آنا برگ</Text>
              <Button variant="ghost" flush icon="upload">
                افزودن پرونده
              </Button>
            </div>
          </div>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
