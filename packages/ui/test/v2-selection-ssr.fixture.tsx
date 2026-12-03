import { Pane, SelectionBar, StatusRow, Text, UnsavedBar, Workspace } from "../src/v2";

/** A pane that is dirty and has entries chosen as the page loads; the SelectionBar comes before the UnsavedBar. */
export const Fixture = () => (
  <Workspace>
    <Pane label="Retouren" status={<StatusRow lead="24 offen" />}>
      <Text>Retouren</Text>
      <SelectionBar count={3} actions={[{ label: "Als geprüft markieren", icon: "checks", onClick: () => {} }]} onClear={() => {}} />
      <UnsavedBar changes={{ count: () => 1, discard: () => {}, save: async () => {} }} />
    </Pane>
  </Workspace>
);

/** A pane with entries chosen and long deeds as the page loads: the bar before its first fit. */
export const Chosen = () => (
  <Workspace>
    <Pane label="Retouren" status={<StatusRow lead="24 offen" />}>
      <Text>Retouren</Text>
      <SelectionBar
        count={3}
        actions={[
          { label: "In ein anderes Lager umbuchen", icon: "arrows-exchange", primary: true, onClick: () => {} },
          { label: "Etiketten für den Versand drucken", icon: "printer", onClick: () => {} },
          { label: "Als CSV-Datei mit allen Feldern exportieren", icon: "download", onClick: () => {} },
          { label: "Preis und Bestand gemeinsam ändern", icon: "edit", onClick: () => {} },
        ]}
        more={[{ label: "Löschen", icon: "trash", danger: true, onClick: () => {} }]}
        onClear={() => {}}
      />
    </Pane>
  </Workspace>
);
