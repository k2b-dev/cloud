import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Canvas,
  type Column,
  Failed,
  FilterBar,
  Illustration,
  Inline,
  Mark,
  Notice,
  Pane,
  Progress,
  Table,
  Text,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import AccountsNav from "../AccountsNav";
import ActivityTabs from "../activity/ActivityTabs";
import { BATCH_PATH, kindHref } from "../activity/kind";
import { usePageSwap } from "../lib/page-swap";
import { useListMessages } from "../list-messages";
import { useAccountsMessages } from "../messages";
import { BATCH_MARK, type BatchStatus, batchChip } from "./chips";
import { useNotificationMessages } from "./messages";
import NewBatchPane from "./NewBatchPane";
import { type BatchesState, batchesHref, batchesQuery, batchStatusLabel } from "./query";

/** One batch as the list shows it; numbers and dates are worded on the server, so both pictures agree. */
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
  pages: number;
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
  const { showChanges, openPage } = usePageSwap();
  const query = createMemo(() => batchesQuery(locale()));
  const [state, setState] = createSignal<BatchesState>(props.state);
  const [ignored, setIgnored] = createSignal(props.ignored);
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const changed = () => state().filters.status !== undefined;
  const listHref = kindHref("notifications");
  const href = (extra: { page?: number; creating?: boolean } = {}) =>
    batchesHref(query(), state(), { page: extra.page ?? props.page, creating: extra.creating ?? props.creating });

  // The arriving page owns the new address. A cancelled request keeps the existing entry.
  const change = (next: BatchesState) => {
    setState(next);
    void openPage(batchesHref(query(), next, { page: 1, creating: props.creating }), { replace: true });
  };
  const newHref = () => href({ page: 1, creating: true });
  const newNotification = () => (props.creating ? undefined : { label: t().newNotification, icon: "plus", href: newHref() });
  /**
   * What needs a look: batches that run, and batches with errors, each a quick filter at the end of the filter row. The
   * numbers count when every batch stands on this page; with more pages the quick filters filter without a number.
   */
  const attention = () => {
    const rows = props.pages === 1 ? (props.rows ?? []) : null;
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
      head={<Bar start={<ActivityTabs kind="notifications" count={props.rows ? props.total : undefined} />} />}
      primary={newNotification()}
    >
      <Pane.Split>
        <Pane label={t().notifications}>
          {/* MOCKUP PORT (accounts-v2-mockup v4, "act"): the filter row with its quick filters, as on the audit log
              (activity/activity.port.css); the batches stay a v2 Table under it. */}
          <Canvas label={t().notifications} height="fill">
            <div class="acp acp-fill" data-scroll-preserve="accounts-notifications">
              <div class="acp-tool">
                <FilterBar
                  history="manual"
                  query={query()}
                  state={state()}
                  onChange={change}
                  icons={{ status: "circle-check" }}
                  results={words().batches({ count: number(props.total) })}
                />
                {/* what needs a look: running batches and batches with errors, each one press away */}
                <span class="acp-quick">
                  <For each={attention()}>
                    {(chip) => (
                      <a
                        class={chip.status === "bad" ? "acp-q acp-bad" : "acp-q acp-warn"}
                        href={chip.href}
                        aria-current={state().filters.status === chip.value ? "true" : undefined}
                      >
                        <span class="acp-dot" aria-hidden="true" />
                        {chip.label}
                      </a>
                    )}
                  </For>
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
              <Show
                when={props.rows}
                fallback={
                  <Failed illustration={<Illustration name="error" />} text={words().loadFailed} onRetry={() => void showChanges()} />
                }
              >
                {(rows) => (
                  <Table
                    label={t().notifications}
                    rows={rows()}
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
                          width: { min: 140, default: 150 },
                          cell: (row) => batchChip(row.status, batchStatusLabel(t(), row.status)),
                        },
                        {
                          title: t().sent,
                          width: { min: 170, default: 200 },
                          // how far the delivery got: sent of the deliverable recipients, as a bar
                          cell: (row) => (
                            <Progress value={row.sentCount} of={row.deliverableCount} label={`${row.sent} / ${row.deliverable}`} />
                          ),
                          drop: true,
                        },
                        {
                          title: t().errors,
                          width: { min: 80, default: 90 },
                          align: "end",
                          cell: (row) => (row.hasErrors ? <Text tone="bad">{row.errors}</Text> : row.errors),
                          drop: true,
                        },
                        { title: t().created, cell: (row) => row.created, drop: true },
                      ] satisfies Column<BatchRow>[]
                    )
                      // beside the open form the list keeps what tells the batches apart; the rest is a press away
                      .filter((_, index) => !props.creating || index < 2)}
                  />
                )}
              </Show>
              <Show when={props.pages > 1}>
                <div class="acp-pager">
                  <span>{list().pageOf({ page: props.page, pages: props.pages })}</span>
                  <Button icon="chevron-left" href={href({ page: props.page - 1 })} disabled={props.page <= 1}>
                    {list().previous}
                  </Button>
                  <Button href={href({ page: props.page + 1 })} disabled={props.page >= props.pages} forward>
                    {list().next}
                  </Button>
                </div>
              </Show>
            </div>
          </Canvas>
        </Pane>
        <Show when={props.creating}>
          <NewBatchPane closeHref={href({ creating: false })} />
        </Show>
      </Pane.Split>
    </Workspace>
  );
}
