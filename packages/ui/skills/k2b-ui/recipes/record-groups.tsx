// Recipe: a record tab with groups. A Band in a tone carries the one statement of the tab; one Section for the area;
// one Group per thing that belongs together (here a delivery). A finished one is folded to its head. Inside a group: a
// sentence, its way, a table, facts; no lines, no nesting.
import {
  Band,
  Bar,
  Button,
  Chip,
  Empty,
  Facts,
  Failed,
  Group,
  Loading,
  Pane,
  Progress,
  RecordHead,
  Section,
  Steps,
  Table,
  Tabs,
  Text,
  Workspace,
} from "@k2b/ui/v2";

type Settlement = { day: string; items: string; when: string; workday: number; amount: string; estimate: boolean };

const settlements: Settlement[] = [
  { day: "15. Nov.", items: "10 Artikel", when: "15. Dez.", workday: 5, amount: "180,00 €", estimate: true },
  { day: "24. Nov.", items: "8 Artikel", when: "15. Jan.", workday: 0, amount: "offen", estimate: false },
];

// `empty`: a customer without a delivery yet; `loading` and `failed`: the deliveries of this tab. `ways`: the older
// deliveries show their ways too: one paid out in part, its settlement a link; one the customer cancelled.
type Props = { empty?: boolean; loading?: boolean; failed?: boolean; ways?: boolean };

export default function CustomerDeliveries(props: Props) {
  const ready = !props.empty && !props.loading && !props.failed;
  return (
    <Workspace
      head={
        <Bar
          start={
            <RecordHead
              name="Ottilie Brandner"
              avatar={{ name: "Ottilie Brandner", color: "#1d4ed8" }}
              ids={[{ label: "Kunde", value: "7K4QX" }]}
            />
          }
          end={
            <Button variant="primary" floats icon="plus">
              Einlieferung
            </Button>
          }
        />
      }
      primary={{ label: "Einlieferung", icon: "plus" }}
    >
      <Pane
        label="Kundenakte"
        head={
          <Tabs
            label="Bereiche"
            items={[
              { label: "Überblick", icon: "layout-grid", href: "#" },
              { label: "Einlieferungen", icon: "package", count: ready ? 3 : undefined, current: true },
            ]}
          />
        }
      >
        {/* One statement that stands out in the column: a band in a tone, not a message with a title and deeds. */}
        {ready && (
          <Band tone="note">
            <Text type="body" weight="strong">
              Die nächste Abrechnung kommt am 15. Dez.
            </Text>
            <Text>Geschätzt 180,00 € für 10 Artikel.</Text>
          </Band>
        )}
        <Section
          icon="package"
          color="#c2410c"
          title="Einlieferungen"
          count={ready ? 3 : undefined}
          actions={[{ label: "Herausgabe", icon: "package-export" }]}
          summary={ready ? "18 Artikel laufen, 10 sind ausgelaufen." : undefined}
        >
          {props.failed ? (
            <Failed text="Die Einlieferungen konnten nicht geladen werden. Die Akte bleibt offen." onRetry={() => location.reload()} />
          ) : props.loading ? (
            <Loading rows={3} lines={2} />
          ) : props.empty ? (
            <Empty icon="package" text="Noch keine Einlieferung." action={{ label: "Einlieferung erfassen", icon: "plus" }} />
          ) : (
            <>
              <Group
                icon="package"
                title="EL-2611-00009"
                count={18}
                meta="angekommen 3. Nov. · Post"
                state={<Chip yours>Du bist dran</Chip>}
                actions={[{ label: "Öffnen" }]}
              >
                <Text type="body" weight="strong">
                  10 Artikel sind ausgelaufen.
                </Text>
                <Steps
                  label="Weg der Einlieferung"
                  items={[
                    { label: "Angekommen", meta: "3. Nov.", state: "done" },
                    { label: "Läuft", meta: "10 von 18 ausgelaufen", state: "now" },
                    { label: "Abgerechnet", state: "next" },
                    { label: "Ausgezahlt", state: "next" },
                  ]}
                />
                <Table
                  label="Abrechnung"
                  rows={settlements}
                  columns={[
                    { title: "Auslauftag", cell: (row) => ({ lines: [row.day, row.items] }) },
                    {
                      title: "Abrechnung",
                      cell: (row) => ({
                        lines: [row.when, <Progress value={row.workday} of={22} label={`Arbeitstag ${row.workday} von 22`} />],
                      }),
                    },
                    { title: "Auszahlung", align: "end", cell: (row) => ({ lines: [row.amount, row.estimate ? "geschätzt" : ""] }) },
                  ]}
                />
                <Facts
                  inline
                  items={[
                    { label: "Quittung", value: <Text href="/receipts/q-2611-00009">Q-2611-00009</Text> },
                    { label: "Vertrag", value: <Text href="/contracts/vt-2610-00031">VT-2610-00031</Text> },
                  ]}
                  end={
                    <Button variant="text" icon="printer">
                      Drucken
                    </Button>
                  }
                />
              </Group>
              <Group
                icon="package"
                title="EL-2610-00031"
                count={6}
                meta="angekommen 14. Okt."
                state={
                  <Chip status="warn" quiet>
                    Wartet auf Abholung
                  </Chip>
                }
              >
                <Text>2 Artikel sind nicht verkauft und warten auf Abholung bis 12. Dez.</Text>
                {props.ways && (
                  <Steps
                    label="Weg der Einlieferung"
                    items={[
                      { label: "Angekommen", meta: "14. Okt.", state: "done" },
                      // the settlement is a document of its own: its number opens it
                      { label: "Abgerechnet", meta: "AB-2611-00004", href: "/settlements/ab-2611-00004", state: "done" },
                      { label: "Ausgezahlt", meta: "312,00 von 412,00 €", state: "partial" },
                      { label: "Abgeholt", state: "next" },
                    ]}
                  />
                )}
              </Group>
              {props.ways && (
                <Group
                  icon="package"
                  title="EL-2608-00012"
                  count={3}
                  meta="angekommen 28. Aug."
                  state={
                    <Chip status="neutral" quiet>
                      Storniert
                    </Chip>
                  }
                >
                  {/* the way ends where it stopped: the steps it never reaches are left out */}
                  <Steps
                    label="Weg der Einlieferung"
                    items={[
                      { label: "Angekommen", meta: "28. Aug.", state: "done" },
                      { label: "Verkauf", state: "ended", reason: "Storniert von der Kundin am 2. Sep." },
                    ]}
                  />
                </Group>
              )}
              <Group
                icon="package"
                title="EL-2609-00017"
                folded
                state={
                  // done is quiet: a grey dot and its word, no green
                  <Chip status="neutral" quiet>
                    Ausgezahlt
                  </Chip>
                }
              />
            </>
          )}
        </Section>
      </Pane>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  empty: () => <CustomerDeliveries empty />,
  loading: () => <CustomerDeliveries loading />,
  failed: () => <CustomerDeliveries failed />,
  ways: () => <CustomerDeliveries ways />,
};
