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
