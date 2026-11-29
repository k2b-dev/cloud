import { useLocale } from "@k2b/ui";
import {
  Avatar,
  Bar,
  Button,
  Canvas,
  Empty,
  Failed,
  FilterBar,
  HeadSearch,
  Icon,
  Mark,
  Notice,
  Pane,
  Popover,
  Workspace,
} from "@k2b/ui/v2";
import type { LookupItem } from "@k2b/ui/v2/list-query";
import { createMemo, createSignal, For, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import AccountsNav from "../AccountsNav";
import ActivityTabs from "../activity/ActivityTabs";
import { withKind } from "../activity/kind";
import { usePageSwap } from "../lib/page-swap";
import { useListMessages } from "../list-messages";
import { useAccountsMessages } from "../messages";
import { entityLookup } from "./entities";
import { useAuditMessages } from "./messages";
import { AUDIT_PAGE_PATH, type AuditState, auditHref, auditQuery } from "./query";
import { type AuditRow, targetMark } from "./rows";

export type AuditScreenProps = {
  state: AuditState;
  page: number;
  pages: number;
  total: number;
  /** The events of this page, worded on the server; null when the log could not be read. */
  rows: AuditRow[] | null;
  /** Names of the identities and the action the address filters by, which the server resolved. */
  names: { actor: LookupItem[]; target: LookupItem[]; serviceAccountId: LookupItem[]; action: LookupItem[] };
  /** Whether automatic app entries show, how many are hidden, and the address that turns them on or off. */
  automatic: { shown: boolean; hidden: number; href: string };
  /** Parameters of the address that did not apply, already worded. */
  ignored: string | null;
  pendingRequests: number;
};

/**
 * The audit log on v2, the kind "Protokoll" of the activity page: the kinds as the head's tabs, the search as the
 * head's symbol, the time range and the other filters as statements under them, one line per event, read as a
 * sentence. Every change shows the log again from the server, which filters it; automatic app entries stay hidden
 * until shown.
 */
export default function AuditScreen(props: AuditScreenProps) {
  const locale = useLocale();
  const t = useAccountsMessages();
  const words = useAuditMessages();
  const list = useListMessages();
  const { showChanges, openPage } = usePageSwap();
  const query = createMemo(() =>
    auditQuery(locale(), {
      actor: entityLookup(["user"]),
      target: entityLookup(["user", "group"]),
      serviceAccount: entityLookup(["service_account"]),
    }),
  );
  const [state, setState] = createSignal<AuditState>(props.state);
  const [ignored, setIgnored] = createSignal(props.ignored);
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const changed = () => query().serialize(state()).toString() !== query().serialize(query().reset()).toString();
  const href = (next: AuditState, page = 1) => auditHref(query(), next, { page });

  /** The bar wrote the address; a new filter starts at page 1, and the server shows the log for it. */
  const change = (next: AuditState) => {
    setState(next);
    const params = new URLSearchParams(location.search);
    if (params.has("page")) {
      params.delete("page");
      history.replaceState(history.state, "", `${location.pathname}${params.size ? `?${params}` : ""}${location.hash}`);
    }
    void showChanges();
  };
  const search = (text: string) => {
    const next = query().set(state(), "q", text.trim());
    if (next) {
      void openPage(href(next));
    }
  };
  /** The log of one actor: a press on an actor's name narrows the log to that person. */
  const byActor = (userId: string) => {
    const next = query().set(state(), "actor", userId);
    return next ? href(next) : undefined;
  };
  /** The address of the log narrowed to one more filter, for the chip that says what needs a look. */
  const narrowed = (key: "outcome", value: "failed") => {
    const next = query().set(state(), key, value);
    return next ? href(next) : undefined;
  };
  /** Events grouped by their day, in the order the server sent them (newest first). */
  const days = createMemo(() => {
    const groups: { day: string; rows: AuditRow[] }[] = [];
    for (const row of props.rows ?? []) {
      const last = groups.at(-1);
      if (last?.day === row.day) last.rows.push(row);
      else groups.push({ day: row.day, rows: [row] });
    }
    return groups;
  });
  /** Where a row leads: the thing that changed, else the log of the person who acted; a system entry leads nowhere. */
  const rowHref = (row: AuditRow) => row.target.href ?? (row.actor.userId ? byActor(row.actor.userId) : undefined);
  const results = () => (props.rows ? words().events({ count: number(props.total) }) : words().loadFailed);

  return (
    <Workspace
      sidebar={<AccountsNav active="activity" pendingRequests={props.pendingRequests} />}
      head={
        <Bar
          start={<ActivityTabs kind="audit" count={props.rows ? props.total : undefined} />}
          end={
            <>
              <HeadSearch
                name="q"
                label={t().searchAudit}
                placeholder={t().searchAudit}
                value={state().search ?? ""}
                // Enter sends `q` with the rest of the address also without JavaScript; the island searches in place
                send={{
                  action: AUDIT_PAGE_PATH,
                  params: withKind("audit", query().serialize({ ...state(), search: undefined })),
                  onSearch: search,
                }}
                onKeyDown={(event) => {
                  if (event.isComposing) return;
                  const input = event.currentTarget as HTMLInputElement;
                  if (event.key === "Escape" && input.value) {
                    input.value = "";
                    search("");
                  }
                }}
              />
            </>
          }
        />
      }
    >
      <Pane label={t().auditLog}>
        {/* MOCKUP PORT (accounts-v2-mockup v4, "act"): the filter row and the log are the mockup's markup, styled by
            activity/activity.port.css; @k2b/ui gives the frame and the behaviour (FilterBar, Popover, Avatar, Mark,
            Notice, Failed, Empty, Button). */}
        <Canvas label={t().auditLog} height="fill">
          <div class="acp acp-fill" data-scroll-preserve="accounts-audit">
            <div class="acp-tool">
              <FilterBar
                query={query()}
                state={state()}
                onChange={change}
                icons={{
                  days: "calendar",
                  outcome: "circle-check",
                  action: "bolt",
                  actor: "user-search",
                  target: "target",
                  serviceAccountId: "user-key",
                  actionGroup: "category",
                  provider: "building",
                  automatic: "robot",
                }}
                names={props.names}
                results={results()}
              />
              {/* what needs a look narrows the log in one press; automatic app entries say that they are hidden */}
              <span class="acp-quick">
                <Show when={narrowed("outcome", "failed")}>
                  {(failed) => (
                    <a class="acp-q acp-bad" href={failed()} aria-current={state().filters.outcome === "failed" ? "true" : undefined}>
                      <span class="acp-dot" aria-hidden="true" />
                      {words().failedOnes}
                    </a>
                  )}
                </Show>
                <Show when={!props.automatic.shown && props.automatic.hidden > 0}>
                  <Popover tip={words().automaticHiddenHint({ count: number(props.automatic.hidden) })}>
                    <a class="acp-q" href={props.automatic.href}>
                      <Icon name="robot" />
                      {words().automaticHidden({ count: number(props.automatic.hidden) })}
                    </a>
                  </Popover>
                </Show>
              </span>
            </div>
            <Show when={ignored()}>
              {(text) => (
                <Notice tone="warn" title={list().ignoredParts} actions={[{ label: list().hide, onClick: () => setIgnored(null) }]}>
                  {text()}
                </Notice>
              )}
            </Show>
            {/* k2b-ui gap: virtualized list (lane MW). Until it lands the server pages the list (at most one page of rows in the DOM). */}
            <Show when={props.rows} fallback={<Failed text={words().loadFailed} onRetry={() => void showChanges()} />}>
              <Show
                when={days().length > 0}
                fallback={
                  changed() || state().search ? (
                    <Empty
                      icon="filter-off"
                      text={words().noMatches}
                      action={{ label: list().resetFilters, icon: "filter-off", href: AUDIT_PAGE_PATH }}
                    />
                  ) : (
                    <Empty icon="clipboard-list" text={t().noAuditEvents} />
                  )
                }
              >
                <For each={days()}>
                  {(group) => (
                    <section aria-label={group.day}>
                      <h3 class="acp-day">
                        {group.day} <em>· {number(group.rows.length)}</em>
                      </h3>
                      {/* one line per event: who, what, to whom, an exception, the reason or code quiet, the time */}
                      <ul class="acp-list">
                        <For each={group.rows}>
                          {(row) => (
                            <li>
                              <Dynamic component={rowHref(row) ? "a" : "div"} class="acp-row" href={rowHref(row)}>
                                <Avatar
                                  decorative
                                  {...(row.actor.userId
                                    ? { name: row.actor.label }
                                    : { name: row.actor.label, initials: "S", color: "#475569" })}
                                />
                                <span class="acp-who">{row.actor.label}</span>
                                <span class="acp-what">{row.action.label}</span>
                                <Show when={row.target.label !== "–"}>
                                  <span class="acp-obj">
                                    <Mark {...targetMark(row.target.type)} />
                                    <span>{row.target.label}</span>
                                  </span>
                                </Show>
                                <Show when={row.outcome !== "allowed"}>
                                  <span class={row.outcome === "denied" ? "acp-state acp-warn" : "acp-state acp-bad"}>
                                    <span class="acp-dot" aria-hidden="true" />
                                    {row.outcome === "denied" ? t().denied : t().failed}
                                  </span>
                                </Show>
                                {/* why it was refused or failed, else the action's code for whoever searches the log by it */}
                                <span class="acp-code">{row.reason ?? row.action.code}</span>
                                <span class="acp-t">{row.time}</span>
                              </Dynamic>
                            </li>
                          )}
                        </For>
                      </ul>
                    </section>
                  )}
                </For>
              </Show>
            </Show>
            <Show when={props.pages > 1}>
              <div class="acp-pager">
                <span>{list().pageOf({ page: props.page, pages: props.pages })}</span>
                <Button icon="chevron-left" href={href(state(), props.page - 1)} disabled={props.page <= 1}>
                  {list().previous}
                </Button>
                <Button href={href(state(), props.page + 1)} disabled={props.page >= props.pages} forward>
                  {list().next}
                </Button>
              </div>
            </Show>
          </div>
        </Canvas>
      </Pane>
    </Workspace>
  );
}
