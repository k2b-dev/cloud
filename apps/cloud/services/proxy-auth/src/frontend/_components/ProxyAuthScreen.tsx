import { groupDisplayName } from "@k2b/cloud/shared";
import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { refreshCurrentPath, swapPage } from "@k2b/ssr/nav";
import { mutation, query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Band,
  Bar,
  Button,
  Canvas,
  Cells,
  confirm,
  Dialog,
  Empty,
  Facts,
  Field,
  FilterBar,
  Illustration,
  Input,
  Menu,
  type NavProps,
  Notice,
  Pane,
  Row,
  Section,
  Select,
  Steps,
  Table,
  Tabs,
  Text,
  useToast,
} from "@k2b/ui/v2";
import { defineListQuery, type LookupItem } from "@k2b/ui/v2/list-query";
import { createMemo, createSignal, For, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { CLIENTS_PER_PAGE } from "../../contracts";
import { clientRow } from "../client-row";
import { proxyAuthMessages } from "../messages";

/** One client in the list, worded by the server. */
export type ClientRow = {
  id: string;
  clientId: string;
  name: string;
  description: string | null;
  groups: { id: string; label: string }[];
  created: string;
};

export type ProxyAuthScreenProps = {
  nav: NavProps;
  /** The public address of this Cloud, for the verify address and the example. */
  baseUrl: string;
  clients: ClientRow[];
  /** The clients, or the Traefik setup (`tab=setup`). */
  tab: "clients" | "setup";
  /** The client open beside the list (`client=<id>`); null when none is, or it is gone. */
  open: string | null;
  selected: ClientRow | null;
  paging: { page: number; total: number };
  figures: { withoutGroups: number; total: number; firstBlocked: string | null; groupsInUse: number };
  /** The colour of Proxy Auth itself: its figures carry it inside the Administration shell. */
  accent: string;
  /** The search of the list (`search=`), matched on the server; empty for none. */
  search: string;
};

type Draft = { name: string; description: string; groups: string[] };

const LIST = "/admin/proxy-auth";

/**
 * Proxy Auth on v2: the clients Traefik's ForwardAuth asks before it lets a request through to an external app, each
 * gated by groups. A client opens beside the list with its verify address and its deeds; the setup stays below.
 */
export default function ProxyAuthScreen(props: ProxyAuthScreenProps) {
  const locale = useLocale();
  const t = () => proxyAuthMessages.resolve([locale()]).t;
  const [denied, setDenied] = createSignal(false);
  return (
    <Show
      when={!denied()}
      fallback={
        <AdminWorkspace nav={props.nav} head={<Bar start={<Text>{t().appName}</Text>} />}>
          <Pane label={t().clients}>
            <Empty illustration={<Illustration name="lock" />} text={t().noAccess} inlineAction={{ label: t().openAgain, href: LIST }} />
          </Pane>
        </AdminWorkspace>
      }
    >
      <Directory {...props} denied={() => setDenied(true)} />
    </Show>
  );
}

function Directory(props: ProxyAuthScreenProps & { denied: () => void }) {
  const locale = useLocale();
  const t = () => proxyAuthMessages.resolve([locale()]).t;
  const toast = useToast();
  const verifyUrl = (clientId: string) => `${props.baseUrl}/proxy-auth/verify/${clientId}`;
  const listHref = (page = props.paging.page, client?: string) => {
    const params = new URLSearchParams();
    if (props.search) params.set("search", props.search);
    if (page > 1) params.set("page", String(page));
    if (client) params.set("client", client);
    return params.size ? `${LIST}?${params}` : LIST;
  };
  type Page = { page: number; clients: ClientRow[] };
  const source = listHref();
  const pages = query.createInfinite<string, Page, number>({
    source: () => source,
    initial: { source, pages: [{ page: props.paging.page, clients: props.clients }] },
    loadPage: async (_source, { cursor = props.paging.page, abortSignal }) => {
      const response = await apiClient.index.$get(
        { query: { page: String(cursor), search: props.search || undefined } },
        { init: { signal: abortSignal } },
      );
      if ([401, 403].includes(response.status)) props.denied();
      if (!response.ok) throw new Error(t().listUnavailable);
      const clients = await response.json();
      return { page: cursor, clients: clients.map((client) => clientRow(client, locale())) };
    },
    getNextCursor: (batch) =>
      batch.clients.length === CLIENTS_PER_PAGE && batch.page * CLIENTS_PER_PAGE < props.paging.total ? batch.page + 1 : null,
  });

  // A concurrent edit can move a client across the boundary between two responses.
  const directory = createMemo(() => {
    const clients = new Map<string, ClientRow>();
    const positions = new Map<string, number>();
    for (const batch of pages.pages()) {
      for (const client of batch.clients) {
        clients.set(client.id, client);
        positions.set(client.id, batch.page);
      }
    }
    return { clients, positions };
  });
  const opened = () => (props.open ? (directory().clients.get(props.open) ?? props.selected) : null);
  const clientsHref = (client: ClientRow) => listHref(directory().positions.get(client.id), client.id);
  const known = (): LookupItem[] => (opened()?.groups ?? []).map((group) => ({ value: group.id, label: group.label }));

  // groups come from the directory, as the access editors search them
  const loadGroups = async (text: string, context: { signal: AbortSignal; limit: number }) => {
    const url = new URL("/api/accounts/entities", location.origin);
    url.searchParams.set("search", text);
    url.searchParams.set("kinds", "group");
    url.searchParams.set("per_page", String(context.limit));
    const response = await fetch(url, { credentials: "same-origin", signal: context.signal });
    if (!response.ok) throw new Error(response.statusText);
    const data: { items?: { kind: string; group?: { id: string; name: string } }[] } = await response.json();
    const items = (data.items ?? []).flatMap((item) =>
      item.kind === "group" && item.group ? [{ value: item.group.id, label: groupDisplayName(item.group.name, locale()) }] : [],
    );
    return { items };
  };

  // ── Create and edit: one dialog ───────────────────────────────────────────────────────────────────────────────
  const [editing, setEditing] = createSignal<ClientRow | "new" | null>(null);
  const [draft, setDraft] = createSignal<Draft>({ name: "", description: "", groups: [] });
  const [failure, setFailure] = createSignal<string | null>(null);
  const [created, setCreated] = createSignal<string | null>(null);
  // a client just created stands in the list behind its dialog; the next page load brings it from the server
  const [added, setAdded] = createSignal<ClientRow[]>([]);
  const rows = createMemo(() => [...directory().clients.values(), ...added().filter((client) => !directory().clients.has(client.id))]);
  /** No client yet and no search: the empty state is the one way to the first client, and there is nothing to search. */
  const nothingYet = () => props.figures.total === 0 && added().length === 0 && !props.search;
  const start = (client: ClientRow | "new") => {
    setDraft(
      client === "new"
        ? { name: "", description: "", groups: [] }
        : { name: client.name, description: client.description ?? "", groups: client.groups.map((group) => group.id) },
    );
    setFailure(null);
    setEditing(client);
  };
  const save = mutation.create({
    mutation: async (_: void, { abortSignal }) => {
      const target = editing();
      if (!target) return;
      const values = draft();
      if (target === "new" && !values.name.trim()) return setFailure(t().nameRequired);
      if (values.groups.length === 0) return setFailure(t().groupRequired);
      // a store that refuses names it; a lost connection is "not saved", never a browser's own error text
      const response = await (target === "new"
        ? apiClient.index.$post(
            {
              json: { name: values.name.trim(), description: values.description.trim() || undefined, allowedGroupIds: values.groups },
            },
            { init: { signal: abortSignal } },
          )
        : apiClient[":id"].$put(
            {
              param: { id: target.id },
              json: { description: values.description.trim() || null, allowedGroupIds: values.groups },
            },
            { init: { signal: abortSignal } },
          )
      ).catch(() => null);
      if (!response) throw new Error(t().notSaved);
      if (!response.ok) throw new Error(target === "new" ? t().failedCreate : t().failedUpdate);
      setEditing(null);
      if (target === "new") {
        // the service's answer is the whole client: its row is built as the page builds its rows
        const body = await response.json();
        if ("clientId" in body) {
          setAdded((rows) => [...rows, clientRow(body, locale())]);
          setCreated(body.clientId);
        }
      } else {
        // the next picture shows the change; a toast before the page is replaced would never be seen
        await refreshCurrentPath();
      }
    },
    onError: (error) => setFailure(error.message),
  });
  const remove = async (client: ClientRow) => {
    const agreed = await confirm({
      title: t().deleteClient,
      description: t().deleteConfirm({ name: client.name }),
      confirm: t().delete,
      danger: true,
    });
    if (!agreed) return;
    let action = removals.get(client.id);
    if (!action) {
      action = createRemoval(client);
      removals.set(client.id, action);
    }
    await action.mutate();
  };
  const createRemoval = (client: ClientRow) =>
    mutation.create({
      mutation: async (_: void, { abortSignal }) => {
        const response = await apiClient[":id"].$delete({ param: { id: client.id } }, { init: { signal: abortSignal } });
        if (!response.ok) throw new Error(t().notDeleted);
        // back to the list as it was, search included
        await swapPage(listHref(), { replace: true });
      },
      // Menu actions have no bound Button. Retry keeps the existing confirmation.
      onError: () => toast(t().notDeleted, { status: "bad", retry: () => void remove(client) }),
    });
  const removals = new Map<string, ReturnType<typeof createRemoval>>();

  /** A client without groups lets nobody through until it has one: the state as dot and word, no pill. */
  const blocked = () => <Text tone="bad">{`● ${t().blockedState}`}</Text>;
  /** The groups that get through, as words; a client without one says so quietly (its state says the rest). */
  const groupLine = (client: ClientRow) =>
    client.groups.length === 0 ? t().noGroups : client.groups.map((group) => group.label).join(", ");
  /** A name cut by grapheme to the room it has; the open client says it whole. */
  const clip = (text: string, room: number) => {
    const graphemes = [...new Intl.Segmenter(locale(), { granularity: "grapheme" }).segment(text)].map((part) => part.segment);
    return graphemes.length > room
      ? `${graphemes
          .slice(0, room - 1)
          .join("")
          .trimEnd()}…`
      : text;
  };
  /** The room of a key figure's quiet line, which does not cut itself (k2b-ui gap). */
  const STRIP_LINE = 24;
  /** The groups in one short line: the first, then how many more; the open client lists them all. */
  const groupShort = (client: ClientRow, room = 40) =>
    client.groups.length === 0
      ? groupLine(client)
      : client.groups.length === 1
        ? clip(client.groups[0]!.label, room)
        : t().groupAndMore({ name: clip(client.groups[0]!.label, room), count: number(client.groups.length - 1) });

  /** A figure in the person's number format. */
  const number = (value: number) => value.toLocaleString(locale());

  /**
   * The open client: a band when nobody gets through, the address Traefik asks (the hero of a proxy client), the
   * groups that get through, then its facts.
   */
  const record = (client: ClientRow) => (
    <Pane
      detail
      label={client.name}
      back={{ label: t().backToClients, href: listHref() }}
      head={
        <Bar
          start={<Text type="lead">{client.name}</Text>}
          end={
            <>
              <Menu
                label={t().moreActions}
                items={[{ label: t().delete, icon: "trash", danger: true, onClick: () => void remove(client) }]}
              />
              <Button icon="pencil" keep onClick={() => start(client)}>
                {t().edit}
              </Button>
              <Button variant="ghost" icon="x" label={t().close} href={listHref()} closes />
            </>
          }
        />
      }
    >
      {/* the one problem a proxy client can have, right under its name, with its cause and the way out */}
      <Show when={client.groups.length === 0}>
        <Notice tone="bad" title={t().nobodyThroughTitle} actions={[{ label: t().chooseGroupsAction, onClick: () => start(client) }]}>
          {t().nobodyThroughCause}
        </Notice>
      </Show>
      {/* what it is for, quietly under its name; the tinted object head of @k2b/ui takes it over in one step */}
      <Show when={client.description}>
        {(text) => (
          <Band>
            <Text muted>{text()}</Text>
          </Band>
        )}
      </Show>
      {/* two key facts as a strip: each fact is said once */}
      <Cells>
        <Cells.Cell
          icon="users-group"
          label={t().allowedGroups}
          value={number(client.groups.length)}
          // without a group the red line above says so and offers the way out; the figure only counts
          meta={client.groups.length === 0 ? undefined : groupShort(client, STRIP_LINE)}
        />
        <Cells.Cell icon="calendar" label={t().created} value={client.created} />
      </Cells>
      <Section title={t().verifyUrl} summary={t().verifySummary}>
        <Facts items={[{ label: t().address, value: verifyUrl(client.clientId), mono: true, copy: verifyUrl(client.clientId) }]} />
      </Section>
      <Show when={client.groups.length > 0}>
        <Section title={t().allowedGroups} count={client.groups.length}>
          <For each={client.groups}>{(group) => <Row icon="users-group" lines={[group.label]} />}</For>
        </Section>
      </Show>
      {/* what an administrator needs to copy; the description stands under the name, created in the strip */}
      <Section title={t().technique}>
        <Facts items={[{ label: t().clientId, value: client.clientId, mono: true, copy: client.clientId }]} />
      </Section>
    </Pane>
  );

  /**
   * The one statement of the page with its figure: how many clients let nobody through, else how many there are. A slot
   * of its own, so the hero band of @k2b/ui (figure type) replaces it in one step. Proxy Auth keeps no use of its clients,
   * so the hero has no trend.
   */
  const hero = () => {
    const blockedCount = props.figures.withoutGroups;
    return (
      <Cells>
        <Cells.Cell
          icon={blockedCount > 0 ? "lock" : "shield-check"}
          color={props.accent}
          label={blockedCount > 0 ? t().blockedLabel : t().gatedLabel}
          value={number(blockedCount > 0 ? blockedCount : props.figures.total)}
          meta={
            props.search
              ? t().shownOf({ shown: props.paging.total, total: props.figures.total })
              : blockedCount > 0
                ? t().blockedWho({ names: clip(props.figures.firstBlocked ?? "", NAME_IN_LINE), more: blockedCount - 1 })
                : t().groupsInUse({ count: props.figures.groupsInUse })
          }
        />
      </Cells>
    );
  };

  /** The room of a name in a quiet line beside other words. */
  const NAME_IN_LINE = 32;

  const clientsQuery = createMemo(() =>
    defineListQuery({
      key: "proxy-auth-clients",
      fields: {},
      search: { label: t().searchLabel },
      sort: { fixed: { field: "created", direction: "desc", label: t().created } },
    }),
  );
  /** Another word opens the list from its start, without the open client; Enter sends it also before the page is alive. */
  const search = (text: string) => {
    const word = text.trim();
    void swapPage(word ? `${LIST}?${new URLSearchParams({ search: word })}` : LIST, { replace: true });
  };
  const searchBar = () => (
    <FilterBar
      history="manual"
      statements="below"
      search={
        <Input
          type="search"
          icon="search"
          name="search"
          label={t().searchLabel}
          placeholder={t().searchPlaceholder}
          value={props.search}
          send={{ action: LIST, params: new URLSearchParams(), onSearch: search, clearOnEscape: true }}
        />
      }
      query={clientsQuery()}
      state={{ ...clientsQuery().reset(), search: props.search || undefined }}
      onChange={(next) => search(next.search ?? "")}
    />
  );

  /** The clients with their figures, one open beside them. */
  const list = () => (
    <Pane.Split>
      <Pane
        label={t().appName}
        scrollKey="proxy-auth-clients"
        above={
          <>
            <Canvas label={t().clients}>
              <h1 class="sr-only">{t().clients}</h1>
            </Canvas>
            <Show when={!nothingYet()}>{hero()}</Show>
            <Show when={props.paging.page > 1}>
              <Bar
                start={
                  <Button icon="arrow-up" href={listHref(1)}>
                    {t().fromStart}
                  </Button>
                }
              />
            </Show>
          </>
        }
        controls={nothingYet() ? undefined : searchBar()}
      >
        <Table
          label={t().clients}
          rows={rows()}
          virtual={{ restoreKey: source }}
          paging={pages}
          rowKey={(client) => client.id}
          sticky
          current={props.open ?? undefined}
          open={(client) => ({ href: clientsHref(client) })}
          // the empty state holds its way on; a search that finds nothing says so and how to see all again
          empty={
            props.search
              ? {
                  illustration: <Illustration name="search" />,
                  text: t().noMatch({ query: props.search }),
                  inlineAction: { label: t().resetSearch, href: LIST, onNavigate: () => swapPage(LIST, { replace: true }) },
                }
              : // the one way to the first client: the head and the phone's button hold none while the list is empty
                {
                  illustration: <Illustration name="welcome" />,
                  text: t().empty,
                  inlineAction: { label: t().createFirst, onClick: () => start("new") },
                }
          }
          // two lines on the phone: the name, then its groups and since when
          phone={(client) => ({
            lines: [client.name, `${groupShort(client)} · ${client.created}`],
            marks: client.groups.length === 0 ? blocked() : undefined,
          })}
          // one line per client; colour only for the state that needs a look
          columns={[
            {
              title: t().client,
              width: { min: 180, default: 240 },
              // in the cell's own text flow, not an Inline: the cell cuts a long name with “…”, a flex row would clip it bare
              cell: (client) => (
                <>
                  {client.groups.length === 0 ? clip(client.name, NAME_IN_LINE) : client.name}
                  <Show when={client.groups.length === 0}> {blocked()}</Show>
                </>
              ),
            },
            { title: t().allowedGroups, width: { min: 140, default: 220 }, cell: (client) => groupLine(client), drop: true },
            ...(props.open
              ? []
              : [{ title: t().created, width: { min: 110, default: 125 }, cell: (client: ClientRow) => client.created, drop: true }]),
          ]}
        />
        <Show when={nothingYet()}>
          <Section title={t().howItWorks}>
            {/* k2b-ui gap: a code block of its own; Prose code has no ground and runs out of a narrow place, so the
                piece of configuration stays in the setup tab */}
            <Steps label={t().howItWorks} items={firstSteps("next")} />
          </Section>
        </Show>
      </Pane>
      <Show when={props.tab === "clients" && props.open}>
        <Show
          when={opened()}
          fallback={
            <Pane detail label={t().clients} back={{ label: t().backToClients, href: listHref() }}>
              <Empty
                illustration={<Illustration name="missing" />}
                text={t().notFound}
                inlineAction={{ label: t().clientList, href: listHref() }}
              />
            </Pane>
          }
        >
          {(client) => record(client())}
        </Show>
      </Show>
    </Pane.Split>
  );

  /** The piece of Traefik configuration for a client, its lines as they are pasted. */
  const traefikExample = () =>
    [
      "http:",
      "  middlewares:",
      "    my-proxy-auth:",
      "      forwardAuth:",
      `        address: "${props.baseUrl}/proxy-auth/verify/<client-id>"`,
      "        authResponseHeaders:",
      '          - "X-Forwarded-User"',
      '          - "X-Forwarded-Email"',
      '          - "X-Forwarded-Groups"',
      "        trustForwardHeader: true",
    ].join("\n");
  /** The way to a protected app in three steps; `first` is the state of the first one. */
  const firstSteps = (first: "done" | "next") => [
    { label: t().stepCreate, state: first },
    { label: t().stepTraefik, state: first === "done" ? ("now" as const) : ("next" as const) },
    { label: t().stepTry, state: "next" as const },
  ];

  /** The Traefik setup: the verify address of a client, an example and the headers the app receives. */
  const setup = () => (
    <Pane label={t().setupTitle} scrollKey="proxy-auth-setup">
      <Section title={t().verifyUrl} summary={t().setupDescription}>
        <Facts items={[{ label: t().pattern, value: `${props.baseUrl}/proxy-auth/verify/<client-id>`, mono: true }]} />
      </Section>
      <Section title={t().exampleConfiguration}>
        {/* k2b-ui gap: a code block of its own (Prose code neither scrolls nor wraps a long line); until it comes the
            example scrolls sideways in its own drawing */}
        <Canvas label={t().exampleConfiguration}>
          <pre class="proxy-auth-example">
            <code>{traefikExample()}</code>
          </pre>
        </Canvas>
      </Section>
      <Section title={t().responseHeaders}>
        <Facts
          items={[
            { label: "X-Forwarded-User", value: t().username },
            { label: "X-Forwarded-Email", value: t().emailAddress },
            { label: "X-Forwarded-Groups", value: t().groupList },
          ]}
        />
      </Section>
    </Pane>
  );

  return (
    <AdminWorkspace
      nav={props.nav}
      detail={props.tab === "clients" && props.open ? 440 : undefined}
      // the main action of the list, floating on the phone; with a client open there is none, because on the phone the
      // open client is a page of its own with back and its deeds in its head (the layout check learns this in #4373)
      primary={
        props.tab === "clients" && !nothingYet() && !props.open
          ? { label: t().newClient, icon: "plus", onClick: () => start("new") }
          : undefined
      }
      head={
        <Bar
          start={
            <Tabs
              label={t().appName}
              items={[
                { label: t().clients, icon: "shield-half", href: LIST, count: props.figures.total, current: props.tab === "clients" },
                { label: t().setupTitle, icon: "route", href: `${LIST}?tab=setup`, current: props.tab === "setup" },
              ]}
            />
          }
          end={
            <Show when={props.tab === "clients" && !nothingYet()}>
              {/* `Workspace primary` repeats it as the floating button, so on the phone the head lets it go */}
              <Button variant="primary" icon="plus" floats onClick={() => start("new")}>
                {t().newClient}
              </Button>
            </Show>
          }
        />
      }
    >
      {props.tab === "setup" ? setup() : list()}
      <Dialog
        title={(() => {
          const target = editing();
          return target === "new" || !target ? t().newProxyClient : t().editClient({ name: target.name });
        })()}
        open={editing() !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        foot={
          <>
            <Button onClick={() => setEditing(null)}>{t().cancel}</Button>
            <Button variant="primary" icon="check" mutation={save} failed={false} action={() => void save.mutate()}>
              {editing() === "new" ? t().create : t().save}
            </Button>
          </>
        }
      >
        <Show when={failure()}>{(text) => <Notice tone="bad">{text()}</Notice>}</Show>
        <Show when={editing() === "new"}>
          <Field label={t().clientName}>
            <Input value={draft().name} onInput={(value) => setDraft({ ...draft(), name: value })} />
          </Field>
        </Show>
        <Field label={t().description}>
          <Input
            value={draft().description}
            placeholder={t().optionalDescription}
            onInput={(value) => setDraft({ ...draft(), description: value })}
          />
        </Field>
        <Field label={t().allowedGroups}>
          <Select
            multiple
            placeholder={t().findGroup}
            noResults={t().noGroupFound}
            value={draft().groups}
            onChange={(groups) => setDraft({ ...draft(), groups })}
            load={loadGroups}
            known={known()}
          />
        </Field>
      </Dialog>
      <Dialog
        title={t().clientCreated}
        open={created() !== null}
        onOpenChange={(open) => {
          if (!open) void refreshCurrentPath();
        }}
        dismissible={false}
        foot={
          <>
            <Button onClick={() => void refreshCurrentPath()}>{t().close}</Button>
            <Button variant="primary" icon="route" href={`${LIST}?tab=setup`}>
              {t().toSetup}
            </Button>
          </>
        }
      >
        <Steps label={t().howItWorks} items={firstSteps("done")} />
        <Text>{t().nextStep}</Text>
        <Facts items={[{ label: t().verifyUrl, value: verifyUrl(created() ?? ""), mono: true, copy: verifyUrl(created() ?? "") }]} />
      </Dialog>
    </AdminWorkspace>
  );
}
