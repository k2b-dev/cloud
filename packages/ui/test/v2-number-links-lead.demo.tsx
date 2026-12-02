import { StatusRow } from "../src/v2/components";
import { List, Row } from "../src/v2/content";
import { Pane, Workspace } from "../src/v2/layout";

// Status rows whose lead leads somewhere, with room for its words: alone, and beside a linked figure.
export const Demo = () => (
  <Workspace>
    <Pane label="Anträge" status={<StatusRow lead="3 Anträge warten auf dich" href="#antraege" />}>
      <StatusRow lead="7 Bestellungen" href="#bestellungen" facts={[{ value: 2, after: "offen", href: "#offen" }]} />
      <List label="Anträge">
        <Row lines={["Reisekosten", "heute"]} href="#reisekosten" />
      </List>
    </Pane>
  </Workspace>
);
