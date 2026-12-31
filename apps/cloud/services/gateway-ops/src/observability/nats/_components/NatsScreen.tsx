import { api } from "@k2b/cloud/browser";
import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { refreshCurrentPath, swapPage } from "@k2b/ssr/nav";
import { query as queries } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Chip,
  Empty,
  Facts,
  Failed,
  FilterBar,
  Illustration,
  type NavProps,
  Notice,
  Pane,
  Row,
  Section,
  StatusRow,
  Table,
  Text,
  VirtualList,
} from "@k2b/ui/v2";
import { createMemo, createSignal, Show } from "solid-js";
import { gatewayOpsMessages } from "../../../messages";
import { InfrastructureTabs } from "../../_components/InfrastructureTabs";
import { ListSearch } from "../../_components/ListSearch";
import { listHref, type NatsListState, natsQuery, type SyncNatsFacets } from "../../_components/sync-nats-query";
import type { NatsApiType } from "../api";
import { natsMessages } from "../messages";
import { type NatsConsumerRow, type NatsNodeRow, type NatsNotice, type NatsStreamRow, natsRows, type Worded } from "../rows";

const PATH = "/admin/observability/infrastructure/nats";

export type NatsScreenProps = {
  nav: NavProps;
  facets: SyncNatsFacets;
  state: NatsListState;
  /** Parameters of the address that did not apply, already worded. */
  ignored: string | null;
  sampledAt: string;
  refreshHref: string;
  clusterNotice: NatsNotice | null;
  nodes: NatsNodeRow[];
  inventoryNotice: NatsNotice | null;
  streams: NatsStreamRow[];
  streamsTotal: string;
  facts: { problems: string; deadLetters: string; replication: string; partial: boolean };
  firstHref: string | null;
  offset: number;
  nextOffset: number | null;
  /** The stream open beside the list, with its consumers. */
  stream: {
    name: string;
    row: NatsStreamRow | null;
    consumers: NatsConsumerRow[];
    firstHref: string | null;
    offset: number;
    nextOffset: number | null;
    closeHref: string;
  } | null;
};

const client = api.create<NatsApiType>({ baseUrl: "/api/gateway/nats" });
type Page<Row> = { items: Row[]; nextOffset: number | null };
function inventoryPages<Row extends { name: string }>(
  offset: number,
  initial: Page<Row>,
  read: (offset: number, signal: AbortSignal) => Promise<Page<Row>>,
) {
  const paging = queries.createInfinite<number, Page<Row>, number>({
    source: () => offset,
    initial: { source: offset, pages: [initial] },
    getNextCursor: (last) => last.nextOffset,
    loadPage: (_, { cursor, abortSignal }) => read(cursor ?? offset, abortSignal),
  });
  // A broker snapshot can change between reads. Keep one row per name.
  const items = createMemo(() => {
    const rows = new Map<string, Row>();
    for (const page of paging.pages()) for (const row of page.items) if (!rows.has(row.name)) rows.set(row.name, row);
    return [...rows.values()];
  });
  return { paging, items };
}

/** A worded number in a table cell: its tone on the words, no chip, so the column keeps its width. */
const toned = (value: Worded) => (value.status && value.status !== "ok" ? <Text tone={value.status}>{value.label}</Text> : value.label);

export const worded = (value: Worded | null) =>
  value === null ? <Text muted>—</Text> : value.status ? <Chip status={value.status}>{value.label}</Chip> : <Chip>{value.label}</Chip>;

