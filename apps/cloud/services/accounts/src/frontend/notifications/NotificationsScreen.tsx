import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  type Column,
  Failed,
  FilterBar,
  Illustration,
  Inline,
  Mark,
  Notice,
  Pane,
  Progress,
  StatusRow,
  Table,
  Text,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import { apiClient } from "@/api/client";
import AccountsNav from "../AccountsNav";
import ActivityTabs from "../activity/ActivityTabs";
import { BATCH_PATH, kindHref } from "../activity/kind";
import { createActivityList } from "../activity/list";
import { usePageSwap } from "../lib/page-swap";
import { useListMessages } from "../list-messages";
import { useAccountsMessages } from "../messages";
import { BATCH_MARK, type BatchStatus, batchChip } from "./chips";
import { useNotificationMessages } from "./messages";
import NewBatchPane from "./NewBatchPane";
import { BATCHES_PER_PAGE, type BatchesState, batchesHref, batchesQuery, batchStatusLabel, NOTIFICATIONS_PAGE_MAX } from "./query";
import { batchRow } from "./rows";

/** One batch as the list shows it; the first and later pages share the same formatting. */
export type BatchRow = {
  id: string;
  subject: string;
  /** The last error, or what kind of batch it is. */
  note: string;
  status: BatchStatus;
  recipients: string;
  sent: string;
  /** Delivered so far and deliverable in all, for the delivery bar. */
  sentCount: number;
  deliverableCount: number;
  deliverable: string;
  errors: string;
  hasErrors: boolean;
  created: string;
};

export type NotificationsScreenProps = {
  state: BatchesState;
  page: number;
  timeZone: string;
  total: number;
  /** The batches of this page; null when they could not be read. */
  rows: BatchRow[] | null;
  /** Whether the form for a new batch stands beside the list (`?new=1`). */
  creating: boolean;
  ignored: string | null;
  pendingRequests: number;
};

/**
 * The notification batches on v2, the kind "Benachrichtigungen" of the activity page: the status as a statement, one row per batch that opens it, and "New notification"
 * as the one primary, which opens the form beside the list. The address holds the filter, the page and the open form.
 */
