// Recipe: list with detail. A sidebar, a head with views and the main action, a list beside the open entry.
// On the phone the detail pane leaves; open the entry as its own page (its own route) there.
// The open entry comes from the address: with none open, the detail's place says so; while loading, the list holds its place.
import { Bar, Button, Chip, Facts, List, Loading, Nav, Notice, Pane, Row, Section, StatusRow, Tabs, Text, Workspace } from "@k2b/ui/v2";
import { Show } from "solid-js";

type Source = { id: string; name: string; kind: string; seen: string; state: "ok" | "warn" | "bad" };

const sources: Source[] = [
  { id: "s1", name: "Lackfabrik Nordhaus", kind: "Webhook", seen: "09:42", state: "ok" },
  { id: "s2", name: "Holzwerk Brandt", kind: "Abruf alle 5 min", seen: "gestern", state: "bad" },
  { id: "s3", name: "Spedition Kraus", kind: "Webhook", seen: "08:10", state: "ok" },
];
const stateLabel = { ok: "Aktiv", warn: "Wartet", bad: "Gestört" } as const;

type Props = { open?: string | null; loading?: boolean };

export default function SourcesScreen(props: Props) {
  // the entry the address names; `null` when it names none
  const open = () => (props.loading || props.open === null ? undefined : sources.find((source) => source.id === (props.open ?? "s2")));
  return (
    <Workspace
      // a detail opens beside the list: the sidebar keeps room for it, and its place says so while none is open
      detail
      detailEmpty={{ icon: "activity", text: "Keine Quelle ausgewählt" }}
      sidebar={
        <Nav
          primary={{ label: "Neue Quelle", icon: "plus" }}
          title="Pulse"
          icon="activity"
          groups={[
            {
              items: [
                { label: "Quellen", icon: "plug", current: true, count: sources.length },
                { label: "Ereignisse", icon: "list" },
              ],
            },
          ]}
        />
      }
      head={
        <Bar
          start={
            <Tabs
              label="Ansichten"
              items={[
                { label: "Alle", count: 3, current: true },
                { label: "Gestört", count: 1 },
              ]}
            />
          }
        />
      }
      primary={{ label: "Neue Quelle", icon: "plus" }}
    >
      <Pane.Split>
        <Pane
          label="Quellen"
          width={{ min: 320, default: 400 }}
          status={
            <StatusRow
              lead={props.loading ? "Wird geladen" : `${sources.length} Quellen`}
              facts={props.loading ? [] : [{ value: 1, after: "gestört" }]}
            />
          }
        >
          {props.loading ? (
            <Loading rows={3} lines={2} />
          ) : (
            <List label="Quellen">
              {sources.map((source) => (
                <Row
                  icon="plug"
                  lines={[source.name, source.kind]}
                  time={source.seen}
                  current={source.id === open()?.id}
                  href={`#${source.id}`}
                />
              ))}
            </List>
          )}
        </Pane>
        <Show when={open()}>{(source) => <SourceDetail source={source()} />}</Show>
      </Pane.Split>
    </Workspace>
  );
}

/** The open source beside the list; it leaves on the phone, where the source opens as its own page. */
function SourceDetail(props: { source: Source }) {
  const open = props.source;
  return (
    <Pane
      detail
      label={open.name}
      head={
        <Bar
          start={<Text type="lead">{open.name}</Text>}
          end={
            <>
              <Button icon="pencil">Bearbeiten</Button>
              <Button variant="ghost" icon="x" label="Schließen" href="#" />
            </>
          }
        />
      }
    >
      <Notice tone="bad" title="Antwortet nicht" actions={[{ label: "Erneut prüfen", icon: "refresh" }]}>
        Seit gestern, 17:20 kommen keine Ereignisse an. Prüfe die Adresse oder den Schlüssel.
      </Notice>
      <Section icon="settings" title="Angaben">
        <Facts
          items={[
            { label: "Art", value: open.kind },
            {
              label: "Zustand",
              // a state on its own is a dot and its word; OK asks for nothing and stays grey (a chip with a ground keeps its green)
              value: (
                <Chip status={open.state === "ok" ? "neutral" : open.state} quiet>
                  {stateLabel[open.state]}
                </Chip>
              ),
            },
            { label: "Schlüssel", value: "pk_7f3a…c21", copy: "pk_7f3a9be0c21" },
          ]}
        />
      </Section>
      <Section
        icon="list"
        title="Letzte Ereignisse"
        count={2}
        more={{ label: "Alle Ereignisse", href: `/sources/${open.id}/events`, forward: true }}
      >
        <Row icon="alert-circle" lines={["Zeitüberschreitung", "nach 30 s"]} time="gestern" />
        <Row icon="check" lines={["38 Ereignisse angenommen"]} time="Mo." />
      </Section>
    </Pane>
  );
}

// The states Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  closed: () => <SourcesScreen open={null} />,
  loading: () => <SourcesScreen loading />,
};
