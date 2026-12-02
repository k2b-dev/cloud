import { dates } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { Avatar, Button, Canvas, Empty, Icon, Menu, type MenuEntry, Notice, Pane } from "@k2b/ui/v2";
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { recordCountLabel } from "../../../record-count-cap";
import { workspaceMessages } from "../workspace/messages";
import { type NavigationResource, navigationResources, navigationState } from "../workspace/navigation-catalog";
import type { PublicOkWorkspaceState } from "../workspace/workspace-public-state-model";
import type { HomeActivity, HomeRecentChange } from "./base-activity-model";
import { analysisOf, placeGroups } from "./base-places";
import { baseSign } from "./base-sign";
import GridsFrame, { LiveNotice, useGridsFrame } from "./GridsFrame";
import { NAV_GROUP_LIMIT } from "./grids-nav";
import { KIND_MARKS, kindMark, type MarkedKind } from "./kind-marks";
import { frameMessages } from "./messages";
import { filterResources, RESOURCE_TYPES, type ResourcesState, resourcesQuery } from "./resources-query";

type NavigationResourceType = NavigationResource["type"];

export type BaseHomeProps = {
  state: PublicOkWorkspaceState;
  /** What the address narrows the places to, parsed on the server with `resourcesQuery`. */
  query: ResourcesState;
  /** How the places stand: in the base's own groups with "Auswertung", or every place by kind. */
  tab: "groups" | "resources";
  /** What happens in the base: new records, the exceptions, who changed what last (real data, from the server). */
  activity?: HomeActivity;
  /** "Now" as the server rendered the page (ISO), so "since Monday" and "12 min ago" read the same on both sides. */
  now?: string;
};

/**
 * A base's home (mockup `cloud-dev/w4-grids-home` v3, section `p-home`): one head tinted in the app's colour with the
 * base's sign, name, one line of what it holds, its "…" and what is stuck as at most two sentences with a way out; the
 * places of the base in its own groups with how many entries they hold, how many came since Monday and who changed
 * them last, then "Auswertung" (queries, documents, workflows); beside them the last changes as sentences. No chart:
 * every number answers a question. The head stays because it carries the base's identity and facts; search and "New"
 * stand at the top of the sidebar (head rule, 29.11.), and on the phone "New" floats. The head and the body are the
 * mockup's markup and CSS (`styles/base-home.port.css`) in one `Canvas`; v2 gives the frame, the controls and the tokens.
 */
export default function BaseHome(props: BaseHomeProps) {
  const locale = useLocale();
  const t = () => frameMessages.resolve([locale()]).t;
  // The one state of the address: started with what the server parsed, set by the search and history steps.
  const [state, setState] = createSignal(props.query);
  const own = {
    ...props,
    get query() {
      return state();
    },
    setQuery: setState,
  };
  return (
    <GridsFrame
      state={navigationState(props.state)}
      activeKeys={[`base:${props.state.base.id}`]}
      revision={props.state.workspaceRevision}
      // "New" with what can be created here: at the top of the sidebar, named for the base; on the phone it floats
      primary={(nav) =>
        nav.create().length
          ? { label: t().newResource, name: t().newIn({ name: props.state.base.name }), icon: "plus", items: nav.create() }
          : undefined
      }
    >
      <HomeBody {...own} />
    </GridsFrame>
  );
}

type HomeProps = BaseHomeProps & { setQuery: (next: ResourcesState) => void };

const kindLabels = (t: ReturnType<typeof frameMessages.resolve>["t"]): Record<NavigationResourceType, string> => ({
  table: t.resourceTable,
  view: t.resourceView,
  form: t.resourceForm,
  documentTemplate: t.resourceDocumentTemplate,
  workflow: t.resourceWorkflow,
  customApp: t.resourceCustomApp,
});

