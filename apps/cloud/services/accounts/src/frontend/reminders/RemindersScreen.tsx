import { useLocale } from "@k2b/ui";
import {
  Avatar,
  Bar,
  Button,
  Chip,
  Failed,
  FilterBar,
  Illustration,
  Inline,
  Input,
  Notice,
  Pane,
  StatusRow,
  Table,
  Text,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { usePageSwap } from "@/frontend/lib/page-swap";
import AccountsNav from "../AccountsNav";
import ActivityTabs from "../activity/ActivityTabs";
import { kindHref, withKind } from "../activity/kind";
import { reminderRow } from "../activity/lifecycle-rows";
import { createActivityList } from "../activity/list";
import { useListMessages } from "../list-messages";
import { useAccountsMessages } from "../messages";
import { useReminderMessages } from "./messages";
import { REMINDERS_PAGE_MAX, REMINDERS_PATH, REMINDERS_PER_PAGE, type RemindersState, remindersHref, remindersQuery } from "./query";

export type ReminderRow = {
  id: string;
  /** The person's name, or null when the account was deleted since. */
  name: string | null;
  image?: string;
  status: string;
  /** The expiry the reminder warned of, in the account’s time zone, and how many days before it the reminder went out. */
  target: string;
  days: number;
  attempts: number;
  lastAttempt: string | null;
  error: string | null;
};

export type RemindersScreenProps = {
  state: RemindersState;
  page: number;
  timeZone: string;
  total: number;
  /** The entries of this page; null when they could not be read. */
  rows: ReminderRow[] | null;
  /** Parameters of the address that did not apply, already worded. */
  ignored: string | null;
  pendingRequests: number;
};

const statusTone = (status: string) => (status === "sent" ? "ok" : status === "error" ? "bad" : "warn");

/**
 * The reminder history on v2, the kind "Erinnerungen" of the activity page: the status as a filter statement, the search in the head, one row per reminder with
 * its last error. Every change shows the list again from the server.
 */
export default function RemindersScreen(props: RemindersScreenProps) {
  const locale = useLocale();
  const t = useAccountsMessages();
  const r = useReminderMessages();
  const words = useListMessages();
  const { openPage } = usePageSwap();
  const query = createMemo(() => remindersQuery(locale()));
  const [state, setState] = createSignal<RemindersState>(props.state);
  const [ignored, setIgnored] = createSignal(props.ignored);
  const changed = () => query().serialize(state()).toString() !== query().serialize(query().reset()).toString();
  const name = (row: ReminderRow) => row.name ?? `(${t().deletedUser})`;
  const statusLabel = (status: string) => (status === "pending" ? t().pending : status === "sent" ? t().sent : t().error);
  const chip = (row: ReminderRow) => <Chip status={statusTone(row.status)}>{statusLabel(row.status)}</Chip>;

  const source = remindersHref(query(), props.state, props.page);
  const historyList = createActivityList({
    source,
    page: props.page,
    maxPage: REMINDERS_PAGE_MAX,
    size: REMINDERS_PER_PAGE,
    total: props.total,
    rows: props.rows,
    key: (row) => row.id,
    load: async (page, signal) => {
      const response = await apiClient.audit.reminders.$get(
        {
          query: {
            page: String(page),
            per_page: String(REMINDERS_PER_PAGE),
            search: props.state.search,
            status: props.state.filters.status,
          },
        },
        { init: { signal } },
      );
      if (!response.ok) {
        if ([401, 403].includes(response.status)) return null;
        throw new Error(r().loadFailed);
      }
      const { items, pagination } = await response.json();
      const format = { locale: locale(), timeZone: props.timeZone };
      return { rows: items.map((entry) => reminderRow(entry, format)), pagination };
    },
  });

  // Only an accepted page swap should update the address.
  const change = (next: RemindersState) => {
    setState(next);
    void openPage(remindersHref(query(), next), { replace: true });
  };
  /** Reminders that failed or still wait, as quick filters at the filter row; counted when all matching reminders have loaded. */
  const attention = () =>
    (
      [
        ["error", "bad", t().error],
        ["pending", "warn", t().pending],
      ] as const
    ).flatMap(([value, status, label]) => {
      const n =
        props.page === 1 && !historyList.paging.hasMore() ? historyList.rows()?.filter((row) => row.status === value).length : undefined;
      const next = query().set(query().reset(), "status", value);
      return n === 0 || !next
        ? []
        : [{ value, status, href: remindersHref(query(), next), label: n === undefined ? label : `${n} ${label}` }];
    });
  const search = (text: string) => {
    const next = query().set(state(), "q", text.trim());
    if (next) {
      void openPage(remindersHref(query(), next), { replace: true });
    }
  };

  return (
    <Workspace
      sidebar={<AccountsNav active="activity" pendingRequests={props.pendingRequests} />}
      head={<Bar start={<ActivityTabs kind="reminders" count={historyList.rows() ? historyList.total() : undefined} />} />}
    >
      <Pane
        label={t().reminderHistory}
        scrollKey="accounts-reminders"
        status={
          <>
            <StatusRow
              lead={historyList.rows() ? t().entryCount({ count: historyList.total() }) : r().loadFailed}
              filters={
                <For each={attention()}>
                  {(item) => (
                    <Button
                      variant="ghost"
                      icon={item.status === "bad" ? "alert-circle" : "clock"}
                      href={item.href}
                      pressed={state().filters.status === item.value}
                    >
                      {item.label}
                    </Button>
                  )}
                </For>
              }
            />
            <FilterBar
              history="manual"
              statements="below"
              search={
                <Input
                  type="search"
                  icon="search"
                  name="q"
                  label={r().searchLabel}
                  placeholder={r().searchLabel}
                  value={state().search ?? ""}
                  // Enter sends `q` with the rest of the address also without JavaScript; the island searches in place
                  send={{
                    action: REMINDERS_PATH,
                    params: withKind("reminders", query().serialize({ ...state(), search: undefined })),
                    onSearch: search,
                    clearOnEscape: true,
                  }}
                />
              }
              resultsState={historyList.rows() ? undefined : "error"}
              query={query()}
              state={state()}
              onChange={change}
              icons={{ status: "circle-dot" }}
              sheetResults={t().entryCount({ count: historyList.total() })}
            />
          </>
        }
        above={
          <>
            <Show when={ignored()}>
              {(text) => (
                <Notice tone="warn" title={words().ignoredParts} actions={[{ label: words().hide, onClick: () => setIgnored(null) }]}>
                  {text()}
                </Notice>
              )}
            </Show>
            <Show when={props.page > 1}>
              <Bar
                start={
                  <Button icon="arrow-up" href={remindersHref(query(), state())}>
                    {words().fromStart}
                  </Button>
                }
              />
            </Show>
          </>
        }
      >
        <Show
          when={historyList.rows()}
          fallback={
            <Failed illustration={<Illustration name="error" />} text={r().loadFailed} onRetry={() => void historyList.paging.refresh()} />
          }
        >
          {(rows) => (
            <Table
              label={t().reminderHistory}
              rows={rows()}
              virtual={{ restoreKey: source, lines: 2 }}
              paging={historyList.paging}
              loadingShape={{ lead: "avatar" }}
              rowKey={(row) => row.id}
              sticky
              empty={
                changed() || state().search
                  ? {
                      illustration: <Illustration name="filter" />,
                      text: r().noMatches,
                      inlineAction: {
                        label: words().resetFilters,
                        href: kindHref("reminders"),
                        onNavigate: ({ href }) => openPage(href, { replace: true }),
                      },
                    }
                  : { illustration: <Illustration name="welcome" />, text: t().noReminders }
              }
              phone={(row) => ({
                lines: [name(row), row.error || r().daysBefore({ when: row.target, count: row.days })],
                avatar: { name: name(row), image: row.image },
                marks: chip(row),
              })}
              columns={[
                {
                  title: t().user,
                  width: { min: 180, default: 240 },
                  cell: (row) => (
                    <Inline>
                      <Avatar name={name(row)} image={row.image} decorative />
                      <Text>{name(row)}</Text>
                    </Inline>
                  ),
                },
                {
                  title: t().status,
                  width: { min: 140, default: 208 },
                  cell: (row) => (row.error ? { lines: [chip(row), row.error] } : chip(row)),
                },
                {
                  title: t().targetExpiry,
                  width: { min: 220, default: 262 },
                  cell: (row) => r().daysBefore({ when: row.target, count: row.days }),
                  drop: true,
                },
                { title: t().attempts, width: { min: 72, default: 82 }, align: "end", cell: (row) => row.attempts, drop: true },
                // the lifecycle records one kind of reminder (account expiry), so the list needs no column for it
                { title: t().lastAttempt, width: { min: 140, default: 169 }, cell: (row) => row.lastAttempt ?? "–", drop: true },
              ]}
            />
          )}
        </Show>
      </Pane>
    </Workspace>
  );
}
