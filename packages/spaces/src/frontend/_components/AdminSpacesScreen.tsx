import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { navigateTo } from "@k2b/ssr/nav";
import { type DateContext, dates } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import type { NavProps, Person } from "@k2b/ui/v2";
import { Avatar, Bar, Button, Canvas, Input, Mark, Menu, Pane, Tabs, Text, useToast } from "@k2b/ui/v2";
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
  /** When an item of the Space last changed; none for a Space without items. */
  lastChangeAt: string | null;
  /** The first who have access, people first; `permissionCount` says how many there are in all. */
  access: AdminSpacePrincipal[];
};

/** A view of the list beside all Spaces: those nobody can reach. */
export type AdminSpacesView = "noaccess";

export type AdminSpacesScreenProps = {
  nav: NavProps;
  rows: AdminSpaceRow[];
  page: number;
  pages: number;
  search: string;
  view?: AdminSpacesView;
  /** The figures over every Space the search matches, not only the page: the counts of the views. */
  summary: { total: number; orphaned: number };
  dateConfig: DateContext;
  /** The moment the server read the page, the base of every relative time. */
  now: string;
};

/** The address of the Spaces with the view, the search and the page; reload and back keep all. */
const pageHref = (view: AdminSpacesView | undefined, search: string, page: number) => {
  const params = new URLSearchParams();
  if (view) params.set("view", view);
  if (search) params.set("search", search);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return `/admin/spaces${query ? `?${query}` : ""}`;
};

const DAY = 86_400_000;

/**
 * The Spaces of the installation for administrators, on v2.
 *
 * Screen brief: an administrator checks which Spaces are in use, which nobody can reach any more, and what can be
 * cleaned up. The exception is a view in the head with its count (nobody has access, red in the row). Per Space a row
 * shows its colour and name, who has access, its open items and its last change; its menu gives access and delete.
 * No figure above the list.
 *
 * Ported under the MOCKUP-PORT standard from the approved administration list of Notebooks (cloud-dev/notebooks-v2-admin
 * v5, the same screen for another app's containers): the table is that markup inside a Canvas, styled by
 * styles/admin.port.css; @k2b/ui gives the frame, the head, the menu, the buttons, the marks and the faces.
 */