/** The kind whose mark a place of the base carries. */
const MARKED_KIND: Record<NavigationResourceType, MarkedKind> = {
  table: "table",
  view: "view",
  form: "form",
  documentTemplate: "documentTemplate",
  workflow: "workflow",
  customApp: "app",
};

/** Who did something last: a person, or the system (a workflow, an import) with its sign. */
type Doer = { person: HomeRecentChange["person"]; system?: { icon: string; label: string }; words?: string; at?: string };

/** One row of the places' table. */
type Row = {
  key: string;
  mark: { icon: string; color?: string };
  name: string;
  href?: string;
  onOpen?: () => void;
  /** Quiet beside the name: "Form → Orders", "3 saved"; `bad` in red ("4 failed"). */
  note?: string;
  bad?: string;
  /** `undefined`: the place has no such value; the cell shows "–" for a place, stays empty under "Auswertung". */
  entries?: string | number;
  added?: number;
  last?: Doer;
  edit?: () => void;
  /** A row of "Auswertung": cells without a value stay empty. */
  summary?: boolean;
};

type RowGroup = { key: string; name: string; rows: Row[] };

/**
 * How many more places one "N weitere" of the home shows: a page, so a group of a thousand tables never draws at once
 * and each step adds at most this many rows (1,600 elements).
 */
const HOME_PAGE = 100;

