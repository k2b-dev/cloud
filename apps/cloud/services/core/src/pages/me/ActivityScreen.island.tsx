import type { ApprovalPage } from "@k2b/cloud/contracts/approvals";
import { historyActorLabel } from "@k2b/cloud/shared/history-actor";
import { swapPage } from "@k2b/ssr/nav";
import {
  Bar,
  Button,
  Canvas,
  Empty,
  Facts,
  FilterBar,
  Illustration,
  Inline,
  Input,
  List,
  Pane,
  RecordHead,
  Row,
  Section,
  SegmentedControl,
  StatusRow,
  Tabs,
  Text,
  useLocale,
} from "@k2b/ui/v2";
import type { ListQueryState } from "@k2b/ui/v2/list-query";
import { createMemo, createSignal, For, Show } from "solid-js";
import AccountHistory, { outcomeChip } from "./AccountHistory";
import AccountWorkspace, { useAccountMessages } from "./AccountWorkspace";
import type { AccountUserView } from "./account-view";
import type { ActivityRow } from "./activity-labels";
import { ACCOUNT_ACTIVITY_PATH, type ActivityKind, activityParams, activityQueryFor } from "./activity-query";
import PendingApprovals from "./PendingApprovals";

type ActivityItem = ActivityRow & { day: string; profile?: boolean };

export type ActivityScreenProps = {
  user: AccountUserView;
  entry?: string;
  find: string;
  /** The address's filter, in the fields of its kind. */
  state: ListQueryState;
  /** What the kind of the address shows: the open approvals, or the entries of a page. */
  content:
    | { kind: "open"; app?: string; approvals: ApprovalPage; all: boolean; rows: ActivityItem[] }
    | {
        kind: Exclude<ActivityKind, "open">;
        rows: ActivityItem[];
        total: number;
        page: number;
        pages: number;
        /** What went wrong in the whole range, counted by the server: failed deliveries, refused and failed attempts. */
        problems: { failed: number; denied: number };
      };
};

/**
 * `/me/activity` on v2: one list of what happened on the account and what waits for the person. The kind is the first
 * filter: open approvals by default, the deliveries of notifications, or the sign-in activity.
 */