/** NATS diagnostics on v2: cluster nodes, the account's streams with their filters, and one stream's consumers beside. */
export default function NatsScreen(props: NatsScreenProps) {
  const locale = useLocale();
  const t = () => natsMessages.resolve([locale()]).t;
  const query = createMemo(() =>
    natsQuery(locale(), props.facets, { app: props.state.filters.app, namespace: props.state.filters.namespace }),
  );
  // A filter reloads the page from the server, which filters the bounded account scan; the bar wrote the address.
  const change = (next: NatsListState) => void swapPage(listHref(PATH, query().serialize(next)), { replace: true });
  const search = (text: string) =>
    void swapPage(listHref(PATH, query().serialize({ ...props.state, search: text.trim() || undefined })), { replace: true });
  const changed = () => query().serialize(props.state).size > 0;

  const [denied, setDenied] = createSignal(false);
  const [partial, setPartial] = createSignal(false);
  const read = async (params: { offset: string } | { stream: string; consumerOffset: string }, signal: AbortSignal) => {
    const response = await client.index.$get(
      {
        query: {
          app: props.state.filters.app,
          namespace: props.state.filters.namespace,
          resource: props.state.search,
          problems: props.state.filters.state === "problems" ? "true" : undefined,
          ...params,
        },
      },
      { init: { signal } },
    );
    if (!signal.aborted && [401, 403].includes(response.status)) setDenied(true);
    if (!response.ok) throw new Error(t().inventoryIssue);
    const { inventory } = await response.json();
    if (inventory.status === "partial" && !signal.aborted) setPartial(true);
    if (inventory.status !== "available" && inventory.status !== "partial") throw new Error(t().inventoryIssue);
    return inventory;
  };
  const rows = natsRows(locale());
  const streams = inventoryPages(props.offset, { items: props.streams, nextOffset: props.nextOffset }, async (offset, signal) => {
    const data = await read({ offset: String(offset) }, signal);
    if (
      data.offset !== offset ||
      (data.nextOffset !== null && data.nextOffset <= offset) ||
      (data.status === "partial" && !data.streams.length)
    )
      throw new Error(t().inventoryIssue);
    const items = data.streams.map((row) => {
      const params = query().serialize(props.state);
      if (offset) params.set("offset", String(offset));
      params.set("stream", row.name);
      return rows.stream(row, listHref(PATH, params));
    });
    return { items, nextOffset: data.nextOffset };
  });
  const readConsumers = async (stream: string, consumerOffset: number, signal: AbortSignal) => {
    const data = await read({ stream, consumerOffset: String(consumerOffset) }, signal);
    if (
      data.consumerStream !== stream ||
      data.consumerOffset !== consumerOffset ||
      (data.consumerNextOffset !== null && data.consumerNextOffset <= consumerOffset) ||
      (data.status === "partial" && !data.consumers.length)
    )
      throw new Error(t().inventoryIssue);
    return { items: data.consumers.map(rows.consumer), nextOffset: data.consumerNextOffset };
  };

  const content = () => (
    <AdminWorkspace
      nav={props.nav}
      detail={props.stream ? 420 : undefined}
      head={
        <Bar
          start={<InfrastructureTabs current="nats" />}
          end={<Button variant="ghost" icon="refresh" label={t().refresh} href={props.refreshHref} />}
        />
      }
    >
      <Pane.Split>
        <Pane
          label={t().streams}
          scrollKey="gateway-ops-nats"
          status={
            <>
              <FilterBar
                history="manual"
                statements="below"
                search={<ListSearch label={t().resourceFilter} href={listHref(PATH, query().serialize(props.state))} onSearch={search} />}
                query={query()}
                state={props.state}
                onChange={(next) => change({ ...props.state, filters: next.filters, search: next.search })}
                icons={{ app: "apps", namespace: "folders", state: "alert-triangle" }}
                sheetResults={t().streamsCount({ count: props.streamsTotal })}
              />
              <StatusRow
                lead={t().streamsCount({ count: props.streamsTotal })}
                facts={[
                  { value: props.facts.problems, after: t().problemStreams },
                  { value: props.facts.deadLetters, after: t().deadLetterStreams },
                  { value: props.facts.replication, after: t().replicationProblems },
                  ...(props.facts.partial || partial() ? [{ after: t().partial }] : []),
                ]}
              />
            </>
          }
          above={
            <>
              <Show when={props.ignored}>
                {(text) => (
                  <Notice tone="warn" title={t().invalidFilters}>
                    {text()}
                  </Notice>
                )}
              </Show>
              <Show when={props.clusterNotice}>
                {(notice) => (
                  <Notice tone={notice().tone} title={notice().title}>
                    {notice().text}
                  </Notice>
                )}
              </Show>
              <Section icon="server" title={t().cluster} count={props.nodes.length} summary={t().nodeScope}>
                <Table
                  virtual={{ lines: props.stream ? 1 : 2 }}
                  label={t().cluster}
                  rows={props.nodes}
                  rowKey={(row) => row.id}
                  empty={{ illustration: <Illustration name="welcome" />, text: t().empty }}
                  phone={(row) => ({ lines: [row.name, `${row.version} · ${row.storage}`], marks: worded(row.state) })}
                  columns={
                    props.stream
                      ? [
                          { title: t().name, width: { min: 120, default: 160 }, cell: (row) => row.name },
                          { title: t().metadataStatus, width: { min: 140, default: 170 }, cell: (row) => worded(row.state) },
                          { title: t().storage, rest: true, cell: (row) => row.storage },
                        ]
                      : [
                          { title: t().name, width: { min: 110, default: 126 }, cell: (row) => ({ lines: [row.name, row.version] }) },
                          { title: t().metadataStatus, width: { min: 140, default: 180 }, cell: (row) => worded(row.state) },
                          { title: t().leader, width: { min: 90, default: 99 }, cell: (row) => row.leader, drop: true },
                          { title: t().storage, width: { min: 140, default: 180 }, cell: (row) => row.storage, drop: true },
                          { title: t().memory, width: { min: 80, default: 115 }, align: "end", cell: (row) => row.memory, drop: true },
                          { title: t().streams, align: "end", cell: (row) => row.streams, drop: true },
                        ]
                  }
                />
              </Section>
              <Show when={props.inventoryNotice}>
                {(notice) => (
                  <Notice tone={notice().tone} title={notice().title}>
                    {notice().text}
                  </Notice>
                )}
              </Show>
            </>
          }
        >
          <Show when={props.firstHref}>
            {(href) => (
              <Bar
                start={
                  <Button variant="ghost" icon="arrow-up" href={href()}>
                    {t().first}
                  </Button>
                }
              />
            )}
          </Show>
          <Section icon="database" title={t().streams} count={props.streamsTotal} summary={t().accountScope}>
            <Table
              virtual={{ lines: 2 }}
              label={t().streams}
              rows={streams.items()}
              paging={streams.paging}
              rowKey={(row) => row.name}
              current={props.stream?.name}
              open={(row) => ({ href: row.href })}
              empty={
                changed()
                  ? {
                      illustration: <Illustration name="filter" />,
                      text: t().noMatches,
                      inlineAction: { label: t().clearFilters, href: PATH, onNavigate: ({ href }) => swapPage(href, { replace: true }) },
                    }
                  : { illustration: <Illustration name="welcome" />, text: t().empty }
              }
              phone={(row) => ({
                lines: [row.name, [row.kind, row.messages, row.storage].join(" · ")],
                marks: row.deadLetters ? worded(row.deadLetters) : row.replicaState ? worded(row.replicaState) : undefined,
              })}
              columns={
                props.stream
                  ? [
                      { title: t().name, width: { min: 160, default: 200 }, cell: (row) => ({ lines: [row.name, row.kind] }) },
                      {
                        title: t().messages,
                        width: { min: 100, default: 130 },
                        align: "end",
                        cell: (row) => (row.deadLetters ? toned(row.deadLetters) : row.messages),
                      },
                      {
                        title: t().replicas,
                        rest: true,
                        cell: (row) => (row.replicaState ? toned(row.replicaState) : row.replicas),
                      },
                    ]
                  : [
                      {
                        title: t().name,
                        width: { min: 160, default: 220 },
                        cell: (row) => ({ lines: [row.name, row.owner?.label ?? row.kind] }),
                      },
                      {
                        title: t().messages,
                        width: { min: 100, default: 130 },
                        align: "end",
                        cell: (row) => (row.deadLetters ? toned(row.deadLetters) : row.messages),
                      },
                      { title: t().storage, width: { min: 140, default: 180 }, cell: (row) => row.storage, drop: true },
                      { title: t().retention, width: { min: 80, default: 112 }, cell: (row) => row.retention, drop: true },
                      {
                        title: t().replicas,
                        width: { min: 150, default: 182 },
                        cell: (row) => (row.replicaState ? worded(row.replicaState) : row.replicas),
                        drop: true,
                      },
                      { title: t().consumers, align: "end", cell: (row) => row.consumers, drop: true },
                    ]
              }
            />
          </Section>
        </Pane>
        <Show when={props.stream}>{(stream) => <StreamPane stream={stream()} read={readConsumers} />}</Show>
      </Pane.Split>
    </AdminWorkspace>
  );
  return (
    <Show
      when={!denied()}
      fallback={
        <AdminWorkspace nav={props.nav}>
          <Pane label={t().streams}>
            <Failed text={gatewayOpsMessages.resolve([locale()]).t.apiAccessDenied} onRetry={() => void refreshCurrentPath()} />
          </Pane>
        </AdminWorkspace>
      }
    >
      {content()}
    </Show>
  );
}