function HomeBody(props: HomeProps) {
  const locale = useLocale();
  const t = () => frameMessages.resolve([locale()]).t;
  const words = () => workspaceMessages.resolve([locale()]).t;
  const frame = useGridsFrame();
  const query = createMemo(() => resourcesQuery(locale()));
  const state = () => props.query;
  onMount(() => {
    const step = () => props.setQuery(query().parse(location.search).state);
    addEventListener("popstate", step);
    onCleanup(() => removeEventListener("popstate", step));
  });
  const base = `/app/grids/${props.state.base.id}`;
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const now = () => (props.now ? new Date(props.now) : new Date());
  const timeZone = () => props.state.dateConfig?.timeZone;
  const catalog = props.state.catalog;
  const all = navigationResources(props.state.base.id, catalog, props.state.adminModeRequested);
  const kinds = () => kindLabels(t());
  const shown = createMemo(() => filterResources(all, state(), locale(), (type) => kinds()[type]));
  const changed = () => query().serialize(state()).toString() !== "";
  const needle = () => state().search?.toLocaleLowerCase(locale()) ?? "";
  const matches = (text: string) => !needle() || text.toLocaleLowerCase(locale()).includes(needle());
  const resetHref = () => {
    const params = new URLSearchParams();
    if (props.tab === "resources") params.set("tab", "resources");
    if (props.state.adminModeRequested) params.set("edit", "true");
    return `${base}${params.size ? `?${params}` : ""}`;
  };
  const sectionLabel = (type: NavigationResourceType) =>
    ({
      table: t().typeTable,
      view: t().typeView,
      form: t().typeForm,
      documentTemplate: t().typeDocumentTemplate,
      workflow: t().typeWorkflow,
      customApp: t().typeCustomApp,
    })[type];

  /** The days since Monday in the viewer's calendar, today included (Monday: 1, Sunday: 7). */
  const daysThisWeek = () => {
    const weekday = new Intl.DateTimeFormat("en", { weekday: "short", ...(timeZone() ? { timeZone: timeZone() } : {}) }).format(now());
    return ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(weekday) + 1;
  };
  const counted = (count: number) => {
    const label = recordCountLabel(count, locale());
    return typeof label === "number" ? number(label) : label;
  };
  const entriesOf = (place: NavigationResource) => {
    const count = place.type === "table" ? catalog.recordCounts?.[place.id] : undefined;
    return count === undefined ? undefined : counted(count);
  };
  /** New records since Monday, from the table's series of new records per day (today last). */
  const newOf = (place: NavigationResource) => {
    const points = place.type === "table" ? props.activity?.tables[place.id]?.points : undefined;
    return points ? points.slice(-daysThisWeek()).reduce((sum, value) => sum + value, 0) : undefined;
  };
  const lastOf = (place: NavigationResource): Doer | undefined => {
    const change = place.type === "table" ? props.activity?.last[place.id] : undefined;
    // without a person, an import or a workflow changed it: the system's sign
    return change
      ? { person: change.person, ...(change.person ? {} : { system: { icon: "robot", label: t().system } }), at: change.updatedAt }
      : undefined;
  };
  // How far each long group reaches: the server and the first render show the sidebar's 12 places a group, each
  // "N weitere" a page more. The places are not virtualized: VirtualFeed scrolls in a viewport of its own and draws
  // articles, while the home scrolls as one page (head, places, the last changes under them at 1024 and 390) and its
  // places are rows of one table with its column heads.
  const [reach, setReach] = createSignal<Readonly<Record<string, number>>>({});
  const shownOf = (group: RowGroup) => {
    const limit = reach()[group.key] ?? NAV_GROUP_LIMIT;
    // one hidden place takes the row its "1 weitere" would take
    return group.rows.length - limit < 2 ? group.rows : group.rows.slice(0, limit);
  };
  /** Shows the next page of a group in place and moves the focus from its "N weitere" to the first place that came. */
  const showMore = (group: RowGroup, from: HTMLElement) => {
    const shown = shownOf(group).length;
    const body = from.closest("tbody");
    setReach((reached) => ({ ...reached, [group.key]: shown + HOME_PAGE }));
    queueMicrotask(() => body?.querySelectorAll<HTMLElement>("tr:not(.gp-grp, .gp-more) .gp-open")[shown]?.focus());
  };
  const relative = (value: string) => dates.formatDateTimeRelative(value, { locale: locale(), timeZone: timeZone(), base: now() });
  const statusOf = (resource: NavigationResource) =>
    resource.status === "disabled" ? t().off : resource.status === "draft" ? t().draft : undefined;
  /** What a place is, quiet beside its name: "Form → Orders", "View · Orders", "Workflow · off". */
  const kindOf = (resource: NavigationResource) => {
    const kind = resource.type === "table" ? undefined : kinds()[resource.type];
    const from = resource.context ? (resource.type === "form" ? `${kind} → ${resource.context}` : `${kind} · ${resource.context}`) : kind;
    return [from, statusOf(resource)].filter(Boolean).join(" · ");
  };

  /** One place as a row. */
  const rowOf = (place: NavigationResource): Row => ({
    key: `${place.type}:${place.id}`,
    mark: kindMark(MARKED_KIND[place.type], place.icon),
    name: place.name,
    ...(place.href ? { href: place.href } : { onOpen: () => frame.nav.fillOut(place.id) }),
    note: kindOf(place),
    entries: entriesOf(place),
    added: newOf(place),
    last: lastOf(place),
    edit: place.type === "form" ? frame.nav.editForm(place.id) : undefined,
  });

  /** "Auswertung": the saved queries, the documents and each workflow, with what the server read about them. */
  const analysisRows = (): Row[] => {
    const analysis = analysisOf(props.state, all);
    const rows: Row[] = [];
    const queries = analysis.queries;
    if (queries)
      rows.push({
        key: "queries",
        mark: { icon: "code", color: KIND_MARKS.view.color },
        name: t().queries,
        href: `${base}/query`,
        note: t().savedQueries({ count: queries.count, formatted: number(queries.count) }),
        // who changed a query last is not kept (a view knows its owner only): the time stands alone
        ...(queries.lastChangedAt ? { last: { person: null, at: queries.lastChangedAt } } : {}),
        summary: true,
      });
    if (analysis.documents) {
      const documents = props.activity?.documents;
      const newest = documents?.last;
      rows.push({
        key: "documents",
        mark: KIND_MARKS.documentTemplate,
        name: t().documents,
        href: `${base}/documents${props.state.adminModeRequested ? "?edit=true" : ""}`,
        note: all
          .filter((resource) => resource.type === "documentTemplate")
          .map((resource) => resource.name)
          .join(", "),
        ...(documents ? { entries: counted(documents.total), added: documents.sinceMonday } : {}),
        ...(newest
          ? {
              last: newest.workflow
                ? { person: null, system: { icon: "route", label: t().resourceWorkflow }, words: newest.workflow, at: newest.createdAt }
                : { person: newest.person, at: newest.createdAt },
            }
          : {}),
        summary: true,
      });
    }
    for (const workflow of analysis.workflows) {
      const runs = props.activity?.workflows?.[workflow.id];
      rows.push({
        key: `workflow:${workflow.id}`,
        mark: kindMark("workflow", workflow.icon),
        name: workflow.name,
        href: workflow.href,
        note: [t().resourceWorkflow, statusOf(workflow)].filter(Boolean).join(" · "),
        ...(runs?.failed24h ? { bad: t().failedCount({ formatted: number(runs.failed24h) }) } : {}),
        ...(runs?.lastRunAt
          ? { last: { person: null, system: { icon: "route", label: t().resourceWorkflow }, words: t().lastRun, at: runs.lastRunAt } }
          : {}),
        summary: true,
      });
    }
    return rows.filter((row) => matches(`${row.name} ${row.note ?? ""}`));
  };

  /** The places in their groups, then "Auswertung"; or every place by kind (`tab=resources`). */
  const groups = createMemo((): RowGroup[] => {
    if (props.tab === "groups") {
      const keep = new Set(shown().map((resource) => `${resource.type}:${resource.id}`));
      const places = placeGroups(props.state, all)
        .map((group) => ({
          key: group.key,
          name: group.name ?? sectionLabel(group.kind ?? "table"),
          rows: group.places.filter((place) => keep.has(`${place.type}:${place.id}`)).map(rowOf),
        }))
        .filter((group) => group.rows.length > 0);
      const evaluation = analysisRows();
      return [...places, ...(evaluation.length ? [{ key: "analysis", name: t().analysis, rows: evaluation }] : [])];
    }
    return RESOURCE_TYPES.map((type) => ({
      key: type,
      name: sectionLabel(type),
      rows: shown()
        .filter((resource) => resource.type === type)
        .map(rowOf),
    })).filter((group) => group.rows.length > 0);
  });

  /** On the `empty` route, the server found no table to open: say what the person can open instead. */
  const emptyRouteNote = () => {
    if (props.state.route.kind !== "empty") return null;
    const forms = catalog.sidebarForms.length;
    const documents = catalog.sidebarDocumentTemplates.length;
    if (forms || documents) return documents ? words().limitedAccess({ forms, documents }) : words().formOnlyAccess({ count: forms });
    if (props.state.canCreateTables) return props.state.adminModeRequested ? words().noTablesCreate : words().noTablesEditMode;
    return words().noTablesWriteAccess;
  };
  const newTable = () => frame.nav.create().find((item) => item.icon === "table");

  const tableName = (id: string) => catalog.tables.find((table) => table.id === id)?.name ?? "";
  const recordHref = (tableId: string, recordShortId: string) => `${base}/table/${tableId}?record=${recordShortId}`;

  const sign = baseSign(props.state.base);
  const arrangeHref = (tab: "groups" | "resources") => {
    const params = query().serialize(props.query);
    if (tab === "resources") params.set("tab", "resources");
    if (props.state.adminModeRequested) params.set("edit", "true");
    return `${base}${params.size ? `?${params}` : ""}`;
  };
  // "5 tables · 1 form · 3 queries · 1 template · 1 workflow": what the base holds, in the order of the sidebar
  const meta = () => {
    const all = navigationResources(props.state.base.id, props.state.catalog);
    return RESOURCE_TYPES.flatMap((type) => {
      const count = all.filter((resource) => resource.type === type).length;
      return count ? [t().countOf({ type, count, formatted: number(count) })] : [];
    }).join(" · ");
  };
  // the head's "…": how the places stand, then the base's ways (edit mode, settings)
  const more = (): MenuEntry[] => [
    {
      title: t().arrange,
      choice: props.tab,
      onChoose: (value) => location.assign(arrangeHref(value === "resources" ? "resources" : "groups")),
      items: [
        { label: t().byGroups, icon: "folders", value: "groups" },
        { label: t().byKind, icon: "category", value: "resources" },
      ],
    },
    ...frame.nav.ways(),
  ];

  /** What is stuck, errors before what waits: at most two sentences, each with its way out where there is one. */
  const attention = () => {
    const lines: { tone: "bad" | "warn"; icon: string; lead: string; rest?: string; link?: { label: string; href: string } }[] = [];
    const failed = props.activity?.failedRuns24h ?? 0;
    if (failed) {
      // one workflow failing is named; its runs are the way out
      const failing = Object.entries(props.activity?.workflows ?? {}).filter(([, runs]) => runs.failed24h > 0);
      const only = failing.length === 1 ? props.state.catalog.workflows.find((workflow) => workflow.id === failing[0]?.[0]) : undefined;
      lines.push({
        tone: "bad",
        icon: "alert-circle",
        lead: only
          ? t().failedRunsOfLead({ count: failed, formatted: number(failed), name: only.name })
          : t().failedRunsLead({ count: failed, formatted: number(failed) }),
        rest: t().failedRunsRest,
        link: { label: t().seeRuns, href: only ? `${base}/workflows/${only.id}` : `${base}/workflows` },
      });
    }
    const pending = props.activity?.pendingFinalizations ?? 0;
    if (pending) lines.push({ tone: "warn", icon: "clock", lead: t().pendingLead({ count: pending, formatted: number(pending) }) });
    return lines;
  };

  return (
    <Pane label={props.state.base.name} scrollKey={`grids-home-${props.state.base.id}`}>
      <LiveNotice />
      <Show when={!frame.revoked()}>
        <Show when={props.state.route.kind === "empty" && all.length > 0 ? emptyRouteNote() : null}>
          {(note) => <Notice tone="note">{note()}</Notice>}
        </Show>
      </Show>
      {/* The head and the body are the approved mockup's markup and CSS ported nearly 1:1 (cloud-dev/w4-grids-home v3,
          p-home; styles in styles/base-home.port.css). @k2b/ui gives the frame, the controls and the tokens. */}
      <Canvas label={props.state.base.name} height="fill">
        <div class="gp-home">
          <div class="gp-ohead">
            <div class="gp-orow">
              <span class="gp-mark gp-m40" style={sign.color ? { "--c": sign.color } : undefined}>
                <Icon name={sign.icon} />
              </span>
              <div class="gp-oname">
                <h1>{props.state.base.name}</h1>
                <Show when={meta()}>
                  <p class="gp-ometa">{meta()}</p>
                </Show>
              </div>
              {/* search and "New" stand at the top of the sidebar (head rule, 29.11.): the head keeps the base's own ways */}
              <div class="gp-acts2">
                <Menu label={t().moreActions} items={more()} />
              </div>
            </div>
            {/* what is stuck, at most two sentences with a way out: errors before what waits; nothing stuck, no line */}
            <Show when={!frame.revoked() && attention().length > 0}>
              <div class="gp-attn">
                <For each={attention()}>
                  {(line) => (
                    <p class="gp-warn" data-tone={line.tone}>
                      <Icon name={line.icon} />
                      <span>
                        <b>{line.lead}</b>
                        <Show when={line.rest}>{(rest) => <span class="gp-rest"> {rest()}</span>}</Show>
                        <Show when={line.link}>
                          {(link) => (
                            <a class="gp-lnk" href={link().href}>
                              {link().label}
                            </a>
                          )}
                        </Show>
                      </span>
                    </p>
                  )}
                </For>
              </div>
            </Show>
          </div>
          <Show when={!frame.revoked()}>
            <div class="gp-body" classList={{ "gp-solo": !props.activity?.recent.length }}>
              <div class="gp-main">
                <Show
                  when={groups().length > 0}
                  fallback={
                    <Show
                      when={!changed() && props.state.route.kind === "empty" && all.length === 0}
                      fallback={
                        changed() ? (
                          <Empty
                            icon="filter-off"
                            text={t().noMatches}
                            action={{ label: t().resetFilters, icon: "filter-off", href: resetHref() }}
                          />
                        ) : (
                          <Empty icon="layout-dashboard" text={t().noResources} />
                        )
                      }
                    >
                      {/* a new base: what a table is for, and the one way to make it */}
                      <div class="gp-empty">
                        <span class="gp-mark gp-m40" style={{ "--c": KIND_MARKS.table.color }}>
                          <Icon name="table-plus" />
                        </span>
                        <h2>{t().noTableYet}</h2>
                        <p>{newTable() ? t().noTableText : emptyRouteNote()}</p>
                        <Show when={newTable()}>
                          {(item) => (
                            <div class="gp-ea">
                              <Button variant="primary" icon="plus" onClick={() => void item().onClick?.()}>
                                {t().newTable}
                              </Button>
                            </div>
                          )}
                        </Show>
                      </div>
                    </Show>
                  }
                >
                  <table class="gp-tbl" aria-label={t().places}>
                    <thead>
                      <tr>
                        <th scope="col">{t().place}</th>
                        <th scope="col" class="gp-num">
                          {t().entries}
                        </th>
                        <th scope="col" class="gp-num">
                          {t().newSinceMonday}
                        </th>
                        <th scope="col">{t().lastChanged}</th>
                        <td class="gp-acts" />
                      </tr>
                    </thead>
                    <For each={groups()}>
                      {(group) => (
                        <tbody data-group={group.key}>
                          <tr class="gp-grp">
                            <th scope="rowgroup" colSpan={5}>
                              <b>{group.name}</b>
                              {number(group.rows.length)}
                            </th>
                          </tr>
                          <For each={shownOf(group)}>
                            {(row) => (
                              <tr data-summary={row.summary ? "" : undefined}>
                                <td class="gp-place">
                                  <span class="gp-mark" style={{ "--c": row.mark.color }}>
                                    <Icon name={row.mark.icon} />
                                  </span>
                                  {/* the name opens the place: its page, or a form to fill out */}
                                  <Show
                                    when={row.href}
                                    fallback={
                                      <button type="button" class="gp-open" onClick={() => row.onOpen?.()}>
                                        {row.name}
                                      </button>
                                    }
                                  >
                                    {(href) => (
                                      <a class="gp-open" href={href()}>
                                        {row.name}
                                      </a>
                                    )}
                                  </Show>
                                  <Show when={row.note || row.bad}>
                                    {/* what failed first: where the row has no room, its kind gives way, never the failures */}
                                    <span class="gp-kind">
                                      <Show when={row.bad}>
                                        {(bad) => (
                                          <>
                                            <span class="gp-bad">{bad()}</span>
                                            {row.note ? " · " : ""}
                                          </>
                                        )}
                                      </Show>
                                      {row.note}
                                    </span>
                                  </Show>
                                </td>
                                <td class="gp-num" classList={{ "gp-none": row.entries === undefined }}>
                                  {row.entries ?? (row.summary ? "" : "–")}
                                </td>
                                <td class="gp-num" classList={{ "gp-none": !row.added }}>
                                  <Show when={row.added !== undefined} fallback={row.summary ? "" : "–"}>
                                    <span class="gp-new" classList={{ "gp-zero": row.added === 0 }}>
                                      <span class="gp-plus" aria-hidden="true">
                                        +
                                      </span>
                                      {number(row.added ?? 0)}
                                    </span>
                                  </Show>
                                </td>
                                {/* who changed it last, short: a face (or the system's sign) and a time; the sentences stand beside the table */}
                                <td class="gp-last" classList={{ "gp-none": !row.last }}>
                                  <Show when={row.last}>
                                    {(doer) => (
                                      <span class="gp-lst">
                                        {/* a person's face; a workflow's sign; neither where who did it is not kept (a query) */}
                                        <Show
                                          when={doer().person}
                                          fallback={
                                            <Show when={doer().system}>
                                              {(system) => (
                                                <span class="gp-sys gp-s18" role="img" aria-label={system().label}>
                                                  <Icon name={system().icon} />
                                                </span>
                                              )}
                                            </Show>
                                          }
                                        >
                                          {(person) => (
                                            <>
                                              <span class="gp-av18">
                                                <Avatar {...person()} />
                                              </span>
                                              <span class="gp-who">{person().name}</span>
                                            </>
                                          )}
                                        </Show>
                                        <span>
                                          {[doer().words, doer().at ? relative(doer().at ?? "") : undefined].filter(Boolean).join(" · ")}
                                        </span>
                                      </span>
                                    )}
                                  </Show>
                                </td>
                                <td class="gp-acts">
                                  <Show when={row.edit}>
                                    {(onEdit) => <Button variant="ghost" icon="pencil" label={t().editForm} onClick={() => onEdit()()} />}
                                  </Show>
                                </td>
                              </tr>
                            )}
                          </For>
                          {/* a long group's last row: how many places it holds beyond these, and the next page of them in place */}
                          <Show when={group.rows.length - shownOf(group).length || undefined}>
                            {(rest) => (
                              <tr class="gp-more">
                                <td class="gp-place" colSpan={5}>
                                  <span class="gp-mark">
                                    <Icon name="dots" />
                                  </span>
                                  <button type="button" class="gp-open" onClick={(event) => showMore(group, event.currentTarget)}>
                                    {t().morePlaces({ formatted: number(rest()) })}
                                  </button>
                                  <Show when={rest() - HOME_PAGE >= 2}>
                                    <span class="gp-kind">{t().nextPlaces({ formatted: number(HOME_PAGE) })}</span>
                                  </Show>
                                </td>
                              </tr>
                            )}
                          </Show>
                        </tbody>
                      )}
                    </For>
                  </table>
                </Show>
              </div>
              {/* the last changes as sentences: who, what, where and when; without a person it was an import or a workflow */}
              <Show when={props.activity?.recent.length ? props.activity : undefined}>
                {(activity) => (
                  <div class="gp-side">
                    <section class="gp-sec" aria-labelledby="gp-recent">
                      <h2 id="gp-recent">{t().recentlyChanged}</h2>
                      <ol class="gp-tl">
                        <For each={activity().recent}>
                          {(change) => (
                            <li class="gp-tli">
                              <Show
                                when={change.person}
                                fallback={
                                  <span class="gp-sys">
                                    <Icon name="robot" />
                                  </span>
                                }
                              >
                                {(person) => <Avatar {...person()} decorative />}
                              </Show>
                              <div>
                                <p>
                                  <b>{change.person?.name ?? t().system}</b> {t().changedVerb}{" "}
                                  <a href={recordHref(change.tableId, change.recordShortId)}>
                                    {change.title || t().recordNumbered({ id: change.recordShortId })}
                                  </a>
                                  {t().changedEnd ? ` ${t().changedEnd}` : ""}
                                </p>
                                <small>
                                  {tableName(change.tableId)} · {relative(change.updatedAt)}
                                </small>
                              </div>
                            </li>
                          )}
                        </For>
                      </ol>
                    </section>
                  </div>
                )}
              </Show>
            </div>
          </Show>
        </div>
      </Canvas>
    </Pane>
  );
}
