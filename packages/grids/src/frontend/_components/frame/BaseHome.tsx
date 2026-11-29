import { dates } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { Avatar, Bar, Button, Canvas, Empty, HeadSearch, Icon, Menu, Notice, Pane, RecordHead } from "@k2b/ui/v2";
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { navigationReferenceKey } from "../../../navigation-contracts";
import { recordCountLabel } from "../../../record-count-cap";
import { workspaceMessages } from "../workspace/messages";
import { type NavigationResource, navigationResources, navigationState } from "../workspace/navigation-catalog";
import type { PublicOkWorkspaceState } from "../workspace/workspace-public-state-model";
import type { HomeActivity } from "./base-activity-model";
import GridsFrame, { LiveNotice, useGridsFrame } from "./GridsFrame";
import { KIND_MARKS, kindMark, type MarkedKind } from "./kind-marks";
import { frameMessages } from "./messages";
import { filterResources, RESOURCE_TYPES, type ResourcesState, resourcesQuery } from "./resources-query";

type NavigationResourceType = NavigationResource["type"];

export type BaseHomeProps = {
  state: PublicOkWorkspaceState;
  /** What the address narrows the places to, parsed on the server with `resourcesQuery`. */
  query: ResourcesState;
  /** How the places stand: in the base's own groups, or by kind. */
  tab: "groups" | "resources";
  /** What happens in the base: new records, the exceptions, who changed what last (real data, from the server). */
  activity?: HomeActivity;
  /** "Now" as the server rendered the page (ISO), so "since Monday" and "12 min ago" read the same on both sides. */
  now?: string;
};

/**
 * A base's home (mockup `cloud-dev/w4-grids-home` v3, section `p-home`): the base in the head with one line of what it
 * holds, what is stuck as at most two sentences with a way out, the places of the base in its own groups with how many
 * entries they hold, how many came since Monday and who changed them last, and beside them the last changes as
 * sentences. No chart: every number answers a question. The body is the mockup's markup and CSS
 * (`styles/base-home.port.css`) in one `Canvas`; v2 gives the frame, the head and the controls.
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
      head={<HomeHead {...own} />}
      // "New" stands in the head; on the phone it floats, with the same choices
      primary={(nav) => (nav.create().length ? { label: t().newResource, icon: "plus", items: nav.create() } : undefined)}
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

/** The head: the base's mark, name and one line of what it holds; the search, "New" and how the places stand. */
function HomeHead(props: HomeProps) {
  const locale = useLocale();
  const t = () => frameMessages.resolve([locale()]).t;
  const frame = useGridsFrame();
  const query = createMemo(() => resourcesQuery(locale()));
  const state = () => props.query;
  const groups = () => (props.state.navigation?.groups.length ?? 0) > 0;
  const base = `/app/grids/${props.state.base.id}`;
  const arrangeHref = (tab: "groups" | "resources") => {
    const params = query().serialize(state());
    params.set("tab", tab);
    if (props.state.adminModeRequested) params.set("edit", "true");
    return `${base}?${params}`;
  };
  const search = (text: string) => {
    const next = query().set(state(), "q", text.trim());
    if (!next) return;
    const params = query().serialize(next, location.search);
    history.pushState(history.state, "", `${location.pathname}${params.size ? `?${params}` : ""}`);
    props.setQuery(next);
  };
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  // "5 tables · 1 form · 2 templates · 1 workflow": what the base holds, in the order of the sidebar
  const meta = () => {
    const all = navigationResources(props.state.base.id, props.state.catalog);
    return RESOURCE_TYPES.flatMap((type) => {
      const count = all.filter((resource) => resource.type === type).length;
      return count ? [t().countOf({ type, count, formatted: number(count) })] : [];
    }).join(" · ");
  };
  return (
    <Bar
      start={<RecordHead name={props.state.base.name} mark={kindMark("base")} meta={meta() || undefined} />}
      end={
        <>
          <HeadSearch
            label={t().searchResources}
            placeholder={t().searchResources}
            value={state().search ?? ""}
            onKeyDown={(event) => {
              if (event.isComposing) return;
              const input = event.currentTarget as HTMLInputElement;
              if (event.key === "Enter") search(input.value);
              if (event.key === "Escape" && input.value) {
                input.value = "";
                search("");
              }
            }}
          />
          <Show when={frame.nav.create().length > 0}>
            <Menu variant="primary" icon="plus" floats items={frame.nav.create()}>
              {t().newResource}
            </Menu>
          </Show>
          {/* the places stand in the base's own groups; by kind is the other order a person can choose */}
          <Show when={groups()}>
            <Menu
              label={t().arrange}
              items={[
                { label: t().byGroups, icon: "folders", href: arrangeHref("groups") },
                { label: t().byKind, icon: "category", href: arrangeHref("resources") },
              ]}
            />
          </Show>
        </>
      }
    />
  );
}

