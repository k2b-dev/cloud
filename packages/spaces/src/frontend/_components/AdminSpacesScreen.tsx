import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { navigateTo } from "@k2b/ssr/nav";
import { type DateContext, dates } from "@k2b/stdlib";
import type { NavProps, Person } from "@k2b/ui/v2";
import {
  Avatar,
  Bar,
  Button,
  Empty,
  Facts,
  HeadSearch,
  Inline,
  Menu,
  Notice,
  Pane,
  RecordHead,
  Row,
  Section,
  Table,
  Tabs,
  Text,
  useLocale,
  useToast,
} from "@k2b/ui/v2";
import { For, onCleanup, Show } from "solid-js";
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
  rows: AdminSpaceRow[];
  page: number;
  pages: number;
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
  const sign = (row: AdminSpaceRow | AdminSpaceDetail) => ({ icon: "layout-kanban", color: row.color });
  const accessLabel = (row: AdminSpaceRow) =>
    row.permissionCount === 0 ? <Text tone="bad">{t().nobody}</Text> : t().withAccess({ count: count(row.permissionCount) });
  const listHref = () => pageHref(props.view, props.search, props.page);
  // an access list still loading when the page goes opens no dialog over another page
  const leaving = new AbortController();
  onCleanup(() => leaving.abort());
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
  return (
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
                onSearch: (text) => navigateTo(pageHref(props.view, text.trim(), 1)),
              }}
            />
          }
        />
      }
    >
      <Pane.Split>
        <Pane label={t().spaces} width={props.detail ? { min: 520, default: 760 } : undefined} scrollKey="admin-spaces">
          <Show
            when={props.rows.length > 0}
            fallback={
              <Empty
                fill
                icon={
                  props.search
                    ? "filter-off"
                    : props.view === "noaccess"
                      ? "shield-check"
                      : props.view === "quiet"
                        ? "pencil"
                        : "layout-kanban"
                }
                text={
                  props.search
                    ? t().noMatching({ search: props.search })
                    : props.view === "noaccess"
                      ? t().noneWithoutAccess
                      : props.view === "quiet"
                        ? t().noneQuiet
                        : t().noSpaces
                }
                action={props.search ? { label: t().resetSearch, icon: "x", href: pageHref(props.view, "", 1) } : undefined}
              />
            }
          >
            <Table
              label={t().spaceRecords}
              rows={props.rows}
              rowKey={(row) => row.id}
              current={props.detail?.id}
              open={(row) => ({ href: pageHref(props.view, props.search, props.page, row.id) })}
              menu={deeds}
              phone={(row) => ({
                mark: sign(row),
                lines: [
                  row.name,
                  <>
                    {accessLabel(row)} · {t().openCount({ count: count(row.openItems) })} · {lastChange(row.lastChangeAt)}
                  </>,
                ],
              })}
              columns={[
                {
                  title: t().space,
                  width: { min: 170, default: 260 },
                  mark: sign,
                  cell: (row) => (row.description ? { lines: [row.name, row.description] } : row.name),
                },
                {
                  title: t().access,
                  width: { min: 100, default: 130 },
                  cell: (row) =>
                    row.access.length ? (
                      <Inline>
                        <Avatar.Stack people={row.access.map(face)} max={3} label={t().withAccess({ count: count(row.permissionCount) })} />
                        <Show when={row.permissionCount > row.access.length}>+{count(row.permissionCount - row.access.length)}</Show>
                      </Inline>
                    ) : (
                      accessLabel(row)
                    ),
                },
                { title: t().openItems, width: { min: 100, default: 130 }, align: "end", cell: (row) => count(row.openItems) },
                { title: t().changes30, width: { min: 120, default: 160 }, align: "end", drop: true, cell: (row) => count(row.changes) },
                { title: t().lastChange, width: { min: 130, default: 160 }, cell: (row) => lastChange(row.lastChangeAt) },
              ]}
            />
            <Show when={props.pages > 1}>
              <Bar
                start={<Inline>{t().pageOf({ page: props.page, pages: props.pages })}</Inline>}
                end={
                  <>
                    <Button icon="chevron-left" href={pageHref(props.view, props.search, props.page - 1)} disabled={props.page <= 1}>
                      {t().previous}
                    </Button>
                    <Button href={pageHref(props.view, props.search, props.page + 1)} disabled={props.page >= props.pages} forward>
                      {t().next}
                    </Button>
                  </>
                }
              />
            </Show>
          </Show>
        </Pane>
        <Show when={props.detail}>
          {(detail) => (
            // one way back: the head's × closes the Space and returns to the list, also on the phone (no back row)
            <Pane
              detail
              label={detail().name}
              head={
                <RecordHead
                  name={detail().name}
                  mark={sign(detail())}
                  meta={detail().description ?? undefined}
                  actions={
                    <>
                      <Menu label={t().actionsFor({ name: detail().name })} items={deeds(detail())} />
                      <Button variant="ghost" icon="x" label={t().close} href={listHref()} />
                    </>
                  }
                />
              }
            >
              <Show when={detail().accessTotal === 0}>
                <Notice
                  title={t().nobodyHasAccess}
                  tone="bad"
                  primary={{ label: t().permissions, icon: "shield", onClick: () => editAccess(detail()) }}
                >
                  {t().nobodyHasAccessText}
                </Notice>
              </Show>
              <Facts
                items={[
                  { label: t().openItems, value: count(detail().openItems) },
                  { label: t().changesLabel, value: t().changesValue({ count: count(detail().changes) }) },
                  { label: t().lastChange, value: lastChangeBy(detail()) },
                  { label: t().created, value: dates.formatDate(detail().createdAt, props.dateConfig) },
                ]}
              />
              <Section
                title={t().access}
                count={detail().accessTotal}
                actions={[{ label: t().permissions, icon: "shield", onClick: () => editAccess(detail()) }]}
              >
                <For each={detail().access} fallback={<Text muted>{t().noAccessEntries}</Text>}>
                  {(entry) => (
                    <Row
                      avatar={entry.principal.kind === "user" ? face(entry.principal) : undefined}
                      icon={entry.principal.kind === "user" ? undefined : entry.principal.kind === "service_account" ? "robot" : "users"}
                      lines={[face(entry.principal).name, [kindWord(entry.principal.kind), permissionWord(entry.permission)].join(" · ")]}
                    />
                  )}
                </For>
              </Section>
              <Section title={t().writers} count={detail().writers.length || undefined}>
                <For each={detail().writers} fallback={<Text muted>{t().noWriters}</Text>}>
                  {(writer) => (
                    <Row
                      avatar={face(writer)}
                      lines={[writer.name, [t().writerChanges({ count: count(writer.changes) }), when(writer.lastAt)].join(" · ")]}
                    />
                  )}
                </For>
              </Section>
            </Pane>
          )}
        </Show>
      </Pane.Split>
    </AdminWorkspace>
  );
}
