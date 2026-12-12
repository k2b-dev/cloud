import { Bar, Pane, Section, Table, Text, Workspace } from "../src/v2";

// A windowed table of 400 rows in a pane twice: beside a section and a note, as an admin page puts a list among its
// sections (#6124), and alone, as a list page fills its pane. The first flows with the pane; the second scrolls itself.
type Base = { id: string; name: string; size: string };
const bases: Base[] = Array.from({ length: 400 }, (_, index) => ({ id: `b${index}`, name: `Basis ${index}`, size: `${index} MB` }));
const columns = [
  { title: "Basis", cell: (row: Base) => row.name },
  { title: "Größe", align: "end" as const, cell: (row: Base) => row.size },
];

export function Demo() {
  return (
    <Workspace>
      <Pane.Split>
        <Pane label="Neben Inhalt" width={{ min: 360, default: 640 }}>
          <Section title="Speicher">
            <Text>Alle Basen teilen sich den Speicher dieser Cloud.</Text>
          </Section>
          <Section title="Aufbewahrung">
            <Text>Rohwerte bleiben 30 Tage, Stundenwerte ein Jahr.</Text>
            <Text>Eine Basis kann kürzer aufbewahren, nie länger.</Text>
            <Text>Was älter ist, löscht die Cloud jede Nacht.</Text>
          </Section>
          <Section title="Gesperrt">
            <Text>Zwei Basen schreiben nicht, bis ihr Speicher wieder frei ist.</Text>
            <Text>Ihre Werte bleiben lesbar.</Text>
          </Section>
          <Table label="Basen neben Inhalt" rows={bases} rowKey={(row) => row.id} virtual={{}} columns={columns} />
          <Bar
            start={
              <Text type="meta" muted>
                Nur Beträge, keine Werte.
              </Text>
            }
          />
        </Pane>
        <Pane label="Allein">
          <Table label="Basen allein" rows={bases} rowKey={(row) => row.id} virtual={{}} columns={columns} />
        </Pane>
      </Pane.Split>
    </Workspace>
  );
}
