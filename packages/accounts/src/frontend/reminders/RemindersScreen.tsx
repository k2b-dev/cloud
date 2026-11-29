import { useLocale } from "@k2b/ui";
import { Avatar, Bar, Button, Canvas, Chip, Failed, FilterBar, HeadSearch, Inline, Notice, Pane, Table, Text, Workspace } from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import { usePageSwap } from "@/frontend/lib/page-swap";
import AccountsNav from "../AccountsNav";
import ActivityTabs from "../activity/ActivityTabs";
import { kindHref, withKind } from "../activity/kind";
import { useListMessages } from "../list-messages";
import { useAccountsMessages } from "../messages";
import { useReminderMessages } from "./messages";
import { REMINDERS_PATH, type RemindersState, remindersHref, remindersQuery } from "./query";

export type ReminderRow = {
  id: string;
  /** The person's name, or null when the account was deleted since. */
  name: string | null;
  image?: string;
  status: string;
  /** The expiry the reminder warned of, formatted by the server, and how many days before it the reminder went out. */
  target: string;
  days: number;
  attempts: number;
  lastAttempt: string | null;
  error: string | null;
};

export type RemindersScreenProps = {
  state: RemindersState;
  page: number;
  pages: number;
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
  const { showChanges, openPage } = usePageSwap();
  const query = createMemo(() => remindersQuery(locale()));
  const [state, setState] = createSignal<RemindersState>(props.state);
  const [ignored, setIgnored] = createSignal(props.ignored);
  const changed = () => query().serialize(state()).toString() !== query().serialize(query().reset()).toString();
  const name = (row: ReminderRow) => row.name ?? `(${t().deletedUser})`;
  const statusLabel = (status: string) => (status === "pending" ? t().pending : status === "sent" ? t().sent : t().error);
  const chip = (row: ReminderRow) => <Chip status={statusTone(row.status)}>{statusLabel(row.status)}</Chip>;

  /** The bar wrote the address; a new filter starts at page 1, and the server shows the list for it. */
  const change = (next: RemindersState) => {
    setState(next);
    const params = new URLSearchParams(location.search);
    if (params.has("page")) {
      params.delete("page");
      history.replaceState(history.state, "", `${location.pathname}${params.size ? `?${params}` : ""}${location.hash}`);
    }
    void showChanges();
  };
  /** Reminders that failed or still wait, as quick filters at the filter row; counted when every reminder is on this page. */
  const attention = () =>
    (
      [
        ["error", "bad", t().error],
        ["pending", "warn", t().pending],
      ] as const
    ).flatMap(([value, status, label]) => {
      const n = props.pages === 1 && props.rows ? props.rows.filter((row) => row.status === value).length : undefined;
      const next = query().set(query().reset(), "status", value);
      return n === 0 || !next
        ? []
        : [{ value, status, href: remindersHref(query(), next), label: n === undefined ? label : `${n} ${label}` }];
    });
  const search = (text: string) => {
    const next = query().set(state(), "q", text.trim());
    if (next) {
      void openPage(remindersHref(query(), next));
    }
  };

  return (
    <Workspace
      sidebar={<AccountsNav active="activity" pendingRequests={props.pendingRequests} />}
      head={
        <Bar
          start={<ActivityTabs kind="reminders" count={props.rows ? props.total : undefined} />}
          end={
            <>
              <HeadSearch
                name="q"
                label={r().searchLabel}
                placeholder={r().searchLabel}
                value={state().search ?? ""}
                // Enter sends `q` with the rest of the address also without JavaScript; the island searches in place
                send={{
                  action: REMINDERS_PATH,
                  params: withKind("reminders", query().serialize({ ...state(), search: undefined })),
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
      <Pane label={t().reminderHistory}>
        {/* MOCKUP PORT (accounts-v2-mockup v4, "act"): the filter row with its quick filters, as on the audit log
            (activity/activity.port.css); the reminders stay a v2 Table under it. */}
        <Canvas label={t().reminderHistory} height="fill">
          <div class="acp acp-fill" data-scroll-preserve="accounts-reminders">
            <div class="acp-tool">
              <FilterBar
                query={query()}
                state={state()}
                onChange={change}
                icons={{ status: "circle-dot" }}
                results={t().entryCount({ count: props.total })}
              />
              {/* reminders that failed or still wait, each one press away */}
              <span class="acp-quick">
                <For each={attention()}>
                  {(item) => (
                    <a
                      class={item.status === "bad" ? "acp-q acp-bad" : "acp-q acp-warn"}
                      href={item.href}
                      aria-current={state().filters.status === item.value ? "true" : undefined}
                    >
                      <span class="acp-dot" aria-hidden="true" />
                      {item.label}
                    </a>
                  )}
                </For>
              </span>
            </div>
            <Show when={ignored()}>
              {(text) => (
                <Notice tone="warn" title={words().ignoredParts} actions={[{ label: words().hide, onClick: () => setIgnored(null) }]}>
                  {text()}
                </Notice>
              )}
            </Show>
            {/* k2b-ui gap: virtualized list (lane MW). Until it lands the server pages the list (at most one page of rows in the DOM). */}
            <Show when={props.rows} fallback={<Failed text={r().loadFailed} onRetry={() => void showChanges()} />}>
              {(rows) => (
                <Table
                  label={t().reminderHistory}
                  rows={rows()}
                  rowKey={(row) => row.id}
                  sticky
                  empty={
                    changed() || state().search
                      ? {
                          icon: "filter-off",
                          text: r().noMatches,
                          action: { label: words().resetFilters, icon: "filter-off", href: kindHref("reminders") },
                        }
                      : { icon: "bell", text: t().noReminders }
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
                          <Text weight="strong">{name(row)}</Text>
                        </Inline>
                      ),
                    },
                    {
                      title: t().status,
                      width: { min: 140, default: 240 },
                      cell: (row) => (row.error ? { lines: [chip(row), row.error] } : chip(row)),
                    },
                    {
                      title: t().targetExpiry,
                      width: { min: 220, default: 250 },
                      cell: (row) => r().daysBefore({ when: row.target, count: row.days }),
                      drop: true,
                    },
                    { title: t().attempts, width: { min: 80, default: 100 }, align: "end", cell: (row) => row.attempts, drop: true },
                    // the lifecycle records one kind of reminder (account expiry), so the list needs no column for it
                    { title: t().lastAttempt, cell: (row) => row.lastAttempt ?? "–", drop: true },
                  ]}
                />
              )}
            </Show>
            <Show when={props.pages > 1}>
              <div class="acp-pager">
                <span>{words().pageOf({ page: props.page, pages: props.pages })}</span>
                <Button icon="chevron-left" href={remindersHref(query(), state(), props.page - 1)} disabled={props.page <= 1}>
                  {words().previous}
                </Button>
                <Button href={remindersHref(query(), state(), props.page + 1)} disabled={props.page >= props.pages} forward>
                  {words().next}
                </Button>
              </div>
            </Show>
          </div>
        </Canvas>
      </Pane>
    </Workspace>
  );
}
