import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { swapPage } from "@k2b/ssr/nav";
import { type DateContext, dates } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import { query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import type { NavProps, Person } from "@k2b/ui/v2";
import {
  Avatar,
  Bar,
  Button,
  Canvas,
  Digest,
  Empty,
  Failed,
  Icon,
  Illustration,
  Input,
  Menu,
  Pane,
  Section,
  Tabs,
  Text,
  useToast,
  VirtualTableBody,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { apiClient } from "../../api/client";
import { describeNoteActivityEntry } from "../activity-messages";
import { notebooksAdminMessages } from "../admin-messages";
import { openNotebooksAppSettings } from "./AdminNotebooksAppSettings";
import { deleteNotebook, openPermissionDialog } from "./admin-notebook-actions";

/** Who an access entry or a change names: a person, a group, an account, or everyone signed in. */
export type AdminNotebookPrincipal = {
  kind: "user" | "group" | "service_account" | "authenticated";
  id: string | null;
  name: string;
  avatarHash: string | null;
};

export type AdminNotebookRow = {
  id: string;
  name: string;
  icon: string | null;
  permissionCount: number;
  noteCount: number;
  /** When anything last happened in the notebook; unknown before the activity log reaches back. */
  lastActivityAt: string | null;
  /** The changes of the last 30 days. */
  changes: number;
  /** The first who have access, people first; `permissionCount` says how many there are in all. */
  access: AdminNotebookPrincipal[];
};

/** The open notebook: what the detail beside the list shows. */
export type AdminNotebookDetail = {
  shortId: string;
  name: string;
  icon: string | null;
  description: string | null;
  createdAt: string;
  noteCount: number;
  lastActivityAt: string | null;
  /** The changes on each of the last 30 days, oldest first; the last is today. */
  changesPerDay: number[];
  /** Who has access and how, up to the first 50; `accessTotal` says how many there are in all. */
  access: { principal: AdminNotebookPrincipal; permission: string }[];
  accessTotal: number;
  /** The viewer may read the history: it names notes, so it needs their own access to the notebook. */
  historyVisible: boolean;
  /** Who changed it in the last 30 days, most changes first. */
  writers: (AdminNotebookPrincipal & { changes: number; lastAt: string })[];
  /** What happened last, newest first. */
  history: { id: string; actor: AdminNotebookPrincipal; action: string; noteTitle: string | null; at: string }[];
};

/** The figures over every notebook the search matches, not only the page: the counts of the views. */
export type AdminNotebooksSummary = {
  total: number;
  /** Notebooks nobody can reach. */
  orphaned: number;
  /** Notebooks with any change in the last 30 days; the others are the quiet view. */
  active: number;
};

/** A view of the list beside all notebooks: those nobody can reach, those without a change for 30 days. */
export type AdminNotebooksView = "noaccess" | "quiet";

export type AdminNotebooksScreenProps = {
  nav: NavProps;
  /** The Notebooks colour: the notebooks belong to Notebooks, so their signs carry it. */
  color?: string;
  initial: { page: number; total: number; items: AdminNotebookRow[]; hasMore: boolean };
  search: string;
  /** The view of the list (`?view=`); all notebooks without one. */
  view?: AdminNotebooksView;
  summary: AdminNotebooksSummary;
  /** The notebook the address opens (`?open=`), beside the list. */
  detail?: AdminNotebookDetail;
  dateConfig: DateContext;
  /** The moment the server read the activity, the base of every relative time. */
  now: string;
};

/** A notebook's sign: its own icon, or the notebooks' one. */
const notebookSign = (icon: string | null) => (icon ?? "ti ti-notebook").replace(/^ti ti-/, "");

/** The address of the notebooks with the view, the search, the page and the open notebook; reload and back keep all. */
const pageHref = (view: AdminNotebooksView | undefined, search: string, page: number, open?: string) => {
  const params = new URLSearchParams();
  if (view) params.set("view", view);
  if (search) params.set("search", search);
  if (page > 1) params.set("page", String(page));
  if (open) params.set("open", open);
  const query = params.toString();
  return `/admin/notebooks${query ? `?${query}` : ""}`;
};

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const DAY = 86_400_000;

/**
 * The notebooks of the installation for administrators, on v2.
 *
 * Screen brief (notebooks-v2-mockup, screen 5): an administrator checks which notebooks are in use, which nobody can
 * reach, and what can be cleaned up. The exceptions are views in the head with their counts: all notebooks, those
 * nobody can reach, those without a change for 30 days. Per notebook a row shows who has access, its notes, its
 * changes of 30 days and its last change. A notebook opens beside the list under its tinted head: its facts, who has
 * access, who writes in it and what happened, with its deeds (access, delete). No figure above the list.
 *
 * Ported from the approved mockup (MOCKUP-PORT standard, 29.11.): the list and the open notebook are the mockup's markup
 * inside a Canvas, styled by styles/admin.port.css; @k2b/ui gives the frame and the behaviour.
 */
export default function AdminNotebooksScreen(props: AdminNotebooksScreenProps) {
  const locale = useLocale();
  const t = () => notebooksAdminMessages.resolve([locale()]).t;
  const toast = useToast();
  const when = (iso: string) => dates.formatDateTimeRelative(iso, { ...props.dateConfig, base: props.now });
  /** A count in the digits and separators of the language, such as 12.480. */
  const count = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const quiet = () => props.summary.total - props.summary.active;
  /** No change for longer than the window: the last change says so in the waiting tone. */
  const stale = (iso: string | null) => iso !== null && Date.parse(props.now) - Date.parse(iso) > 30 * DAY;
  /** The last change, relative to the moment the server read it; unknown where the activity log does not reach back. */
  const lastChange = (iso: string | null) =>
    iso === null ? <Text muted>{t().unknown}</Text> : stale(iso) ? <Text tone="warn">{when(iso)}</Text> : when(iso);
  /** The last change and, when it was in the last 30 days, who made it: the writer whose last change is the latest. */
  const lastChangeBy = (detail: AdminNotebookDetail) => {
    const writer = detail.writers.reduce<(typeof detail.writers)[number] | undefined>(
      (latest, one) => (!latest || Date.parse(one.lastAt) > Date.parse(latest.lastAt) ? one : latest),
      undefined,
    );
    const at = detail.lastActivityAt;
    return writer && at && !stale(at) ? `${when(at)} · ${face(writer).name}` : lastChange(at);
  };
  /** A principal as a face: a person with their picture, a group or an account with its initials. */
  const face = (principal: AdminNotebookPrincipal): Person => ({
    name: principal.kind === "authenticated" ? t().everyone : principal.name,
    image:
      principal.kind === "user" && principal.id && principal.avatarHash
        ? `/api/accounts/users/${encodeURIComponent(principal.id)}/avatar?rev=${encodeURIComponent(principal.avatarHash)}`
        : undefined,
  });
  const kindWord = (kind: AdminNotebookPrincipal["kind"]) =>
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
  const editAccess = (notebook: { shortId: string; name: string }) =>
    openPermissionDialog({ notebookId: notebook.shortId, notebookName: notebook.name }, locale(), leaving.signal).catch(() => {
      // a failure says so in fixed words; a load the leaving page cut short says nothing
      if (leaving.signal.aborted) return;
      toast(t().loadPermissionsFailed, { status: "bad" });
    });
  const content = () => (
    <AdminWorkspace
      nav={props.nav}
      head={
        <Bar
          // the admin bar names the page (and the shell's title on the phone); the head holds the views and the deeds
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
            <>
              {/* k2b-ui gap: a head search that also works before the island runs (Input send, #4279); a desktop head
                  search folded to its symbol (#4255) */}
              <Input
                type="search"
                icon="search"
                label={t().searchLabel}
                placeholder={t().searchPlaceholder}
                value={props.search}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || isComposingKey(event)) return;
                  event.preventDefault();
                  void swapPage(pageHref(props.view, (event.currentTarget as HTMLInputElement).value.trim(), 1));
                }}
              />
              {/* k2b-ui gap: Setting – the app's settings open in the v1 panel dialog until v2 has Setting (#4223) */}
              <Button icon="settings" keep onClick={() => void openNotebooksAppSettings()}>
                {t().settings}
              </Button>
            </>
          }
        />
      }
    >
      <Pane.Split>
        {/* The list and the open notebook are ported from the approved mockup (cloud-dev/notebooks-v2-mockup v1,
            screen 5; styles in styles/admin.port.css). @k2b/ui gives the frame, the head, the menu, the buttons, the
            marks and the faces; the markup and its look are the mockup's. */}
        <Pane label={t().notebooks} width={props.detail ? { min: 520, default: 760 } : undefined} scrollKey="admin-notebooks">
          <Show
            when={rows().length > 0}
            fallback={
              <Empty
                // a view of notebooks to look after that holds none is finished work
                illustration={<Illustration name={props.search ? "search" : props.view ? "done" : "folder"} />}
                title={
                  props.search
                    ? t().noHitsTitle({ search: props.search })
                    : props.view === "noaccess"
                      ? t().noneWithoutAccessTitle
                      : props.view === "quiet"
                        ? t().noneQuietTitle
                        : t().noNotebooksTitle
                }
                text={
                  props.search
                    ? t().searchOffer
                    : props.view === "noaccess"
                      ? t().noneWithoutAccess
                      : props.view === "quiet"
                        ? t().noneQuiet
                        : t().noNotebooks
                }
                inlineAction={props.search ? { label: t().resetSearch, href: pageHref(props.view, "", 1) } : undefined}
              />
            }
          >
            <Canvas label={t().notebookRecords} height="fill">
              <div class="nb-admin" style={{ "--nb-c": props.color ?? "var(--k2-app)" }}>
                <table class="nb-ad-tbl" aria-rowcount={props.initial.total + 1} aria-label={t().notebookRecords}>
                  <thead>
                    <tr class="nb-ad-th">
                      <th scope="col">{t().notebook}</th>
                      <th scope="col">{t().access}</th>
                      <th scope="col" class="nb-ad-num">
                        {t().notes}
                      </th>
                      <th scope="col" class="nb-ad-num">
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
                    initialKey={props.detail?.shortId}
                    row={(row) => (
                      <tr class="nb-ad-row" classList={{ "nb-ad-sel": row().id === props.detail?.shortId }}>
                        <td class="nb-ad-name">
                          <span class="nb-ad-mark" aria-hidden="true">
                            <Icon name={notebookSign(row().icon)} />
                          </span>
                          {/* the name opens the notebook; its press area is the whole row */}
                          <a
                            class="nb-ad-open"
                            href={pageHref(props.view, props.search, row().page, row().id)}
                            aria-current={row().id === props.detail?.shortId ? "true" : undefined}
                          >
                            {row().name}
                          </a>
                          {/* the phone's second line: notes, who has access, the last change */}
                          <span class="nb-ad-pmeta">
                            {row().permissionCount === 0 ? (
                              <span class="nb-ad-bad">{t().nobodyHasAccess}</span>
                            ) : (
                              `${t().noteCount({ count: row().noteCount })} · ${t().withAccess({ count: row().permissionCount })}`
                            )}
                            {" · "}
                            {lastChange(row().lastActivityAt)}
                          </span>
                        </td>
                        <td class="nb-ad-access">
                          {row().permissionCount === 0 ? (
                            <span class="nb-ad-nobody">
                              <span class="nb-ad-dot" aria-hidden="true" />
                              {t().nobody}
                            </span>
                          ) : (
                            <>
                              {/* the mockup's stack: the first faces the server sends, overlapping, and one "+n" after them for the rest */}
                              <span class="nb-ad-stack" role="img" aria-label={t().withAccess({ count: row().permissionCount })}>
                                <For each={row().access}>{(principal) => <Avatar {...face(principal)} decorative />}</For>
                              </span>
                              <Show when={row().permissionCount > row().access.length}>
                                <span class="nb-ad-more">{`+${count(row().permissionCount - row().access.length)}`}</span>
                              </Show>
                            </>
                          )}
                        </td>
                        <td class="nb-ad-num">{count(row().noteCount)}</td>
                        <td class="nb-ad-num">{count(row().changes)}</td>
                        <td class="nb-ad-when">{lastChange(row().lastActivityAt)}</td>
                      </tr>
                    )}
                  />
                </table>
                <Show when={pages.error()}>
                  <Failed text={t().moreFailed} onRetry={() => void pages.loadMore()} />
                </Show>
              </div>
            </Canvas>
          </Show>
        </Pane>
        <Show when={props.detail}>
          {(detail) => (
            <Pane
              detail
              label={detail().name}
              // one way back: the head's × closes the notebook and returns to the list, also on the phone (no back row)
            >
              <Canvas label={detail().name} height="fill">
                <div class="nb-admin nb-ad-detail" style={{ "--nb-c": props.color ?? "var(--k2-app)" }}>
                  {/* the open notebook's tinted head: its sign, its name, one line about it, its deeds */}
                  <div class="nb-ad-phead">
                    <span class="nb-ad-mark nb-ad-m32" aria-hidden="true">
                      <Icon name={notebookSign(detail().icon)} />
                    </span>
                    <div class="nb-ad-ptitle">
                      <h2>{detail().name}</h2>
                      <Show when={detail().description}>{(description) => <p>{description()}</p>}</Show>
                    </div>
                    <span class="nb-ad-pacts">
                      <Menu
                        label={t().actionsFor({ name: detail().name })}
                        items={[
                          {
                            label: t().delete,
                            icon: "trash",
                            danger: true,
                            // the menu closes before the question; the question and the toast say the rest
                            onClick: () =>
                              void deleteNotebook({ notebookId: detail().shortId, notebookName: detail().name }, locale(), toast),
                          },
                        ]}
                      />
                      <Button variant="ghost" icon="x" label={t().close} href={listHref()} />
                    </span>
                  </div>
                  <div class="nb-ad-pbody">
                    {/* a problem stands right under the head */}
                    <Show when={detail().accessTotal === 0}>
                      <div class="nb-ad-alert" role="alert">
                        <div>
                          <b>{t().nobodyHasAccess}</b>
                          <p>{t().nobodyHasAccessText}</p>
                        </div>
                        <Button icon="shield" onClick={() => editAccess(detail())}>
                          {t().permissions}
                        </Button>
                      </div>
                    </Show>
                    <section class="nb-ad-sec">
                      <dl class="nb-ad-fl">
                        <dt>{t().notes}</dt>
                        <dd>{`${count(detail().noteCount)} · ${t().createdOn({ date: dates.formatDate(detail().createdAt, props.dateConfig) })}`}</dd>
                        <dt>{t().changesLabel}</dt>
                        <dd>{t().changesValue({ total: sum(detail().changesPerDay), today: detail().changesPerDay.at(-1) ?? 0 })}</dd>
                        <dt>{t().lastChange}</dt>
                        <dd>{lastChangeBy(detail())}</dd>
                      </dl>
                    </section>
                    {/* at nobody the problem above says it and offers the way to give access */}
                    <Show when={detail().accessTotal > 0}>
                      <section class="nb-ad-sec" aria-labelledby="nb-ad-access">
                        <h3 id="nb-ad-access">
                          {t().access}
                          <em>{count(detail().accessTotal)}</em>
                          <span class="nb-ad-hact">
                            <Button icon="shield" onClick={() => editAccess(detail())}>
                              {t().permissions}
                            </Button>
                          </span>
                        </h3>
                        <ul class="nb-ad-rows">
                          <For each={detail().access}>
                            {(entry) => (
                              <li class="nb-ad-lrow">
                                {entry.principal.kind === "user" ? (
                                  <Avatar {...face(entry.principal)} decorative />
                                ) : (
                                  <span class="nb-ad-mark nb-ad-m22" aria-hidden="true">
                                    <Icon name={entry.principal.kind === "service_account" ? "robot" : "users"} />
                                  </span>
                                )}
                                <span class="nb-ad-lname">{face(entry.principal).name}</span>
                                <span class="nb-ad-lmeta">{`${kindWord(entry.principal.kind)} · ${permissionWord(entry.permission)}`}</span>
                              </li>
                            )}
                          </For>
                        </ul>
                      </section>
                    </Show>
                    {/* no writer in 30 days: the changes above say 0 */}
                    <Show when={detail().writers.length > 0}>
                      <section class="nb-ad-sec" aria-labelledby="nb-ad-writers">
                        <h3 id="nb-ad-writers">
                          {t().writers}
                          <em>{count(detail().writers.length)}</em>
                        </h3>
                        <ul class="nb-ad-rows">
                          <For each={detail().writers}>
                            {(writer) => (
                              <li class="nb-ad-lrow">
                                <Avatar {...face(writer)} decorative />
                                <span class="nb-ad-lname">{writer.name}</span>
                                <span class="nb-ad-lmeta">{`${t().writerChanges({ count: writer.changes })} · ${when(writer.lastAt)}`}</span>
                              </li>
                            )}
                          </For>
                        </ul>
                      </section>
                    </Show>
                  </div>
                  <Section level={3} title={t().history}>
                    <Show
                      when={detail().history.length > 0}
                      fallback={
                        <Empty
                          illustration={<Illustration name={detail().historyVisible ? "welcome" : "lock"} />}
                          title={detail().historyVisible ? t().noHistoryTitle : t().historyMembersOnlyTitle}
                          titleLevel={4}
                          text={detail().historyVisible ? t().noHistory : t().historyMembersOnly}
                        />
                      }
                    >
                      <Digest
                        timeline
                        label={t().history}
                        activity={detail().history.map((entry) => {
                          const person = face(entry.actor);
                          return {
                            id: entry.id,
                            person,
                            actor: person.name,
                            text: (
                              <>
                                {describeNoteActivityEntry(entry.action, locale())}
                                <Show when={entry.noteTitle}>
                                  {" "}
                                  · <strong>{entry.noteTitle}</strong>
                                </Show>
                              </>
                            ),
                            at: entry.at,
                            time: when(entry.at),
                          };
                        })}
                      />
                    </Show>
                  </Section>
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
          <Pane label={t().notebooks}>
            <Failed
              illustration={<Illustration name="lock" />}
              title={t().accessLostTitle}
              text={t().accessLost}
              retryLabel={t().tryAgain}
              onRetry={() => void swapPage(location.href)}
            />
          </Pane>
        </AdminWorkspace>
      }
    >
      {content()}
    </Show>
  );
}
