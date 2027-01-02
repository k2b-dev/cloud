import type { ApprovalPage } from "@k2b/cloud/contracts/approvals";
import { historyAccountName, historyActorLabel } from "@k2b/cloud/shared/history-actor";
import { liveApprovalCount } from "@k2b/cloud/ssr/app-badges";
import { swapPage } from "@k2b/ssr/nav";
import {
  Bar,
  Button,
  Canvas,
  Chip,
  type Column,
  Empty,
  Facts,
  Failed,
  FilterBar,
  Illustration,
  Inline,
  Input,
  List,
  Loading,
  Pane,
  RecordHead,
  Row,
  Section,
  Table,
  Tabs,
  Text,
  useLocale,
} from "@k2b/ui/v2";
import type { ListQueryState } from "@k2b/ui/v2/list-query";
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import { outcomeChip } from "./AccountHistory";
import AccountWorkspace, { useAccountMessages } from "./AccountWorkspace";
import type { ActivityRow } from "./activity-labels";
import { ACCOUNT_ACTIVITY_PATH, type ActivityKind, activityHref, activityParams, activityQueryFor } from "./activity-query";
import PendingApprovals from "./PendingApprovals";

type ActivityItem = ActivityRow & {
  /** The day in the person's time zone (`2026-09-30`), and how the page names it. */
  dayKey: string;
  day: string;
  profile?: boolean;
};
type Problem = "denied" | "failed";

export type ActivityScreenProps = {
  entry?: string;
  find: string;
  /** The address's filter, in the fields of its kind. */
  state: ListQueryState;
  /** How many approvals wait for the person in every app; missing when they could not be counted. */
  waiting?: number;
  /** What the tab of the address shows: the open approvals, the entries of a page, or that they could not be read. */
  content:
    | {
        kind: ActivityKind;
        failed: true;
        rows: [];
        /** What the address asked for beside its filters, so every link of the page keeps it. */
        page: number;
        app?: string;
        all: boolean;
      }
    | { kind: "open"; failed?: undefined; app?: string; approvals: ApprovalPage; all: boolean; rows: ActivityItem[] }
    | {
        kind: Exclude<ActivityKind, "open">;
        failed?: undefined;
        rows: ActivityItem[];
        total: number;
        page: number;
        pages: number;
        /** What went wrong in the whole range, whatever the filter shows: failed deliveries, denied and failed attempts. */
        problems: Record<Problem, number>;
      };
};

const plainAddress = (params: URLSearchParams) => (params.size ? `${ACCOUNT_ACTIVITY_PATH}?${params}` : ACCOUNT_ACTIVITY_PATH);

/** The first entry in sight: a page has its rows twice, as a table and as the phone's list. */
const firstEntry = () =>
  [...document.querySelectorAll<HTMLElement>(`main a[href*="entry="]`)].find((link) => link.getClientRects().length > 0);

/**
 * `/me/activity`: what happened on the account, what it was notified about, and what waits for the person, each in a tab
 * of its own. The address holds the tab, its filters, the page and the open entry; every change of them loads the page.
 */