export default function NotificationsScreen(props: NotificationsScreenProps) {
  const locale = useLocale();
  const t = useAccountsMessages();
  const words = useNotificationMessages();
  const list = useListMessages();
  const { openPage } = usePageSwap();
  const query = createMemo(() => batchesQuery(locale()));
  const [state, setState] = createSignal<BatchesState>(props.state);
  const [ignored, setIgnored] = createSignal(props.ignored);
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const changed = () => state().filters.status !== undefined;
  const listHref = kindHref("notifications");
  const href = (extra: { page?: number; creating?: boolean } = {}) =>
    batchesHref(query(), state(), { page: extra.page ?? props.page, creating: extra.creating ?? props.creating });

  const source = batchesHref(query(), props.state, { page: props.page });
  const batches = createActivityList({
    source,
    page: props.page,
    size: BATCHES_PER_PAGE,
    maxPage: NOTIFICATIONS_PAGE_MAX,
    total: props.total,
    rows: props.rows,
    key: (row) => row.id,
    load: async (page, signal) => {
      const response = await apiClient.notifications.batches.$get(
        {
          query: { page: String(page), per_page: String(BATCHES_PER_PAGE), status: props.state.filters.status },
        },
        { init: { signal } },
      );
      if (!response.ok) {
        if ([401, 403].includes(response.status)) return null;
        throw new Error(words().loadFailed);
      }
      const { batches, pagination } = await response.json();
      const format = { locale: locale(), timeZone: props.timeZone, t: t() };
      return { rows: batches.map((entry) => batchRow(entry, format)), pagination };
    },
  });
  // Only an accepted page swap should update the address.
  const change = (next: BatchesState) => {
    setState(next);
    void openPage(batchesHref(query(), next, { page: 1, creating: props.creating }), { replace: true });
  };
  const newHref = () => href({ page: 1, creating: true });
  const newNotification = () => (props.creating ? undefined : { label: t().newNotification, icon: "plus", href: newHref() });
  /**
   * What needs a look: batches that run, and batches with errors, each a quick filter at the end of the filter row. The
   * numbers appear only when all matching batches have loaded.
   */
  const attention = () => {
    const rows = props.page === 1 && !batches.paging.hasMore() ? batches.rows() : null;
    const count = (statuses: readonly BatchStatus[]) => rows?.filter((row) => statuses.includes(row.status)).length;
    const chip = (value: BatchStatus, status: "warn" | "bad", statuses: readonly BatchStatus[], label: string) => {
      const n = count(statuses);
      const next = query().set(query().reset(), "status", value);
      if (n === 0 || !next) return [];
      return [{ value, status, label: n === undefined ? label : `${number(n)} ${label}`, href: batchesHref(query(), next) }];
    };
    return [
      ...chip("running", "warn", ["running", "ready"], words().runningNow),
      ...chip("completed_with_errors", "bad", ["completed_with_errors", "failed"], words().withErrorsNow),
    ];
  };

  return (
    <Workspace
      // the head keeps the kinds as tabs; the main action stands at the sidebar's top (while the form is open, it
      // stands for the deed; on the phone it is the page and keeps its own buttons)
      sidebar={<AccountsNav active="activity" pendingRequests={props.pendingRequests} primary={newNotification()} />}
      detail={props.creating ? 400 : undefined}
      head={<Bar start={<ActivityTabs kind="notifications" count={batches.rows() ? batches.total() : undefined} />} />}
      primary={newNotification()}
    >
      <Pane.Split>
        <Pane
          label={t().notifications}
          scrollKey="accounts-notifications"
          status={
            <>
              <StatusRow
                lead={batches.rows() ? words().batches({ count: number(batches.total()) }) : words().loadFailed}
                filters={
                  <For each={attention()}>
                    {(chip) => (
                      <Button
                        variant="ghost"
                        icon={chip.status === "bad" ? "alert-circle" : "clock"}
                        href={chip.href}
                        pressed={state().filters.status === chip.value}
                      >
                        {chip.label}
                      </Button>
                    )}
                  </For>
                }
              />
              <FilterBar
                history="manual"
                query={query()}
                state={state()}
                onChange={change}
                icons={{ status: "circle-check" }}
                sheetResults={words().batches({ count: number(batches.total()) })}
                resultsState={!batches.rows() ? "error" : undefined}
              />
            </>
          }
          above={
            <>
              <Show when={ignored()}>
                {(text) => (
                  <Notice tone="warn" title={list().ignoredParts} actions={[{ label: list().hide, onClick: () => setIgnored(null) }]}>
                    {text()}
                  </Notice>
                )}
              </Show>
              <Show when={props.page > 1}>
                <Bar
                  start={
                    <Button icon="arrow-up" href={href({ page: 1 })}>
                      {list().fromStart}
                    </Button>
                  }
                />
              </Show>
            </>
          }
        >
          <Show
            when={batches.rows()}
            fallback={
              <Failed
                illustration={<Illustration name="error" />}
                text={words().loadFailed}
                onRetry={() => void batches.paging.refresh()}
              />
            }
          >
            {(rows) => (
              <Table
                label={t().notifications}
                rows={rows()}
                virtual={{ restoreKey: source, lines: 2 }}
                paging={batches.paging}
                loadingShape={{ lead: "avatar" }}
                rowKey={(row) => row.id}
                sticky
                open={(row) => ({ href: `${BATCH_PATH}/${row.id}` })}
                empty={
                  changed()
                    ? {
                        illustration: <Illustration name="filter" />,
                        text: words().noMatches,
                        inlineAction: {
                          label: list().resetFilters,
                          href: listHref,
                          onNavigate: ({ href }) => openPage(href, { replace: true }),
                        },
                      }
                    : {
                        illustration: <Illustration name="welcome" />,
                        text: t().noNotificationBatches,
                        inlineAction: { label: t().newNotification, href: newHref() },
                      }
                }
                phone={(row) => ({
                  mark: BATCH_MARK,
                  lines: [row.subject, `${words().sentOf({ sent: row.sent, total: row.deliverable })} · ${row.created}`],
                  marks: batchChip(row.status, batchStatusLabel(t(), row.status)),
                })}
                columns={(
                  [
                    {
                      // k2b-ui gap: a table cell has no lead mark or avatar; the second line does not stand under the text
                      title: t().subject,
                      width: { min: 220, default: 320 },
                      cell: (row) => ({
                        lines: [
                          <Inline>
                            <Mark {...BATCH_MARK} />
                            <Text>{row.subject}</Text>
                          </Inline>,
                          row.note,
                        ],
                      }),
                    },
                    {
                      title: t().status,
                      width: { min: 140, default: 158 },
                      cell: (row) => batchChip(row.status, batchStatusLabel(t(), row.status)),
                    },
                    {
                      title: t().sent,
                      width: { min: 160, default: 168 },
                      // how far the delivery got: sent of the deliverable recipients, as a bar
                      cell: (row) => (
                        <Progress value={row.sentCount} of={row.deliverableCount} label={`${row.sent} / ${row.deliverable}`} />
                      ),
                      drop: true,
                    },
                    {
                      title: t().errors,
                      width: { min: 64, default: 70 },
                      align: "end",
                      cell: (row) => (row.hasErrors ? <Text tone="bad">{row.errors}</Text> : row.errors),
                      drop: true,
                    },
                    { title: t().created, width: { min: 140, default: 170 }, cell: (row) => row.created, drop: true },
                  ] satisfies Column<BatchRow>[]
                )
                  // beside the open form the list keeps what tells the batches apart; the rest is a press away
                  .filter((_, index) => !props.creating || index < 2)}
              />
            )}
          </Show>
        </Pane>
        <Show when={props.creating}>
          <NewBatchPane closeHref={href({ creating: false })} />
        </Show>
      </Pane.Split>
    </Workspace>
  );
}
