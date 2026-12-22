import { createSignal } from "solid-js";
import {
  Bar,
  Button,
  Field,
  List,
  Pane,
  Row,
  SelectionBar,
  SignatureInput,
  type SignatureValue,
  StatusRow,
  Tabs,
  Text,
  UnsavedBar,
  Workspace,
} from "../src/v2";

export function Touch() {
  const [picked, select] = createSignal(true);
  const [signature, sign] = createSignal<SignatureValue | null>(null);
  return (
    <Workspace touch={{ menu: { label: "Menu", onClick: () => select(false) } }}>
      <Pane label="Handover">
        <List>
          <Row
            lines={["Amira Lane", "Team"]}
            select={{ mode: "row", selected: picked(), onChange: select }}
            end={<Button icon="chevron-right" variant="ghost" label="Details" onClick={() => {}} />}
          />
        </List>
        <Field label="Signature" required>
          <SignatureInput value={signature()} onChange={sign} />
        </Field>
      </Pane>
    </Workspace>
  );
}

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

/**
 * Dirty with entries chosen as the page loads, the status row in the head's one row beside views and the page's deed;
 * its filters are not on the server's page (it shows the selection), and the page that comes alive makes none.
 */
export const Joined = () => (
  <Workspace primary={{ label: "Retoure erfassen", icon: "plus" }}>
    <Pane
      label="Retouren"
      head={
        <Bar
          start={
            <Tabs
              label="Ansichten"
              items={[
                { label: "Offen", count: 24, href: "#offen", current: true },
                { label: "In Prüfung", count: 9, href: "#pruefung" },
                { label: "Erledigt", href: "#erledigt" },
              ]}
            />
          }
          end={
            <Button variant="primary" icon="plus" floats>
              Retoure erfassen
            </Button>
          }
        />
      }
      status={
        <StatusRow
          lead="24 offen"
          facts={[{ value: 4, after: "seit über 14 Tagen" }]}
          filters={
            <Button variant="ghost" icon="filter" menu>
              Alle Gründe
            </Button>
          }
        />
      }
    >
      <Text>Retouren</Text>
      <UnsavedBar changes={{ count: () => 1, discard: () => {}, save: async () => {} }} />
      <SelectionBar
        count={7}
        actions={[
          { label: "Als geprüft markieren", icon: "checks", primary: true, onClick: () => {} },
          { label: "Gutschrift erstellen", icon: "receipt-refund", onClick: () => {} },
          { label: "Rücksendeetiketten drucken", icon: "printer", onClick: () => {} },
          { label: "Lagerplatz zuweisen", icon: "building-warehouse", onClick: () => {} },
        ]}
        more={[{ label: "Ablehnen", icon: "ban", danger: true, onClick: () => {} }]}
        onClear={() => {}}
      />
    </Pane>
  </Workspace>
);