export default function AdminSpacesScreen(props: AdminSpacesScreenProps) {
  const locale = useLocale();
  const t = () => spacesAdminMessages.resolve([locale()]).t;
  const toast = useToast();
  const when = (iso: string) => dates.formatDateTimeRelative(iso, { ...props.dateConfig, base: props.now });
  /** A count in the digits and separators of the language, such as 12.480. */
  const count = (value: number) => new Intl.NumberFormat(locale()).format(value);
  /** No change for longer than 30 days: the last change says so in the waiting tone, as in the Notebooks administration. */
  const lastChange = (iso: string) =>
    Date.parse(props.now) - Date.parse(iso) > 30 * DAY ? <Text tone="warn">{when(iso)}</Text> : when(iso);
  const face = (principal: AdminSpacePrincipal): Person => ({
    name: principal.kind === "authenticated" ? t().everyone : principal.name,
    image:
      principal.kind === "user" && principal.id && principal.avatarHash
        ? `/api/accounts/users/${encodeURIComponent(principal.id)}/avatar?rev=${encodeURIComponent(principal.avatarHash)}`
        : undefined,
  });
  // an access list still loading when the page goes opens no dialog over another page
  const leaving = new AbortController();
  onCleanup(() => leaving.abort());
  const editAccess = (row: AdminSpaceRow) =>
    openSpaceAccess({ spaceId: row.id, spaceName: row.name }, locale(), leaving.signal).catch(() => {
      if (leaving.signal.aborted) return;
      toast(t().loadPermissionsFailed, { status: "bad" });
    });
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
              ]}
            />
          }
          end={
            // k2b-ui gap: a head search that also works before the island runs (Input send, #4279)
            <Input
              type="search"
              icon="search"
              label={t().searchLabel}
              placeholder={t().searchPlaceholder}
              value={props.search}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                navigateTo(pageHref(props.view, (event.currentTarget as HTMLInputElement).value.trim(), 1));
              }}
            />
          }
        />
      }
    >
      <Pane label={t().spaces} scrollKey="admin-spaces">
        <Canvas label={t().spaceRecords} height="fill">
          <div class="sp-admin">
            <Show
              when={props.rows.length > 0}
              fallback={
                <div class="sp-ad-empty">
                  <Mark icon={props.search ? "filter-off" : props.view === "noaccess" ? "shield-check" : "layout-kanban"} />
                  <p>
                    {props.search
                      ? t().noMatching({ search: props.search })
                      : props.view === "noaccess"
                        ? t().noneWithoutAccess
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
              <div class="sp-ad-tbl" role="table" aria-label={t().spaceRecords}>
                <div class="sp-ad-th" role="row">
                  <span role="columnheader">{t().space}</span>
                  <span role="columnheader">{t().access}</span>
                  <span role="columnheader" class="sp-ad-num">
                    {t().openItems}
                  </span>
                  <span role="columnheader">{t().lastChange}</span>
                  <span role="columnheader" class="sp-ad-act">
                    <span class="sp-ad-sr">{t().actions}</span>
                  </span>
                </div>
                <For each={props.rows}>
                  {(row) => (
                    <div class="sp-ad-row" role="row">
                      <span role="cell" class="sp-ad-name">
                        <Mark icon="layout-kanban" color={row.color} />
                        <span class="sp-ad-title">
                          <b>{row.name}</b>
                          <Show when={row.description}>{(description) => <span class="sp-ad-desc">{description()}</span>}</Show>
                        </span>
                        {/* the phone's second line: who has access, the open items, the last change */}
                        <span class="sp-ad-pmeta">
                          {row.permissionCount === 0 ? (
                            <span class="sp-ad-bad">{t().nobody}</span>
                          ) : (
                            t().withAccess({ count: count(row.permissionCount) })
                          )}
                          {` · ${t().openCount({ count: count(row.openItems) })}`}
                          {row.lastChangeAt ? ` · ${when(row.lastChangeAt)}` : ""}
                        </span>
                      </span>
                      <span role="cell" class="sp-ad-access">
                        {row.permissionCount === 0 ? (
                          <span class="sp-ad-nobody">
                            <span class="sp-ad-dot" aria-hidden="true" />
                            {t().nobody}
                          </span>
                        ) : (
                          <>
                            <span class="sp-ad-stack" role="img" aria-label={t().withAccess({ count: count(row.permissionCount) })}>
                              <For each={row.access}>{(principal) => <Avatar {...face(principal)} decorative />}</For>
                            </span>
                            <Show when={row.permissionCount > row.access.length}>
                              <span class="sp-ad-more">{`+${count(row.permissionCount - row.access.length)}`}</span>
                            </Show>
                          </>
                        )}
                      </span>
                      <span role="cell" class="sp-ad-num">
                        {count(row.openItems)}
                      </span>
                      <span role="cell" class="sp-ad-when">
                        {row.lastChangeAt ? lastChange(row.lastChangeAt) : <span class="sp-ad-quiet">{t().noItems}</span>}
                      </span>
                      <span role="cell" class="sp-ad-act">
                        <Menu
                          label={t().actionsFor({ name: row.name })}
                          items={[
                            { label: t().permissions, icon: "shield", onClick: () => editAccess(row) },
                            {
                              label: t().delete,
                              icon: "trash",
                              danger: true,
                              onClick: () => void deleteSpace({ spaceId: row.id, spaceName: row.name }, locale(), toast),
                            },
                          ]}
                        />
                      </span>
                    </div>
                  )}
                </For>
              </div>
              <Show when={props.pages > 1}>
                <div class="sp-ad-pager">
                  <span>{t().pageOf({ page: props.page, pages: props.pages })}</span>
                  <Button icon="chevron-left" href={pageHref(props.view, props.search, props.page - 1)} disabled={props.page <= 1}>
                    {t().previous}
                  </Button>
                  <Button href={pageHref(props.view, props.search, props.page + 1)} disabled={props.page >= props.pages} forward>
                    {t().next}
                  </Button>
                </div>
              </Show>
            </Show>
          </div>
        </Canvas>
      </Pane>
    </AdminWorkspace>
  );
}
