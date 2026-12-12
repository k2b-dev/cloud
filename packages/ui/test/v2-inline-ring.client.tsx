import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Button, Chip, Inline, Pane, Popover, Text, Workspace } from "../src/v2";

// A line of things as Cloud's people picker draws it (PrincipalPickerV2 in "Personen hinzufügen"): the picked people
// as chips and a ghost "Hinzufügen" that opens the search, in an `Inline` that stands inside another `Inline` beside
// the level and "Freigeben". The test walks it with the keyboard and checks every focus ring.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("inline ring: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane label="Freigabe">
          {/* the line stands under a sentence, as in the dialog, not at the pane's top edge */}
          <Text>Wer darf die Ablage sehen?</Text>
          <Inline>
            <Inline>
              <Chip remove={{ name: "Ada Lovelace entfernen", onClick: () => {} }}>Ada Lovelace</Chip>
              <Popover title="Personen" variant="ghost" flush icon="plus" content={<Text>Suche</Text>}>
                Hinzufügen
              </Popover>
            </Inline>
            <Button variant="primary">Freigeben</Button>
          </Inline>
          {/* the picker before anyone is picked: "Hinzufügen" starts the line, its surface and ring past the edge */}
          <Inline wrap>
            <Popover title="Gruppen" variant="ghost" flush icon="plus" content={<Text>Suche</Text>}>
              Gruppe hinzufügen
            </Popover>
          </Inline>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
