// Recipe: list with detail. A sidebar, a head with views and the main action, a list beside the open entry.
// On the phone the detail pane leaves; open the entry as its own page (its own route) there.
// The open entry comes from the address: with none open, the detail's place says so; while loading, the list holds its place.
import { Bar, Button, Chip, Facts, List, Loading, Nav, Notice, Pane, Row, Section, StatusRow, Tabs, Text, Workspace } from "@k2b/ui/v2";
import { Show } from "solid-js";

type Source = { id: string; name: string; kind: string; seen: string; state: "ok" | "warn" | "bad" };

const sources: Source[] = [
  { id: "s1", name: "Northgate Paints", kind: "Webhook", seen: "09:42", state: "ok" },
  { id: "s2", name: "Brandt Timber", kind: "Polls every 5 min", seen: "yesterday", state: "bad" },
  { id: "s3", name: "Kraus Haulage", kind: "Webhook", seen: "08:10", state: "ok" },
];
const stateLabel = { ok: "Active", warn: "Waiting", bad: "Failing" } as const;

type Props = { open?: string | null; loading?: boolean };

export default function SourcesScreen(props: Props) {
  // the entry the address names; `null` when it names none
  const open = () => (props.loading || props.open === null ? undefined : sources.find((source) => source.id === (props.open ?? "s2")));
  return (
    <Workspace
      // a detail opens beside the list: the sidebar keeps room for it, and its place shows "Nothing selected" while none is open
      detail
      sidebar={
        <Nav
          primary={{ label: "New source", icon: "plus" }}
          title="Pulse"
          icon="activity"
          groups={[
            {
              items: [
                { label: "Sources", icon: "plug", current: true, count: sources.length },
                { label: "Events", icon: "list" },
              ],
            },
          ]}
        />
      }
      head={
        <Bar
          start={
            <Tabs
              label="Views"
              items={[
                { label: "All", count: 3, current: true },
                { label: "Failing", count: 1 },
              ]}
            />
          }
        />
      }
      primary={{ label: "New source", icon: "plus" }}
    >
      <Pane.Split>
        <Pane
          label="Sources"
          width={{ min: 320, default: 400 }}
          status={
            <StatusRow
              lead={props.loading ? "Loading" : `${sources.length} sources`}
              facts={props.loading ? [] : [{ value: 1, after: "failing" }]}
            />
          }
        >
          {props.loading ? (
            <Loading rows={3} lines={2} />
          ) : (
            <List label="Sources">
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
              <Button icon="pencil">Edit</Button>
              <Button variant="ghost" icon="x" label="Close" href="#" />
            </>
          }
        />
      }
    >
      <Notice tone="bad" title="Not responding" actions={[{ label: "Check again", icon: "refresh" }]}>
        No events have arrived since yesterday, 17:20. Check the address or the key.
      </Notice>
      <Section title="Details">
        <Facts
          items={[
            { label: "Type", value: open.kind },
            {
              label: "Status",
              // a state on its own is a dot and its word; OK asks for nothing and stays grey (a chip with a ground keeps its green)
              value: (
                <Chip status={open.state === "ok" ? "neutral" : open.state} quiet>
                  {stateLabel[open.state]}
                </Chip>
              ),
            },
            { label: "Key", value: "pk_7f3a…c21", copy: "pk_7f3a9be0c21" },
          ]}
        />
      </Section>
      <Section title="Latest events" count={2} more={{ label: "All events", href: `/sources/${open.id}/events`, forward: true }}>
        <Row icon="alert-circle" lines={["Timeout", "after 30 s"]} time="yesterday" />
        <Row icon="check" lines={["38 events accepted"]} time="Mon" />
      </Section>
    </Pane>
  );
}

// The states Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  closed: () => <SourcesScreen open={null} />,
  loading: () => <SourcesScreen loading />,
};