export default function ActivityScreen(props: ActivityScreenProps) {
  const t = useAccountMessages();
  const locale = useLocale();
  const [state, setState] = createSignal(props.state);
  const kind = props.content.kind;
  const query = activityQueryFor(t(), kind);
  const entries = () => (props.content.kind === "open" ? null : props.content);
  const open = () => (props.content.kind === "open" ? props.content : null);
  const [handled, setHandled] = createSignal(new Set<string>());
  const waiting = () => Math.max(0, (open()?.approvals.count ?? 0) - handled().size);
  const params = (page = entries()?.page ?? 1) => activityParams(t(), kind, state(), page, open()?.app);
  const address = (params: URLSearchParams) => (params.size ? `${ACCOUNT_ACTIVITY_PATH}?${params}` : ACCOUNT_ACTIVITY_PATH);
  const link = (entry?: string, all = false) => {
    const next = params();
    if (all) next.set("list", "all");
    if (entry) next.set("entry", entry);
    if (!all && props.find) next.set("find", props.find);
    return address(next);
  };
  const via = (row: ActivityRow) => (row.via ? historyActorLabel(row.via, locale()) : undefined);
  const rows = createMemo(() => {
    const word = props.find.trim().toLowerCase();
    return props.content.rows.filter((row) =>
      [row.title, row.source, row.outcome?.label ?? t().outcomeAllowed, row.detail, row.day, row.time, via(row)]
        .join(" ")
        .toLowerCase()
        .includes(word),
    );
  });
  const days = createMemo(() => Array.from(Map.groupBy(rows(), (row) => row.day)));
  // A stale link must never present the next request as if it were the requested one.
  const selected = () => (props.entry ? rows().find((row) => row.id === props.entry) : rows()[0]);
  const approval = () => open()?.approvals.items.find((item) => item.id === selected()?.id);
  const count = () =>
    props.content.kind === "open"
      ? t().openCount({ count: waiting() })
      : props.content.kind === "deliveries"
        ? t().deliveryCount({ count: props.content.total })
        : t().activityCount({ count: props.content.total });
  // The status row stands only for what needs the person: open approvals, or entries that went wrong anywhere in range.
  const needsYou = () => {
    const content = props.content;
    // the approval list names its own open count, so the statement would say it twice
    return content.kind !== "open" && content.problems.failed + content.problems.denied > 0;
  };
  const lead = () => {
    const content = props.content;
    if (content.kind === "open") return "";
    if (content.kind === "deliveries") return t().notDelivered({ count: content.problems.failed });
    // a refusal and a failure are different things: each is said with its own word
    return [
      ...(content.problems.denied > 0 ? [t().deniedAttempts({ count: content.problems.denied })] : []),
      ...(content.problems.failed > 0 ? [t().failedAttempts({ count: content.problems.failed })] : []),
    ].join(" · ");
  };
  const ActivityControls = () => (
    <div class="me-activity-controls" data-port="">
      <SegmentedControl
        compact
        label={t().activityKind}
        value={kind === "open" ? "open" : "history"}
        options={[
          { label: t().historyLabel, value: "history", href: ACCOUNT_ACTIVITY_PATH + "?kind=sign-ins" },
          { label: t().openApprovals, value: "open", href: ACCOUNT_ACTIVITY_PATH },
        ]}
      />
      <Show when={!open()?.all}>
        <div class="me-activity-search">
          <Input
            type="search"
            icon="search"
            name="find"
            label={t().filterActivity}
            placeholder={t().filterActivity}
            value={props.find}
            send={{ action: ACCOUNT_ACTIVITY_PATH, params: params(), clearOnEscape: true }}
          />
        </div>
      </Show>
    </div>
  );
  return (
    <AccountWorkspace
      user={props.user}
      place="activity"
      detail={!open()?.all && !!(selected() || props.entry)}
      waiting={open()?.all ? undefined : waiting()}
    >
      <Show
        when={open()?.all && open()}
        fallback={
          <Pane.Split>
            <Pane
              label={t().activity}
              scrollKey="account-activity"
              head={
                <>
                  <Canvas label={t().activityKind}>
                    <ActivityControls />
                  </Canvas>
                  <Show
                    when={entries()}
                    fallback={
                      <Bar
                        start={
                          <Text type="meta" muted>
                            {count()}
                          </Text>
                        }
                        end={
                          <Button variant="text" href={link(undefined, true)}>
                            {t().allApprovals}
                          </Button>
                        }
                      />
                    }
                  >
                    <Bar
                      start={
                        <Tabs
                          label={t().historyLabel}
                          items={[
                            { label: t().signInActivity, current: kind === "sign-ins", href: ACCOUNT_ACTIVITY_PATH + "?kind=sign-ins" },
                            { label: t().notifications, current: kind === "deliveries", href: ACCOUNT_ACTIVITY_PATH + "?kind=deliveries" },
                          ]}
                        />
                      }
                    />
                    <FilterBar
                      query={query}
                      state={state()}
                      results={count()}
                      icons={{ status: "send", activityDays: "calendar" }}
                      onChange={(next) => {
                        setState(next);
                        void swapPage(address(params(1)), { replace: true, scroll: "preserve" });
                      }}
                    />
                  </Show>
                </>
              }
            >
              <Show when={needsYou()}>
                <StatusRow lead={lead()} />
              </Show>
              <Show when={props.find}>
                <Bar
                  start={
                    <Button variant="text" icon="x" href={address(params())}>
                      {t().all}
                    </Button>
                  }
                />
              </Show>
              <Show
                when={rows().length}
                fallback={
                  <Empty
                    illustration={<Illustration name={props.find ? "filter" : "done"} />}
                    text={
                      props.find
                        ? t().noMatchingActivity
                        : kind === "open"
                          ? t().noneWaiting
                          : kind === "deliveries"
                            ? t().noNotificationDeliveries
                            : t().noActivityInRange
                    }
                  />
                }
              >
                <For each={days()}>
                  {([day, items]) => (
                    <Show
                      when={kind === "open"}
                      fallback={<AccountHistory rows={items} label={day} day={day} current={selected()?.id} href={link} />}
                    >
                      <Section title={day}>
                        <List label={day}>
                          <For each={items}>
                            {(row) => (
                              <Row
                                mark={{ icon: row.icon, color: row.color }}
                                lines={[row.title, [row.source, handled().has(row.id) ? t().doneReview : row.outcome?.label].join(" · ")]}
                                current={row.id === selected()?.id}
                                time={row.time}
                                href={link(row.id)}
                              />
                            )}
                          </For>
                        </List>
                      </Section>
                    </Show>
                  )}
                </For>
              </Show>
              <Show when={entries()}>
                {(list) => (
                  <Show when={list().pages > 1}>
                    <Bar
                      start={<Text type="meta">{t().pageOf({ page: list().page, pages: list().pages })}</Text>}
                      end={
                        <>
                          <Button icon="chevron-left" href={address(params(list().page - 1))} disabled={list().page <= 1}>
                            {t().previous}
                          </Button>
                          <Button href={address(params(list().page + 1))} disabled={list().page >= list().pages} forward>
                            {t().next}
                          </Button>
                        </>
                      }
                    />
                  </Show>
                )}
              </Show>
            </Pane>
            <Show
              when={selected()}
              fallback={
                <Show when={props.entry}>
                  <Pane detail label={t().details} back={{ label: t().activity, href: link() }}>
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
                          app={open()?.app}
                          initial={{ items: [item()], count: 1, nextCursor: null, elsewhere: 0 }}
                          onSettled={(id) => setHandled((previous) => new Set(previous).add(id))}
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
        {(all) => (
          <Pane
            label={t().openApprovals}
            head={
              <Canvas label={t().activityKind}>
                <ActivityControls />
              </Canvas>
            }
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
            <Canvas label={t().openApprovals}>
              <PendingApprovals app={all().app} initial={all().approvals} />
            </Canvas>
          </Pane>
        )}
      </Show>
    </AccountWorkspace>
  );
}
