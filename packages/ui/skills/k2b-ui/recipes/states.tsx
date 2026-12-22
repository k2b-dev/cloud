// Recipe: the states of a list, each in the place where the rows stand, so the head and the status row never move.
// SSR supplies the initial rows: this recipe offers no first-paint loading scene. Nothing yet and nothing behind a
// filter are two different sentences with their own way out; data that failed to load offers "Erneut versuchen" there.
// For later-load shapes and marks, see mockup/starter.html and references/look.md. A problem
// a person must fix is a Notice that names the deed; a connection that retries on its own says so in the status row; a
// fact about the place that is no warning is a neutral Notice.
import { Bar, Button, Chip, Done, Empty, Failed, Illustration, List, Nav, Notice, Pane, Row, StatusRow, Tabs, Workspace } from "@k2b/ui/v2";

type Delivery = { id: string; supplier: string; place: string; time: string; state: "ok" | "warn" | "bad" };

const deliveries: Delivery[] = [
  { id: "WE-2611-081", supplier: "Lackfabrik Nordhaus", place: "Tor 1 · 6 Gebinde", time: "07:50", state: "ok" },
  { id: "WE-2611-082", supplier: "Holzwerk Brandt", place: "Tor 2 · 14 Platten", time: "09:40", state: "warn" },
  { id: "WE-2611-083", supplier: "Beschläge Krüger", place: "Tor 1 · 3 Pakete", time: "10:15", state: "ok" },
  { id: "WE-2611-084", supplier: "Spedition Kraus", place: "Tor 2 · 1 Palette, beschädigt", time: "11:05", state: "bad" },
];
const stateLabel = { ok: "Geprüft", warn: "Wartet", bad: "Beschädigt" } as const;

type Props = {
  rows?: Delivery[];
  failed?: boolean;
  /** Only Tor 2 is shown: an empty list then says that the filter found nothing, not that nothing came. */
  filtered?: boolean;
  /** The scale at gate 2 does not answer: something a person must fix, while the list stays. */
  problem?: boolean;
  /** The live connection dropped and retries on its own. */
  reconnecting?: boolean;
  /** A fact about the place that is no warning: a neutral notice, grey, with a quiet sign. */
  notice?: boolean;
  /** The view of what is left to check, and every delivery is checked: nothing to do, a check and no words. */
  done?: boolean;
};

export default function IncomingGoods(props: Props) {
  const rows = () => (props.rows ?? deliveries).filter((row) => !props.filtered || row.place.startsWith("Tor 2"));
  return (
    <Workspace
      primary={{ label: "Lieferung erfassen", icon: "plus", href: "#neu" }}
      sidebar={
        <Nav
          title="Lager"
          icon="building-warehouse"
          primary={{ label: "Lieferung erfassen", icon: "plus", href: "#neu" }}
          groups={[
            {
              items: [
                { label: "Wareneingang", icon: "truck-delivery", current: true },
                { label: "Einlagerung", icon: "stack-2" },
              ],
            },
          ]}
        />
      }
      head={
        <Bar
          start={
            <Tabs
              label="Zeitraum"
              items={[
                { label: "Heute", current: !props.done, href: "#heute" },
                { label: "Zu prüfen", current: props.done, href: "#pruefen" },
                { label: "Diese Woche", href: "#woche" },
              ]}
            />
          }
        />
      }
    >
      <Pane
        label="Wareneingang"
        status={
          <StatusRow
            lead={props.failed ? "Heute" : props.done ? "0 zu prüfen" : `${rows().length} angekommen`}
            facts={
              props.done
                ? []
                : props.reconnecting
                  ? [{ value: "Verbindung unterbrochen", after: "· verbindet neu …" }]
                  : [{ value: 1, after: "beschädigt" }]
            }
            filters={
              props.filtered ? (
                <Chip icon="filter" pressed href="#heute">
                  Nur Tor 2
                </Chip>
              ) : (
                <Button variant="ghost" icon="filter" menu>
                  Alle Tore
                </Button>
              )
            }
          />
        }
      >
        {props.problem && (
          // the scale failed before the page loaded: the problem stands, so it is not announced as an alert on each visit
          <Notice
            tone="bad"
            announce={false}
            title="Waage an Tor 2 antwortet nicht"
            actions={[{ label: "Schlüssel prüfen", forward: true, href: "#waage" }]}
          >
            Seit 10:20 kommen keine Gewichte an. Lieferungen an Tor 2 brauchen bis dahin ein Gewicht von Hand.
          </Notice>
        )}
        {props.notice && (
          <Notice tone="neutral" title="Inventur am Freitag">
            Am 12.12. nimmt das Lager ab 14 Uhr nichts an. Was danach kommt, nimmt Tor 1 am Montag an.
          </Notice>
        )}
        {props.done ? (
          // nothing left to check: the check alone, in the middle of the free place; the last check led straight here
          <Done label="Alle Lieferungen sind geprüft." />
        ) : props.failed ? (
          <Failed
            illustration={<Illustration name="error" />}
            title="Die Lieferungen konnten nicht geladen werden"
            text="Erfasste Lieferungen bleiben gespeichert. {action}?"
            retryLabel="Noch einmal versuchen"
            onRetry={() => location.reload()}
          />
        ) : rows().length === 0 ? (
          props.filtered ? (
            <Empty
              illustration={<Illustration name="filter" />}
              title="Keine Lieferung an Tor 2"
              text="Du kannst {action}."
              inlineAction={{ label: "alle Tore anzeigen", href: "#heute" }}
            />
          ) : (
            <Empty
              illustration={<Illustration name="welcome" />}
              title="Heute ist noch nichts angekommen"
              text="Hier kannst du {action}."
              inlineAction={{ label: "die erste Lieferung erfassen", href: "#neu" }}
            />
          )
        ) : (
          <List label="Lieferungen von heute">
            {rows().map((row) => (
              <Row
                icon="truck"
                lines={[row.supplier, row.place]}
                time={row.time}
                href={`#${row.id}`}
                end={<Chip status={row.state}>{stateLabel[row.state]}</Chip>}
              />
            ))}
          </List>
        )}
      </Pane>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  empty: () => <IncomingGoods rows={[]} />,
  filtered: () => <IncomingGoods rows={deliveries.filter((row) => row.place.startsWith("Tor 1"))} filtered />,
  failed: () => <IncomingGoods failed />,
  problem: () => <IncomingGoods problem />,
  reconnecting: () => <IncomingGoods reconnecting />,
  notice: () => <IncomingGoods notice />,
  done: () => <IncomingGoods done />,
};