/** One stream beside the list: what it holds and its consumers with their backlog. */
function StreamPane(props: {
  stream: NonNullable<NatsScreenProps["stream"]>;
  read: (stream: string, offset: number, signal: AbortSignal) => Promise<Page<NatsConsumerRow>>;
}) {
  const locale = useLocale();
  const t = () => natsMessages.resolve([locale()]).t;
  const row = () => props.stream.row;
  const consumers = inventoryPages(
    props.stream.offset,
    { items: props.stream.consumers, nextOffset: props.stream.nextOffset },
    (offset, signal) => props.read(props.stream.name, offset, signal),
  );
  return (
    <Pane
      detail
      label={props.stream.name}
      back={{ label: t().streams, href: props.stream.closeHref }}
      head={
        <Bar
          start={<Text type="lead">{props.stream.name}</Text>}
          end={<Button variant="ghost" icon="x" closes label={t().close} href={props.stream.closeHref} />}
        />
      }
    >
      <Show when={row()}>
        {(open) => (
          <Section icon="database" title={t().stream}>
            <Facts
              items={[
                { label: t().name, value: open().name, mono: true, copy: open().name },
                { label: t().kind, value: open().kind },
                { label: t().messages, value: open().deadLetters ? worded(open().deadLetters) : open().messages },
                { label: t().storage, value: open().storage },
                { label: t().retention, value: open().retention },
                { label: t().replicas, value: open().replicaState ? worded(open().replicaState) : open().replicas },
                ...(open().owner ? [{ label: t().owner, value: <Text href={open().owner?.href}>{open().owner?.label}</Text> }] : []),
              ]}
            />
          </Section>
        )}
      </Show>
      <Show when={props.stream.firstHref}>
        {(href) => (
          <Bar
            start={
              <Button variant="ghost" icon="arrow-up" href={href()}>
                {t().first}
              </Button>
            }
          />
        )}
      </Show>
      <Section icon="users" title={t().consumers} count={consumers.items().length}>
        <Show when={consumers.items().length > 0} fallback={<Empty quiet text={t().empty} />}>
          <VirtualList
            label={t().consumers}
            items={consumers.items()}
            rowKey={(row) => row.name}
            paging={consumers.paging}
            lines={2}
            row={(consumer) => (
              <Row
                lines={[consumer().name, consumer().numbers]}
                meta={consumer().leader}
                end={<Show when={consumer().replicas}>{(replica) => worded(replica())}</Show>}
              />
            )}
          />
        </Show>
      </Section>
    </Pane>
  );
}
