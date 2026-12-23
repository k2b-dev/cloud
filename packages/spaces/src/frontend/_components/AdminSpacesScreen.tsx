import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { refreshCurrentPath, swapPage } from "@k2b/ssr/nav";
import { type DateContext, dates } from "@k2b/stdlib";
import { query } from "@k2b/stdlib/solid";
import type { NavProps, Person } from "@k2b/ui/v2";
import {
  Avatar,
  Bar,
  Button,
  Canvas,
  Failed,
  HeadSearch,
  Icon,
  Mark,
  Menu,
  Pane,
  Tabs,
  Text,
  useLocale,
  useToast,
  VirtualTableBody,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { apiClient } from "../../api/client";
import { spacesAdminMessages } from "../admin-messages";
import { deleteSpace, openSpaceAccess } from "./admin-space-actions";

/** Who an access entry names: a person, a group, an account, or everyone signed in. */
export type AdminSpacePrincipal = {
  kind: "user" | "group" | "service_account" | "authenticated";
  id: string | null;
  name: string;
  avatarHash: string | null;
};

export type AdminSpaceRow = {
  /** The Space's public short ID, as the admin API takes it. */
  id: string;
  name: string;
  description: string | null;
  /** The Space's own colour, as a CSS colour; none leaves the mark neutral. */
  color?: string;
  permissionCount: number;
  openItems: number;
  /** The changes of the last 30 days. */
  changes: number;
  /** When anything last happened in the Space; unknown before the activity log reaches back. */
  lastChangeAt: string | null;
  /** The first who have access, people first; `permissionCount` says how many there are in all. */
  access: AdminSpacePrincipal[];
};

/** The open Space: what the detail beside the list shows. */
export type AdminSpaceDetail = {
  id: string;
  name: string;
  description: string | null;
  color?: string;
  createdAt: string;
  openItems: number;
  changes: number;
  lastChangeAt: string | null;
  /** Who has access and how, up to the first 50; `accessTotal` says how many there are in all. */
  access: { principal: AdminSpacePrincipal; permission: string }[];
  accessTotal: number;
  /** Who changed it in the last 30 days, most changes first. */
  writers: (AdminSpacePrincipal & { changes: number; lastAt: string })[];
};

/** A view of the list beside all Spaces: those nobody can reach, those without a change for 30 days. */
export type AdminSpacesView = "noaccess" | "quiet";

export type AdminSpacesScreenProps = {
  nav: NavProps;
  initial: { page: number; total: number; items: AdminSpaceRow[]; hasMore: boolean };
  search: string;
  view?: AdminSpacesView;
  /** The figures over every Space the search matches, not only the page: the counts of the views. */
  summary: { total: number; orphaned: number; active: number };
  /** The Space the address opens (`?open=`), beside the list. */
  detail?: AdminSpaceDetail;
  dateConfig: DateContext;
  /** The moment the server read the page, the base of every relative time. */
  now: string;
};

/** The address of the Spaces with the view, the search, the page and the open Space; reload and back keep all. */
const pageHref = (view: AdminSpacesView | undefined, search: string, page: number, open?: string) => {
  const params = new URLSearchParams();
  if (view) params.set("view", view);
  if (search) params.set("search", search);
  if (page > 1) params.set("page", String(page));
  if (open) params.set("open", open);
  const query = params.toString();
  return `/admin/spaces${query ? `?${query}` : ""}`;
};

const DAY = 86_400_000;

/**
 * The Spaces of the installation for administrators, on v2.
 *
 * Screen brief: an administrator checks which Spaces are in use, which nobody can reach, and what can be cleaned up.
 * The exceptions are views in the head with their counts: all Spaces, those nobody can reach, those without a change
 * for 30 days. Per Space a row shows who has access, its open items, its changes of 30 days and its last change. A
 * Space opens beside the list under its tinted head: its facts, who has access and who writes in it, with its deeds
 * (access, delete). No figure above the list.
 *
 * Ported under the MOCKUP-PORT standard from the approved administration list of Notebooks
 * (cloud-dev/notebooks-v2-mockup v1, screen 5, the same screen for another app's containers): the list and the open
 * Space are that markup inside a Canvas, styled by styles/admin.port.css; @k2b/ui gives the frame, the head, the
 * search, the menu, the buttons, the marks and the faces.
 */
export default function AdminSpacesScreen(props: AdminSpacesScreenProps) {
  const locale = useLocale();
  const t = () => spacesAdminMessages.resolve([locale()]).t;
  const toast = useToast();
  const when = (iso: string) => dates.formatDateTimeRelative(iso, { ...props.dateConfig, base: props.now });
  /** A count in the digits and separators of the language, such as 12.480. */
  const count = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const quiet = () => props.summary.total - props.summary.active;
  /** No change for longer than the window: the last change says so in the waiting tone. */
  const stale = (iso: string | null) => iso !== null && Date.parse(props.now) - Date.parse(iso) > 30 * DAY;
  const lastChange = (iso: string | null) =>
    iso === null ? <Text muted>{t().unknown}</Text> : stale(iso) ? <Text tone="warn">{when(iso)}</Text> : when(iso);
  /** The last change and, when it was in the last 30 days, who made it: the writer whose last change is the latest. */
  const lastChangeBy = (detail: AdminSpaceDetail) => {
    const writer = detail.writers.reduce<(typeof detail.writers)[number] | undefined>(
      (latest, one) => (!latest || Date.parse(one.lastAt) > Date.parse(latest.lastAt) ? one : latest),
      undefined,
    );
    const at = detail.lastChangeAt;
    return writer && at && !stale(at) ? `${when(at)} · ${face(writer).name}` : lastChange(at);
  };
  const face = (principal: AdminSpacePrincipal): Person => ({
    name: principal.kind === "authenticated" ? t().everyone : principal.name,
    image:
      principal.kind === "user" && principal.id && principal.avatarHash
        ? `/api/accounts/users/${encodeURIComponent(principal.id)}/avatar?rev=${encodeURIComponent(principal.avatarHash)}`
        : undefined,
  });
  const kindWord = (kind: AdminSpacePrincipal["kind"]) =>
    ({ user: t().kindUser, group: t().kindGroup, service_account: t().kindAccount, authenticated: t().kindGroup })[kind];
  const permissionWord = (permission: string) =>
    permission === "admin" ? t().permissionAdmin : permission === "write" ? t().permissionWrite : t().permissionRead;
  const listHref = () => pageHref(props.view, props.search, props.initial.page);
  // an access list still loading when the page goes opens no dialog over another page
  const leaving = new AbortController();
  onCleanup(() => leaving.abort());
  // Detail URLs start on their own page. While this island lives, its filters stay fixed.
  const [denied, setDenied] = createSignal(false);
  const read = async (page: number, signal: AbortSignal) => {
    const response = await apiClient.admin.activity.$get(
      {
        query: { page: String(page), search: props.search || undefined, view: props.view },
      },
      { init: { signal } },
    );
    if (!signal.aborted && [401, 403].includes(response.status)) setDenied(true);
    if (!response.ok) throw new Error(t().moreFailed);
    const result = await response.json();
    if (result.page !== page) throw new Error(t().moreFailed);
    return result;
  };
  const pages = query.createInfinite<string, typeof props.initial, number>({
    source: listHref,
    initial: { source: listHref(), pages: [props.initial] },
    getNextCursor: (last) => (last.hasMore ? last.page + 1 : null),
    loadPage: (_, { cursor, abortSignal }) => read(cursor ?? props.initial.page, abortSignal),
  });
  const [before, setBefore] = createSignal<(typeof props.initial)[]>([]);
  const start = () => before()[0]?.page ?? props.initial.page;
  const paging = {
    ...pages,
    hasPrevious: () => start() > 1,
    loadPrevious: async () => {
      const earlier = await read(start() - 1, leaving.signal);
      setBefore((current) => [earlier, ...current]);
    },
  };
  const rows = createMemo(() => {
    const seen = new Set<string>();
    const rows = [];
    for (const page of [...before(), ...pages.pages()]) {
      for (const row of page.items) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        rows.push({ ...row, page: page.page });
      }
    }
    return rows;
  });
  const editAccess = (space: { id: string; name: string }) =>
    openSpaceAccess({ spaceId: space.id, spaceName: space.name }, locale(), leaving.signal).catch(() => {
      if (leaving.signal.aborted) return;
      toast(t().loadPermissionsFailed, { status: "bad" });
    });
  const deeds = (space: { id: string; name: string }) => [
    { label: t().permissions, icon: "shield", onClick: () => editAccess(space) },
    {
      label: t().delete,
      icon: "trash",
      danger: true,
      onClick: () => void deleteSpace({ spaceId: space.id, spaceName: space.name }, locale(), toast),
    },
  ];
  const content = () => (
    <AdminWorkspace
      nav={props.nav}
      head={
        <Bar
          start={
            <Tabs
              label={t().views}
              items={[
                { label: t().viewAll, count: count(props.summary.total), href: pageHref(undefined, props.search, 1), current: !props.view },
                {
                  label: t().viewNoAccess,
                  count: count(props.summary.orphaned),
                  href: pageHref("noaccess", props.search, 1),
                  current: props.view === "noaccess",
                },
                {
                  label: t().viewQuiet,
                  count: count(quiet()),
                  href: pageHref("quiet", props.search, 1),
                  current: props.view === "quiet",
                },
              ]}
            />
          }
          end={
            // folded to its symbol until it has words or the focus; Enter loads the list also without JavaScript
            <HeadSearch
              name="search"
              label={t().searchLabel}
              placeholder={t().searchPlaceholder}
              value={props.search}
              send={{
                action: "/admin/spaces",
                params: props.view ? [["view", props.view]] : [],
                onSearch: (text) => void swapPage(pageHref(props.view, text.trim(), 1), { replace: true }),
              }}
            />
          }
        />
      }
    >
      <Pane.Split>
        <Pane label={t().spaces} width={props.detail ? { min: 520, default: 760 } : undefined} scrollKey="admin-spaces">
          <Canvas label={t().spaceRecords} height="fill">
            <div class="sp-admin">
              <Show
                when={rows().length > 0}
                fallback={
                  <div class="sp-ad-empty">
                    <Mark
                      icon={
                        props.search
                          ? "filter-off"
                          : props.view === "noaccess"
                            ? "shield-check"
                            : props.view === "quiet"
                              ? "pencil"
                              : "layout-kanban"
                      }
                    />
                    <p>
                      {props.search
                        ? t().noMatching({ search: props.search })
                        : props.view === "noaccess"
                          ? t().noneWithoutAccess
                          : props.view === "quiet"
                            ? t().noneQuiet
                            : t().noSpaces}
                    </p>
                    <Show when={props.search}>
                      <Button icon="x" href={pageHref(props.view, "", 1)}>
                        {t().resetSearch}
                      </Button>
                    </Show>
                  </div>
                }
              >
                <table class="sp-ad-tbl" aria-rowcount={props.initial.total + 1} aria-label={t().spaceRecords}>
                  <thead>
                    <tr class="sp-ad-th">
                      <th scope="col">{t().space}</th>
                      <th scope="col">{t().access}</th>
                      <th scope="col" class="sp-ad-num">
                        {t().openItems}
                      </th>
                      <th scope="col" class="sp-ad-num">
                        {t().changes30}
                      </th>
                      <th scope="col">{t().lastChange}</th>
                    </tr>
                  </thead>
                  <VirtualTableBody
                    items={rows()}
                    columns={5}
                    estimate={() => 44}
                    rowKey={(row) => row.id}
                    paging={paging}
                    restoreKey={listHref()}
                    initialKey={props.detail?.id}
                    row={(row) => (
                      <tr class="sp-ad-row" classList={{ "sp-ad-sel": row().id === props.detail?.id }}>
                        <td class="sp-ad-name">
                          <Mark icon="layout-kanban" color={row().color} />
                          <span class="sp-ad-title">
                            {/* the name opens the Space beside the list; its press area is the whole row */}
                            <a
                              class="sp-ad-open"
                              href={pageHref(props.view, props.search, row().page, row().id)}
                              aria-current={row().id === props.detail?.id ? "true" : undefined}
                            >
                              {row().name}
                            </a>
                            <Show when={row().description}>{(description) => <span class="sp-ad-desc">{description()}</span>}</Show>
                          </span>
                          {/* the phone's second line: who has access, the open items, the last change */}
                          <span class="sp-ad-pmeta">
                            {row().permissionCount === 0 ? (
                              <span class="sp-ad-bad">{t().nobody}</span>
                            ) : (
                              t().withAccess({ count: count(row().permissionCount) })
                            )}
                            {` · ${t().openCount({ count: count(row().openItems) })} · `}
                            {lastChange(row().lastChangeAt)}
                          </span>
                        </td>
                        <td class="sp-ad-access">
                          {row().permissionCount === 0 ? (
                            <span class="sp-ad-nobody">
                              <span class="sp-ad-dot" aria-hidden="true" />
                              {t().nobody}
                            </span>
                          ) : (
                            <>
                              <span class="sp-ad-stack" role="img" aria-label={t().withAccess({ count: count(row().permissionCount) })}>
                                <For each={row().access}>{(principal) => <Avatar {...face(principal)} decorative />}</For>
                              </span>
                              <Show when={row().permissionCount > row().access.length}>
                                <span class="sp-ad-more">{`+${count(row().permissionCount - row().access.length)}`}</span>
                              </Show>
                            </>
                          )}
                        </td>
                        <td class="sp-ad-num">{count(row().openItems)}</td>
                        <td class="sp-ad-num">{count(row().changes)}</td>
                        <td class="sp-ad-when">
                          {lastChange(row().lastChangeAt)}
                          {/* the row's deeds show on hover and focus only, above the row's press area */}
                          <span class="sp-ad-act">
                            <Menu label={t().actionsFor({ name: row().name })} items={deeds(row())} />
                          </span>
                        </td>
                      </tr>
                    )}
                  />
                </table>
                <Show when={pages.error()}>
                  <Failed quiet text={t().moreFailed} onRetry={() => void pages.loadMore()} />
                </Show>
              </Show>
            </div>
          </Canvas>
        </Pane>
        <Show when={props.detail}>
          {(detail) => (
            // one way back: the head's × closes the Space and returns to the list, also on the phone (no back row)
            <Pane detail label={detail().name}>
              <Canvas label={detail().name} height="fill">
                <div class="sp-admin sp-ad-detail" style={{ "--sp-c": detail().color ?? "var(--k2-app)" }}>
                  {/* the open Space's tinted head: its sign, its name, one line about it, its deeds */}
                  <div class="sp-ad-phead">
                    <Mark icon="layout-kanban" color={detail().color} />
                    <div class="sp-ad-ptitle">
                      <h2>{detail().name}</h2>
                      <p>{detail().description ?? t().createdOn({ date: dates.formatDate(detail().createdAt, props.dateConfig) })}</p>
                    </div>
                    <span class="sp-ad-pacts">
                      <Menu label={t().actionsFor({ name: detail().name })} items={deeds(detail())} />
                      <Button variant="ghost" icon="x" label={t().close} href={listHref()} />
                    </span>
                  </div>
                  <div class="sp-ad-pbody">
                    {/* a problem stands right under the head */}
                    <Show when={detail().accessTotal === 0}>
                      <div class="sp-ad-alert" role="alert">
                        <div>
                          <b>{t().nobodyHasAccess}</b>
                          <p>{t().nobodyHasAccessText}</p>
                        </div>
                        <Button icon="shield" onClick={() => editAccess(detail())}>
                          {t().permissions}
                        </Button>
                      </div>
                    </Show>
                    <section class="sp-ad-sec">
                      <dl class="sp-ad-fl">
                        <dt>{t().openItems}</dt>
                        <dd>{`${count(detail().openItems)} · ${t().createdOn({ date: dates.formatDate(detail().createdAt, props.dateConfig) })}`}</dd>
                        <dt>{t().changesLabel}</dt>
                        <dd>{t().changesValue({ count: count(detail().changes) })}</dd>
                        <dt>{t().lastChange}</dt>
                        <dd>{lastChangeBy(detail())}</dd>
                      </dl>
                    </section>
                    <section class="sp-ad-sec" aria-labelledby="sp-ad-access">
                      <h3 id="sp-ad-access">
                        {t().access}
                        <em>{count(detail().accessTotal)}</em>
                        <span class="sp-ad-hact">
                          <Button icon="shield" onClick={() => editAccess(detail())}>
                            {t().permissions}
                          </Button>
                        </span>
                      </h3>
                      <Show when={detail().access.length > 0} fallback={<p class="sp-ad-quiet">{t().noAccessEntries}</p>}>
                        <ul class="sp-ad-rows">
                          <For each={detail().access}>
                            {(entry) => (
                              <li class="sp-ad-lrow">
                                {entry.principal.kind === "user" ? (
                                  <Avatar {...face(entry.principal)} decorative />
                                ) : (
                                  <span class="sp-ad-m22" aria-hidden="true">
                                    <Icon name={entry.principal.kind === "service_account" ? "robot" : "users"} />
                                  </span>
                                )}
                                <span class="sp-ad-lname">{face(entry.principal).name}</span>
                                <span class="sp-ad-lmeta">{`${kindWord(entry.principal.kind)} · ${permissionWord(entry.permission)}`}</span>
                              </li>
                            )}
                          </For>
                        </ul>
                      </Show>
                    </section>
                    <section class="sp-ad-sec" aria-labelledby="sp-ad-writers">
                      <h3 id="sp-ad-writers">
                        {t().writers}
                        <Show when={detail().writers.length > 0}>
                          <em>{count(detail().writers.length)}</em>
                        </Show>
                      </h3>
                      <Show when={detail().writers.length > 0} fallback={<p class="sp-ad-quiet">{t().noWriters}</p>}>
                        <ul class="sp-ad-rows">
                          <For each={detail().writers}>
                            {(writer) => (
                              <li class="sp-ad-lrow">
                                <Avatar {...face(writer)} decorative />
                                <span class="sp-ad-lname">{writer.name}</span>
                                <span class="sp-ad-lmeta">{`${t().writerChanges({ count: count(writer.changes) })} · ${when(writer.lastAt)}`}</span>
                              </li>
                            )}
                          </For>
                        </ul>
                      </Show>
                    </section>
                  </div>
                </div>
              </Canvas>
            </Pane>
          )}
        </Show>
      </Pane.Split>
    </AdminWorkspace>
  );
  return (
    <Show
      when={!denied()}
      fallback={
        <AdminWorkspace nav={props.nav}>
          <Pane label={t().spaces}>
            <Failed text={t().accessLost} onRetry={refreshCurrentPath} />
          </Pane>
        </AdminWorkspace>
      }
    >
      {content()}
    </Show>
  );
}