/** One group of places in the table: the base's own group, or a kind. */
type PlaceGroup = { key: string; name: string; places: NavigationResource[] };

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
  const resetHref = () => {
    const params = new URLSearchParams();
    if (props.tab === "resources" && (props.state.navigation?.groups.length ?? 0) > 0) params.set("tab", "resources");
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

  /** The places in their groups: the base's own groups (as the sidebar has them), or one group per kind. */
  const groups = createMemo((): PlaceGroup[] => {
    if (props.tab === "groups") {
      const keep = new Set(shown().map(navigationReferenceKey));
      const known = new Map(all.map((resource) => [navigationReferenceKey(resource), resource]));
      return (props.state.navigation?.groups ?? [])
        .map((group) => ({
          key: group.id,
          name: group.name,
          places: group.entries.flatMap((entry) => {
            const key = navigationReferenceKey(entry);
            const resource = known.get(key);
            return resource && keep.has(key) ? [resource] : [];
          }),
        }))
        .filter((group) => group.places.length > 0);
    }
    return RESOURCE_TYPES.map((type) => ({
      key: type,
      name: sectionLabel(type),
      places: shown().filter((resource) => resource.type === type),
    })).filter((group) => group.places.length > 0);
  });

  /** The days since Monday in the viewer's calendar, today included (Monday: 1, Sunday: 7). */
  const daysThisWeek = () => {
    const weekday = new Intl.DateTimeFormat("en", { weekday: "short", ...(timeZone() ? { timeZone: timeZone() } : {}) }).format(now());
    return ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(weekday) + 1;
  };
  const entriesOf = (place: NavigationResource) => {
    const count = place.type === "table" ? catalog.recordCounts?.[place.id] : undefined;
    if (count === undefined) return undefined;
    const label = recordCountLabel(count, locale());
    return typeof label === "number" ? number(label) : label;
  };
  /** New records since Monday, from the table's series of new records per day (today last). */
  const newOf = (place: NavigationResource) => {
    const points = place.type === "table" ? props.activity?.tables[place.id]?.points : undefined;
    return points ? points.slice(-daysThisWeek()).reduce((sum, value) => sum + value, 0) : undefined;
  };
  const lastOf = (place: NavigationResource) => (place.type === "table" ? props.activity?.last[place.id] : undefined);
  const relative = (value: string) => dates.formatDateTimeRelative(value, { locale: locale(), timeZone: timeZone(), base: now() });
  const statusOf = (resource: NavigationResource) =>
    resource.status === "disabled" ? t().off : resource.status === "draft" ? t().draft : undefined;
  /** What a place is, quiet beside its name: "Form → Orders", "View · Orders", "Workflow · off". */
  const kindOf = (resource: NavigationResource) => {
    const kind = resource.type === "table" ? undefined : kinds()[resource.type];
    const from = resource.context ? (resource.type === "form" ? `${kind} → ${resource.context}` : `${kind} · ${resource.context}`) : kind;
    return [from, statusOf(resource)].filter(Boolean).join(" · ");
  };

  /** What is stuck, errors before what waits: at most two sentences, each with its way out where there is one. */
  const attention = () => {
    const lines: { tone: "bad" | "warn"; icon: string; lead: string; rest?: string; link?: { label: string; href: string } }[] = [];
    const failed = props.activity?.failedRuns24h ?? 0;
    if (failed)
      lines.push({
        tone: "bad",
        icon: "alert-circle",
        lead: t().failedRunsLead({ count: failed, formatted: number(failed) }),
        rest: t().failedRunsRest,
        link: { label: t().seeRuns, href: `${base}/workflows` },
      });
    const pending = props.activity?.pendingFinalizations ?? 0;
    if (pending) lines.push({ tone: "warn", icon: "clock", lead: t().pendingLead({ count: pending, formatted: number(pending) }) });
    return lines;
  };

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

  /** One row's values; the markup stands in the Canvas below. */
  const rowOf = (place: NavigationResource) => {
    const added = newOf(place);
    return {
      place,
      mark: kindMark(MARKED_KIND[place.type], place.icon),
      entries: entriesOf(place),
      added,
      last: lastOf(place),
      note: kindOf(place),
      edit: place.type === "form" ? frame.nav.editForm(place.id) : undefined,
    };
  };

  return (
    <Pane label={props.state.base.name} scrollKey={`grids-home-${props.state.base.id}`}>
      <LiveNotice />
      <Show when={!frame.revoked()}>
        <Show when={props.state.route.kind === "empty" && all.length > 0 ? emptyRouteNote() : null}>
          {(note) => <Notice tone="note">{note()}</Notice>}
        </Show>
        {/* The body is the approved mockup's markup and CSS ported nearly 1:1 (cloud-dev/w4-grids-home v3, p-home;
            styles in styles/base-home.port.css). @k2b/ui gives the frame, the head, the controls and the tokens. */}
        <Canvas label={props.state.base.name} height="fill">
          <div class="gp-home">
            {/* what is stuck, at most two sentences with a way out: errors before what waits; nothing stuck, no line */}
            <Show when={attention().length > 0}>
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
                        <tbody>
                          <tr class="gp-grp">
                            <th scope="rowgroup" colSpan={5}>
                              <b>{group.name}</b>
                              {number(group.places.length)}
                            </th>
                          </tr>
                          <For each={group.places.map(rowOf)}>
                            {(row) => (
                              <tr>
                                <td class="gp-place">
                                  <span class="gp-mark" style={{ "--c": row.mark.color }}>
                                    <Icon name={row.mark.icon} />
                                  </span>
                                  {/* the name opens the place: its page, or a form to fill out */}
                                  <Show
                                    when={row.place.href}
                                    fallback={
                                      <button type="button" class="gp-open" onClick={() => frame.nav.fillOut(row.place.id)}>
                                        {row.place.name}
                                      </button>
                                    }
                                  >
                                    {(href) => (
                                      <a class="gp-open" href={href()}>
                                        {row.place.name}
                                      </a>
                                    )}
                                  </Show>
                                  <Show when={row.note}>
                                    <span class="gp-kind">{row.note}</span>
                                  </Show>
                                </td>
                                <td class="gp-num" classList={{ "gp-none": row.entries === undefined }}>
                                  {row.entries ?? "–"}
                                </td>
                                <td class="gp-num" classList={{ "gp-none": !row.added }}>
                                  <Show when={row.added !== undefined} fallback="–">
                                    <span class="gp-new" classList={{ "gp-zero": row.added === 0 }}>
                                      <span class="gp-plus" aria-hidden="true">
                                        +
                                      </span>
                                      {number(row.added ?? 0)}
                                    </span>
                                  </Show>
                                </td>
                                {/* who changed it last, short: a face and a time; the sentences stand beside the table */}
                                <td class="gp-last" classList={{ "gp-none": !row.last }}>
                                  <Show when={row.last}>
                                    {(change) => (
                                      <span class="gp-lst">
                                        <Show
                                          when={change().person}
                                          fallback={
                                            <span class="gp-sys gp-s18" role="img" aria-label={t().system}>
                                              <Icon name="robot" />
                                            </span>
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
                                        <span>{relative(change().updatedAt)}</span>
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
          </div>
        </Canvas>
      </Show>
    </Pane>
  );
}
