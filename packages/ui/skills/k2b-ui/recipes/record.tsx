// Recipe: a record (customer file), first tab. RecordHead in the head bar, the record's areas as tabs over the pane,
// the main column beside a side column with the details. What needs a person comes first ("Anstehend").
import {
  Bar,
  Button,
  Canvas,
  Cells,
  Chip,
  Digest,
  Empty,
  Facts,
  Failed,
  Loading,
  Nav,
  Notice,
  Pane,
  RecordHead,
  Row,
  Section,
  Tabs,
  Text,
  Workspace,
} from "@k2b/ui/v2";

const area = { money: "#8e1b6f", deliveries: "#c2410c" };

// `empty`: a customer created today, with nothing yet; `loading` and `failed`: the history that loads on its own.
type Props = { empty?: boolean; loading?: boolean; failed?: boolean };

export default function CustomerOverview(props: Props) {
  return (
    <Workspace
      sidebar={
        <Nav
          title="Kunden"
          icon="users"
          groups={[
            {
              items: [
                { label: "Alle Kunden", icon: "users", current: true, count: 412 },
                { label: "Zuletzt", icon: "clock" },
              ],
            },
          ]}
        />
      }
      head={
        <Bar
          start={
            <RecordHead
              name="Leonie Sommer"
              avatar={{ name: "Leonie Sommer", color: "#1d4ed8" }}
              kinds={["Business"]}
              ids={[{ label: "Kunde", value: "C1042", copy: true }]}
            />
          }
          end={
            <Button variant="primary" floats icon="plus" menu>
              Neu
            </Button>
          }
        />
      }
      primary={{ label: "Neu", icon: "plus" }}
    >
      <Pane
        label="Kundenakte"
        head={
          <Tabs
            label="Bereiche"
            items={[
              { label: "Überblick", icon: "layout-grid", current: true },
              // These targets are linked once by the overview cells below.
              { label: "Serviceanfragen", icon: "package", count: props.empty ? undefined : 4 },
              { label: "Rechnungen", icon: "currency-euro", count: props.empty ? undefined : 12 },
            ]}
          />
        }
      >
        {/* Note and key statements span both columns; the split below holds the main and the side column. */}
        <Notice tone="note" icon="pin" title="Notiz" meta="Ada Renz, 12. Nov." actions={[{ label: "Bearbeiten" }]}>
          Für Wartungsarbeiten bitte nachmittags anrufen. Updates am Samstag einplanen.
        </Notice>
        <Cells>
          <Cells.Cell
            icon="currency-euro"
            color={area.money}
            label="Heute fällig"
            value={props.empty ? "0,00 €" : <Chip amount="in">532,30 €</Chip>}
            meta={props.empty ? "nichts offen" : "1 Rechnung offen"}
            href="#geld"
          />
          <Cells.Cell
            icon="package"
            color={area.deliveries}
            label="Serviceanfragen"
            value={props.empty ? "keine" : "2 laufen"}
            meta={props.empty ? undefined : "Abrechnung am 15. Dez."}
            href="#serviceanfragen"
          />
          <Cells.Cell
            icon="file-text"
            label="Vertrag"
            value={<Chip status="ok">Gültig</Chip>}
            meta="bis 31. Dez. 2027"
            href="/contracts/customer"
          />
        </Cells>
        <Pane.Split>
          <Pane label="Überblick">
            <Section title="Anstehend" count={props.empty ? undefined : 2} actions={[{ label: "Todo anlegen", icon: "plus" }]}>
              {props.empty ? (
                <Empty icon="checks" text="Für diesen Kunden steht nichts an." />
              ) : (
                <>
                  <Row
                    yours
                    strong
                    icon="signature"
                    lines={["Unterschrift ausstehend", "FR-2611-00021 · seit 18. Nov."]}
                    action={{ label: "Zur Freigabe" }}
                  />
                  <Row
                    strong
                    icon="packages"
                    lines={["3 Geräte brauchen ein Update", "bis 12. Dez."]}
                    action={{ label: "Update planen" }}
                  />
                </>
              )}
            </Section>
            {/* The history loads on its own: its states stand in this section, the rest of the record stays. */}
            <Section
              title="Vorgänge"
              // The overview cell already links to all deliveries; do not link the same collection twice.
            >
              {props.failed ? (
                <Failed
                  text="Die Vorgänge konnten nicht geladen werden. Die übrige Akte bleibt, wie sie ist."
                  onRetry={() => location.reload()}
                />
              ) : props.loading ? (
                <Loading rows={2} lines={2} />
              ) : props.empty ? (
                <Empty icon="package" text="Noch keine Serviceanfrage." action={{ label: "Serviceanfrage erfassen", icon: "plus" }} />
              ) : (
                <Digest
                  items={[
                    {
                      icon: "package",
                      color: area.deliveries,
                      date: "3. Nov.",
                      title: "SR-2611-00009",
                      href: "/deliveries/sr-2611-00009",
                      state: { icon: "settings", label: "Läuft" },
                      text: (
                        <>
                          8 Geräte fehlen noch. Der Einsatz endet <Text weight="strong">morgen</Text>.
                        </>
                      ),
                    },
                    {
                      icon: "package",
                      color: area.deliveries,
                      date: "14. Okt.",
                      title: "SR-2610-00031",
                      href: "/deliveries/sr-2610-00031",
                      state: { icon: "check", label: "Abgerechnet", tone: "ok" },
                      text: "Bezahlt am 15. Nov.",
                    },
                  ]}
                />
              )}
            </Section>
          </Pane>
          <Pane side label="Angaben" width={{ min: 280, default: 360 }}>
            <Canvas label="Karte mit der Adresse" height={176}>
              <span />
            </Canvas>
            <Section
              title="Kontakt"
              actions={[{ label: "Ändern", icon: "pencil" }]}
              more={{ label: "Alle Angaben", meta: "Standort, Team", href: "/customers/c1042/details" }}
            >
              <Facts
                items={[
                  {
                    label: "Telefon",
                    value: <Text href="tel:+49305550142">+49 30 5550 142</Text>,
                    hint: "Standard",
                    copy: "+49 30 5550 142",
                  },
                  {
                    label: "E-Mail",
                    value: <Text href="mailto:l.sommer@example.de">l.sommer@example.de</Text>,
                    copy: "l.sommer@example.de",
                  },
                  { label: "Sprache", value: "Deutsch" },
                  // the kind of the head stands here too: on the phone it gives way to the name
                  { label: "Kundentyp", value: "Business" },
                  // a ghost button that starts a value: its words on the text edge of the values above (`flush`)
                  {
                    label: "Vollmacht",
                    value: (
                      <Button variant="ghost" flush icon="upload">
                        Datei hinzufügen
                      </Button>
                    ),
                  },
                ]}
              />
            </Section>
          </Pane>
        </Pane.Split>
      </Pane>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  empty: () => <CustomerOverview empty />,
  loading: () => <CustomerOverview loading />,
  failed: () => <CustomerOverview failed />,
};
