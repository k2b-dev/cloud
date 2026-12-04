import { Pane, Text, type WidthPersistence, Workspace } from "../src/v2";

// A packing desk at 1900 px: a sidebar, the packing list and the scan side by side with widths of their own, and the
// delivery taking the rest. The grip between the list and the scan moves just those two (#5387).
export type PairSnapshot = { split: WidthPersistence };

export const Fixture = (props: PairSnapshot) => (
  <Workspace sidebar={<Text>Lager</Text>} sidebarWidth={{ min: 200, default: 248 }} sidebarLabel="Breite der Navigation">
    <Pane.Split persist={props.split}>
      <Pane label="Packliste" persistIndex={0} width={{ min: 280, default: 360 }}>
        <Text>Zwölf Positionen, drei gepackt</Text>
      </Pane>
      <Pane label="Scan" persistIndex={1} width={{ min: 320, default: 440 }}>
        <Text>Artikel scannen</Text>
      </Pane>
      <Pane label="Lieferung">
        <Text>Lieferschein und Etikett</Text>
      </Pane>
    </Pane.Split>
  </Workspace>
);