export default function ActivityScreen(props: ActivityScreenProps) {
  const t = useAccountMessages();
  const locale = useLocale();
  const [state, setState] = createSignal(props.state);
  const [loading, setLoading] = createSignal(false);
  const kind = props.content.kind;
  const query = activityQueryFor(t(), kind);
  const entries = () => (props.content.failed || props.content.kind === "open" ? null : props.content);
  const open = () => (props.content.failed || props.content.kind !== "open" ? null : props.content);
  const [handled, setHandled] = createSignal(new Set<string>());
  const settled = (id: string) => setHandled((previous) => new Set(previous).add(id));
  const left = (count: number) => Math.max(0, count - handled().size);
  /** The number the list of applications shows; until the browser has read it, the page's own count. */
  const waiting = () => liveApprovalCount() ?? (props.waiting === undefined ? undefined : left(props.waiting));
  /** The full list of the approvals, whether or not it could be read. */
  const all = () => props.content.kind === "open" && props.content.all;
  const app = () => (props.content.kind === "open" ? props.content.app : undefined);
  const page = () => (kind !== "open" && "page" in props.content ? props.content.page : 1);
  const params = (wanted = page()) => activityParams(t(), kind, state(), wanted, app());
  // One place per list: opening an entry keeps it, another page, filter or tab starts at the top.
  const scrollKey = `account-activity?${params()}`;
  const link = (options: { entry?: string; all?: boolean; page?: number; find?: string } = {}) => {
    const next = params(options.page);
    if (options.all) next.set("list", "all");
    if (options.entry) next.set("entry", options.entry);
    const find = options.find ?? props.find;
    if (!options.all && find) next.set("find", find);
    return plainAddress(next);
  };
  /**
   * Loads the page at `href` in place. The rows say meanwhile that they load. The new page puts the focus on its
   * heading; `focus` names what the person goes on with instead, unless they went elsewhere while it loaded.
   */
  const go = async (href: string, options: { replace?: boolean; focus?: () => HTMLElement | null | undefined } = {}) => {
    setLoading(true);
    await swapPage(href, options.replace ? { replace: true } : undefined);
    setLoading(false);
    // the phone's list builds its rows only once it shows, a frame after the page arrived
    let target = options.focus?.();
    for (let frame = 0; options.focus && !target && frame < 3; frame += 1) {
      await new Promise(requestAnimationFrame);
      target = options.focus();
    }
    const now = document.activeElement;
    if (!now || now === document.body || now.getAttribute("tabindex") === "-1") target?.focus({ preventScroll: true });
  };
  const change = (next: ListQueryState, focus?: () => HTMLElement | null) => {
    setState(next);
    void go(link({ page: 1 }), { replace: true, focus });
  };
  const via = (row: ActivityRow) => (row.via ? historyActorLabel(row.via, locale()) : undefined);
  const rows = createMemo(() => {
    const word = props.find.trim().toLowerCase();
    const found = props.content.rows.filter((row) =>
      [row.title, row.source, row.outcome?.label ?? t().outcomeAllowed, row.detail, row.day, row.time, via(row)]
        .join(" ")
        .toLowerCase()
        .includes(word),
    );
    // the entries of one day stand together
    return [...Map.groupBy(found, (row) => row.dayKey).values()].flat();
  });
  const days = createMemo(() => Array.from(Map.groupBy(rows(), (row) => row.day)));
  // A stale link must never present the next request as if it were the requested one. The first approval opens by itself
  // on a wide screen; an entry of a table opens when it is pressed, so the table has the whole width until then.
  const selected = () => (props.entry ? rows().find((row) => row.id === props.entry) : kind === "open" ? rows()[0] : undefined);
  const approval = () => open()?.approvals.items.find((item) => item.id === selected()?.id);
  const results = () => {
    const list = entries();
    if (!list) return undefined;
    return kind === "deliveries" ? t().deliveryCount({ count: list.total }) : t().activityCount({ count: list.total });
  };
  // A problem is the value of this tab's filter: the outcome of an entry, or the state of a delivery.
  const field = kind === "deliveries" ? "status" : "outcome";
  const pressed = (problem: Problem) => state().filters[field] === problem;
  // A number that is on stays at zero, so it can be released.
  const problems = () => {
    const counts = entries()?.problems;
    return counts ? (["denied", "failed"] as const).filter((problem) => counts[problem] > 0 || pressed(problem)) : [];
  };
  const press = (problem: Problem) => {
    const next = pressed(problem) ? query.clear(state(), field) : query.set(state(), field, problem);
    if (next) change(next, () => document.querySelector(`[data-problem="${problem}"] button`));
  };
  /** Why the list is empty: the search, the filter, or because nothing happened. */
  const nothing = () => {
    const reset = (href: string, label: string) => ({ label, href, onNavigate: () => go(href, { replace: true }) });
    if (props.find)
      return {
        illustration: "search" as const,
        text: t().noMatchingActivity,
        inlineAction: reset(link({ find: "" }), t().clearActivitySearch),
      };
    if (state().filters[field] !== undefined) {
      return {
        illustration: "filter" as const,
        text: t().noFilteredActivity,
        inlineAction: reset(plainAddress(activityParams(t(), kind, query.clear(state(), field))), t().clearActivityFilter),
      };
    }
    return {
      illustration: "done" as const,
      text: kind === "open" ? t().noneWaiting : kind === "deliveries" ? t().noNotificationDeliveries : t().noActivityInRange,
    };
  };
  const Nothing = () => (
    <Empty illustration={<Illustration name={nothing().illustration} />} text={nothing().text} inlineAction={nothing().inlineAction} />
  );
  /** Trying again loads exactly the address that failed. */
  const Unread = () => (
    <Failed text={t().activityLoadFailed} onRetry={() => void go(`${location.pathname}${location.search}`, { replace: true })} />
  );
  /** What stands in place of the approvals: they load, they could not be read, or there are none. */
  const NoApprovals = () => (
    <Switch fallback={<Nothing />}>
      <Match when={loading()}>
        <Loading rows={3} lines={2} lead="mark" time />
      </Match>
      <Match when={props.content.failed}>
        <Unread />
      </Match>
    </Switch>
  );
  const Search = () => (
    <Input
      type="search"
      icon="search"
      name="find"
      label={t().filterActivity}
      placeholder={t().filterActivity}
      value={props.find}
      send={{ action: ACCOUNT_ACTIVITY_PATH, params: params(), clearOnEscape: true }}
    />
  );
  const ActivityTabs = () => (
    <Bar
      start={
        <Tabs
          label={t().activity}
          items={[
            { label: t().historyLabel, current: kind === "sign-ins", href: activityHref("sign-ins", new URLSearchParams()) },
            { label: t().notifications, current: kind === "deliveries", href: activityHref("deliveries", new URLSearchParams()) },
            {
              label: t().approvals,
              count: waiting() || undefined,
              current: kind === "open",
              href: ACCOUNT_ACTIVITY_PATH,
            },
          ]}
        />
      }
    />
  );
  const statusCell = (row: ActivityItem) => {
    const outcome = row.outcome;
    return outcome?.tone && outcome.tone !== "ok" ? (
      <Chip status={outcome.tone} quiet>
        {outcome.label}
      </Chip>
    ) : (
      <Text muted>{outcome?.label ?? t().outcomeAllowed}</Text>
    );
  };
  /** Where it came from. The person is known, so only a program that acted is named. */
  const origin = (row: ActivityItem) =>
    row.via?.account ? `${row.source} · ${t().viaAccount({ account: historyAccountName(row.via.account, locale()) })}` : row.source;
  const columns = (): Column<ActivityItem>[] => [
    {
      title: t().activityWhat,
      rest: true,
      width: { min: 180, default: 200 },
      mark: (row) => ({ icon: row.icon, color: row.color }),
      cell: (row) => <Text title={row.title}>{row.title}</Text>,
    },
    {
      title: kind === "deliveries" ? t().activityFrom : t().activityWith,
      width: { min: 130, default: 230 },
      cell: (row) => <Text title={origin(row)}>{origin(row)}</Text>,
    },
    { title: t().status, width: { min: 110, default: 136 }, cell: statusCell },
    { title: t().activityTime, width: { fixed: 88 }, align: "end", cell: (row) => <time datetime={row.at}>{row.time}</time> },
  ];
  /** The second line on the phone: where it came from, and its state unless all went well. */
  const phoneLine = (row: ActivityItem) => (row.outcome && !row.outcome.tone ? `${origin(row)} · ${row.outcome.label}` : origin(row));
  const Entries = () => (
    <Show when={!props.content.failed || loading()} fallback={<Unread />}>
      <Show when={rows().length || loading()} fallback={<Nothing />}>
        <Table
          label={kind === "deliveries" ? t().notifications : t().historyLabel}
          rows={rows()}
          loading={loading() ? { rows: rows().length || 3 } : undefined}
          rowKey={(row) => row.id}
          current={selected()?.id}
          open={(row) => ({ href: link({ entry: row.id }) })}
          group={(row) => ({ key: row.dayKey, head: () => row.day })}
          groupsFold={false}
          columns={columns()}
          phone={(row) => ({
            mark: { icon: row.icon, color: row.color },
            lines: [row.title, phoneLine(row)],
            time: <time datetime={row.at}>{row.time}</time>,
            marks: outcomeChip(row),
          })}
        />
        <Show when={entries()}>
          {(list) => (
            <Show when={list().pages > 1}>
              <Bar
                start={<Text type="meta">{t().pageOf({ page: list().page, pages: list().pages })}</Text>}
                end={
                  <>
                    <Button
                      icon="chevron-left"
                      href={link({ page: list().page - 1 })}
                      onNavigate={({ href }) => go(href, { focus: firstEntry })}
                      disabled={list().page <= 1}
                    >
                      {t().previous}
                    </Button>
                    <Button
                      forward
                      href={link({ page: list().page + 1 })}
                      onNavigate={({ href }) => go(href, { focus: firstEntry })}
                      disabled={list().page >= list().pages}
                    >
                      {t().next}
                    </Button>
                  </>
                }
              />
            </Show>
          )}
        </Show>
      </Show>
    </Show>
  );
  const CloseDetails = () => <Button variant="ghost" icon="x" label={t().closeDetails} href={link()} closes />;
  return (
    <AccountWorkspace place="activity" detail={!all() && !props.content.failed && !!(selected() || props.entry)} waiting={waiting()}>
      <Show
        when={all()}
        fallback={
          <Pane.Split>
            <Pane
              label={t().activity}
              scrollKey={scrollKey}
              head={
                <>
                  <ActivityTabs />
                  <Show
                    when={kind !== "open"}
                    fallback={
                      <>
                        <Canvas label={t().filterActivity}>
                          <div class="me-activity-search" data-port="">
                            <Search />
                          </div>
                        </Canvas>
                        <Show when={open()}>
                          {(list) => (
                            <Bar
                              start={
                                <Text type="meta" muted>
                                  {t().openCount({ count: left(list().approvals.count) })}
                                </Text>
                              }
                              end={
                                <Button variant="text" href={link({ all: true })}>
                                  {t().allApprovals}
                                </Button>
                              }
                            />
                          )}
                        </Show>
                      </>
                    }
                  >
                    <Canvas label={t().filterActivity}>
                      <div class="me-activity-tools" data-port="">
                        <div class="me-activity-filters">
                          <FilterBar
                            history="manual"
                            statements="below"
                            search={<Search />}
                            query={query}
                            state={state()}
                            results={results()}
                            resultsState={loading() ? "loading" : props.content.failed ? "error" : undefined}
                            icons={{ status: "send", outcome: "circle-check", activityDays: "calendar" }}
                            onChange={(next) => change(next)}
                          />
                        </div>
                        <Show when={problems().length > 0}>
                          <div class="me-activity-problems">
                            <For each={problems()}>
                              {(problem) => (
                                <span data-problem={problem} data-on={pressed(problem) ? "" : undefined}>
                                  <Chip
                                    status={problem === "denied" ? "warn" : "bad"}
                                    pressed={pressed(problem)}
                                    onClick={() => press(problem)}
                                  >
                                    {problem === "denied"
                                      ? t().deniedAttempts({ count: entries()?.problems.denied ?? 0 })
                                      : t().failedAttempts({ count: entries()?.problems.failed ?? 0 })}
                                  </Chip>
                                </span>
                              )}
                            </For>
                          </div>
                        </Show>
                      </div>
                    </Canvas>
                  </Show>
                </>
              }
            >
              <Show when={kind === "open"} fallback={<Entries />}>
                <Show when={rows().length} fallback={<NoApprovals />}>
                  <For each={days()}>
                    {([day, items]) => (
                      <Section title={day}>
                        <List label={day}>
                          <For each={items}>
                            {(row) => (
                              <Row
                                mark={{ icon: row.icon, color: row.color }}
                                lines={[row.title, [row.source, handled().has(row.id) ? t().doneReview : row.outcome?.label].join(" · ")]}
                                current={row.id === selected()?.id}
                                time={row.time}
                                href={link({ entry: row.id })}
                              />
                            )}
                          </For>
                        </List>
                      </Section>
                    )}
                  </For>
                </Show>
              </Show>
            </Pane>
            <Show
              when={selected()}
              fallback={
                <Show when={props.entry && !props.content.failed}>
                  <Pane
                    detail
                    label={t().details}
                    width={{ min: 360, default: 440 }}
                    back={{ label: t().activity, href: link() }}
                    head={<RecordHead mark={{ icon: "history" }} name={t().details} actions={<CloseDetails />} />}
                  >
                    <Empty illustration={<Illustration name="filter" />} text={t().noLongerAvailable} />
                  </Pane>
                </Show>
              }
            >
              {(row) => (
                <Pane
                  label={t().details}
                  detail
                  detailDefault={!props.entry}
                  width={{ min: 360, default: 440 }}
                  back={{ label: t().activity, href: link() }}
                  head={
                    <RecordHead
                      mark={{ icon: row().icon, color: row().color }}
                      name={row().title}
                      meta={[row().day, row().time].join(" · ")}
                      actions={kind === "open" ? undefined : <CloseDetails />}
                    />
                  }
                >
                  <Show
                    when={approval()}
                    fallback={
                      <Section title={t().details}>
                        <Facts
                          items={[
                            { label: t().status, value: outcomeChip(row()) ?? row().outcome?.label ?? t().outcomeAllowed },
                            { label: t().accountContext, value: row().source },
                            ...(row().detail ? [{ label: t().details, value: row().detail }] : []),
                            ...(row().via ? [{ label: t().madeBy, value: via(row()) }] : []),
                          ]}
                        />
                        <Show when={kind === "deliveries"}>
                          <Text muted type="meta">
                            {t().deliveryMetadataOnly}
                          </Text>
                        </Show>
                        <Inline wrap>
                          <Show when={row().href}>
                            {(href) => (
                              <Button icon="arrow-up-right" href={href()}>
                                {t().openSource}
                              </Button>
                            )}
                          </Show>
                          <Button
                            variant="text"
                            href={kind === "deliveries" ? "/me/notifications" : row().profile ? "/me" : "/me/security"}
                          >
                            {kind === "deliveries" ? t().changeNotifications : row().profile ? t().openProfile : t().checkSignIn}
                          </Button>
                        </Inline>
                      </Section>
                    }
                  >
                    {(item) => (
                      <Canvas label={t().openApprovals}>
                        <PendingApprovals
                          app={app()}
                          initial={{ items: [item()], count: 1, nextCursor: null, elsewhere: 0 }}
                          onSettled={settled}
                        />
                      </Canvas>
                    )}
                  </Show>
                </Pane>
              )}
            </Show>
          </Pane.Split>
        }
      >
        <Pane
          label={t().openApprovals}
          head={<ActivityTabs />}
          status={
            <Bar
              start={
                <Button variant="text" icon="list" href={link()}>
                  {t().activity}
                </Button>
              }
            />
          }
        >
          <Show when={open()} fallback={<NoApprovals />}>
            {(list) => (
              <Canvas label={t().openApprovals}>
                <PendingApprovals app={app()} initial={list().approvals} onSettled={settled} />
              </Canvas>
            )}
          </Show>
        </Pane>
      </Show>
    </AccountWorkspace>
  );
}
