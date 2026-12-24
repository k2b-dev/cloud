// Recipe: list with detail. Create from the sidebar. Switch views in the head.
// The address supplies the selection. On phones the open detail becomes the page.
import {
  Bar,
  Button,
  Chip,
  Digest,
  Empty,
  Facts,
  FilterBar,
  Illustration,
  Input,
  List,
  Loading,
  Nav,
  Notice,
  type OnNavigate,
  Pane,
  Row,
  Section,
  Tabs,
  Text,
  Workspace,
} from "@k2b/ui/v2";
import { defineListQuery, field } from "@k2b/ui/v2/list-query";
import { createMemo, Show } from "solid-js";
import { createLocalSearch } from "./address";

const query = defineListQuery({
  key: "sources",
  fields: {
    kind: field.choice({
      label: "Type",
      options: [
        { value: "webhook", label: "Webhook" },
        { value: "poll", label: "Polling" },
      ],
    }),
  },
  search: { label: "Search sources" },
  sort: { fixed: { field: "name", direction: "asc", label: "Name" } },
});

type Source = { id: string; name: string; kind: string; seen: string; state: "ok" | "warn" | "bad" };

const sources: Source[] = [
  { id: "s1", name: "North source", kind: "Webhook", seen: "09:42", state: "ok" },
  { id: "s2", name: "South source", kind: "Polls every 5 min", seen: "yesterday", state: "bad" },
  { id: "s3", name: "West source", kind: "Webhook", seen: "08:10", state: "ok" },
];
const stateLabel = { ok: "Active", warn: "Waiting", bad: "Failing" } as const;

type Props = { address?: string; loading?: boolean };

export default function SourcesScreen(props: Props) {
  const { params, link, state, search, change, setSearch, clearFilters } = createLocalSearch(query, props.address, "source", "source=s2");
  const filter = () => state().filters.kind;
  const restricted = () => params().get("view") === "failing";
  const rows = createMemo(() =>
    sources.filter(
      (row) =>
        (!filter() || filter()?.includes(row.kind === "Webhook" ? "webhook" : "poll")) &&
        (!restricted() || row.state === "bad") &&
        row.name.toLowerCase().includes(search().trim().toLowerCase()),
    ),
  );
  const open = () => (props.loading ? undefined : rows().find((row) => row.id === params().get("source")));
  const back = () => link({ source: undefined });
  return (
    <Workspace
      detail
      detailEmpty={{ widen: !props.loading && !rows().length }}
      sidebar={
        <Nav
          primary={{ label: "New source", icon: "plus", href: "?new=source" }}
          title="Monitoring"
          icon="activity"
          groups={[
            {
              items: [
                { label: "Sources", icon: "plug", current: true },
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
                {
                  label: "All",
                  ...link({ view: undefined, source: undefined }),
                  current: !restricted(),
                  count: restricted() || props.loading ? undefined : rows().length,
                },
                {
                  label: "Failing",
                  ...link({ view: "failing", source: undefined }),
                  current: restricted(),
                  count: !restricted() || props.loading ? undefined : rows().length,
                },
              ]}
            />
          }
        />
      }
      primary={{ label: "New source", icon: "plus", href: "?new=source" }}
    >
      <Pane.Split>
        <Pane
          label="Sources"
          width={{ min: 320, default: 400 }}
          status={
            <FilterBar
              query={query}
              state={state()}
              onChange={change}
              history="manual"
              statements="below"
              search={
                <Input
                  type="search"
                  icon="search"
                  label="Search sources"
                  placeholder="Search sources"
                  value={search()}
                  onInput={setSearch}
                />
              }
            />
          }
        >
          {props.loading ? (
            <Loading rows={sources.length} lead="icon" time lines={2} />
          ) : !rows().length && !search().trim() ? (
            <Empty
              fill
              illustration={<Illustration name="filter" />}
              title="No matches"
              text="You can {action} to see more results."
              inlineAction={{ label: "clear the filters", onClick: clearFilters }}
            />
          ) : !rows().length ? (
            <Empty
              fill
              illustration={<Illustration name="search" />}
              title={`No matches for “${search().trim()}”`}
              text="You can {action} or enter another term."
              inlineAction={{ label: "clear the search", onClick: () => setSearch("") }}
            />
          ) : (
            <List label="Sources">
              {rows().map((source) => (
                <Row
                  icon="plug"
                  lines={[source.name, source.kind]}
                  time={source.seen}
                  current={source.id === open()?.id}
                  {...link({ source: source.id })}
                  marks={
                    source.state === "bad" && (
                      <Chip status="bad" quiet>
                        Failing
                      </Chip>
                    )
                  }
                />
              ))}
            </List>
          )}
        </Pane>
        <Show when={open()} keyed>
          {(source) => <SourceDetail source={source} back={back()} />}
        </Show>
      </Pane.Split>
    </Workspace>
  );
}

/** The same detail serves both layouts. */
function SourceDetail(props: { source: Source; back: { href: string; onNavigate: OnNavigate } }) {
  const open = props.source;
  return (
    <Pane
      detail
      back={{ label: "Sources", ...props.back }}
      label={open.name}
      head={
        <Bar
          start={<Text type="lead">{open.name}</Text>}
          end={
            <>
              <Button variant="ghost" icon="pencil">
                Edit
              </Button>
              <Button variant="ghost" icon="x" label="Close" {...props.back} closes />
            </>
          }
        />
      }
    >
      {open.state === "bad" && (
        <Notice tone="bad" title="Not responding" actions={[{ label: "Check again", icon: "refresh" }]}>
          No events have arrived since yesterday, 17:20. Check the address or the key.
        </Notice>
      )}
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
      {open.state === "bad" && (
        <Section title="Latest events" more={{ label: "All events", href: `/sources/${open.id}/events`, forward: true }}>
          <Digest
            timeline
            activity={[
              { id: "timeout", text: "Timeout after 30 seconds", time: "yesterday" },
              { id: "accepted", text: "38 events accepted", time: "Monday" },
            ]}
          />
        </Section>
      )}
    </Pane>
  );
}

// The states Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  search: () => <SourcesScreen address="q=Archive" />,
  closed: () => <SourcesScreen address="" />,
  loading: () => <SourcesScreen loading />,
};
