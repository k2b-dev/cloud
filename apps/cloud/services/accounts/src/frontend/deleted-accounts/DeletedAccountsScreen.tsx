import { useLocale } from "@k2b/ui";
import {
  Avatar,
  Bar,
  Button,
  Chip,
  type Column,
  Empty,
  Facts,
  Failed,
  FilterBar,
  Illustration,
  Inline,
  Input,
  Notice,
  Pane,
  Section,
  StatusRow,
  Table,
  Text,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { usePageSwap } from "@/frontend/lib/page-swap";
import AccountsNav from "../AccountsNav";
import ActivityTabs from "../activity/ActivityTabs";
import { kindHref, withKind } from "../activity/kind";
import { deletedRow } from "../activity/lifecycle-rows";
import { createActivityList } from "../activity/list";
import { useListMessages } from "../list-messages";
import { type AccountsMessages, useAccountsMessages } from "../messages";
import { useDeletedMessages } from "./messages";
import { DELETED_PAGE_MAX, DELETED_PATH, DELETED_PER_PAGE, type DeletedState, deletedHref, deletedQuery } from "./query";

export type DeletedRow = {
  /** The detail route looks up the entry in the page that supplied it. */
  page: number;
  id: string;
  name: string;
  uid: string;
  mail: string | null;
  provider: string | null;
  profile: string | null;
  reason: string;
  /** When it was deleted, in the account’s time zone. */
  deleted: string;
};

/** The open entry with its recorded metadata, each value already written as text by the server. */
export type DeletedOpen = DeletedRow & { meta: { key: string; value: string }[] };

export type DeletedAccountsScreenProps = {
  state: DeletedState;
  page: number;
  timeZone: string;
  total: number;
  /** The entries of this page; null when they could not be read. */
  rows: DeletedRow[] | null;
  /** The entry the address names, and that entry when it stands on this page. */
  entry: string | null;
  open: DeletedOpen | null;
  /** Parameters of the address that did not apply, already worded. */
  ignored: string | null;
  pendingRequests: number;
};

/** What happened to the account as a state: gone is bad, demoted to a guest a warning; the reason stands beside it. */
const reasonChip = (t: AccountsMessages, demoted: string, reason: string) =>
  reason.endsWith("_deleted") || reason === "manual_delete" ? <Chip status="bad">{t.deleted}</Chip> : <Chip status="warn">{demoted}</Chip>;

const reasonLabel = (t: AccountsMessages, reason: string): string =>
  ({
    ipa_expired_demoted: t.deletedReasonIpaDemoted,
    ipa_expired_deleted: t.deletedReasonIpaDeleted,
    sync_out_of_scope_demoted: t.deletedReasonSyncDemoted,
    sync_out_of_scope_deleted: t.deletedReasonSyncDeleted,
    guest_expired_deleted: t.deletedReasonGuestExpired,
    local_user_expired_deleted: t.deletedReasonLocalExpired,
    manual_demote: t.deletedReasonManualDemote,
    manual_delete: t.deletedReasonManualDelete,
  })[reason] ?? reason;

/**
 * Deleted accounts on v2, the kind "Gelöschte Konten" of the activity page: the reason as a filter statement, the search in the head, one row per account, and the open
 * entry with its metadata beside the list. Every change shows the list again from the server.
 */
export default function DeletedAccountsScreen(props: DeletedAccountsScreenProps) {
  const locale = useLocale();
  const t = useAccountsMessages();
  const d = useDeletedMessages();
  const words = useListMessages();
  const { showChanges, openPage } = usePageSwap();
  const query = createMemo(() => deletedQuery(locale()));
  const [state, setState] = createSignal<DeletedState>(props.state);
  const [ignored, setIgnored] = createSignal(props.ignored);
  const changed = () => query().serialize(state()).toString() !== query().serialize(query().reset()).toString();
  const back = () => deletedHref(query(), state(), props.page);
  const providerLabel = (value: string | null) => (value === "ipa" ? "FreeIPA" : value === "local" ? t().local : value);
  const profileLabel = (value: string | null) => (value === "user" ? t().fullAccount : value === "guest" ? t().guestAccount : value);
  const kind = (row: DeletedRow) => [providerLabel(row.provider), profileLabel(row.profile)].filter(Boolean).join(" · ") || "–";

  // The list endpoint omits metadata. A retry for an open entry must load the server page too.
  const retry = () => void (props.entry ? showChanges() : historyList.paging.refresh());
  const source = deletedHref(query(), props.state, props.page);
  const historyList = createActivityList({
    source,
    page: props.page,
    maxPage: DELETED_PAGE_MAX,
    size: DELETED_PER_PAGE,
    total: props.total,
    rows: props.rows,
    key: (row) => row.id,
    load: async (page, signal) => {
      const response = await apiClient.audit["deleted-accounts"].$get(
        {
          query: { page: String(page), per_page: String(DELETED_PER_PAGE), search: props.state.search, reason: props.state.filters.reason },
        },
        { init: { signal } },
      );
      if (!response.ok) {
        if ([401, 403].includes(response.status)) return null;
        throw new Error(d().loadFailed);
      }
      const { items, pagination } = await response.json();
      const format = { locale: locale(), timeZone: props.timeZone };
      return { rows: items.map((entry) => deletedRow(entry, page, format)), pagination };
    },
  });

  // Only an accepted page swap should update the address.
  const change = (next: DeletedState) => {
    setState(next);
    void openPage(deletedHref(query(), next), { replace: true });
  };
  const search = (text: string) => {
    const next = query().set(state(), "q", text.trim());
    if (next) {
      void openPage(deletedHref(query(), next), { replace: true });
    }
  };

  return (
    <Workspace
      sidebar={<AccountsNav active="activity" pendingRequests={props.pendingRequests} />}
      head={<Bar start={<ActivityTabs kind="deleted" count={historyList.rows() ? historyList.total() : undefined} />} />}
    >
      <Pane.Split>
        <Pane
          label={t().deletedAccounts}
          scrollKey="accounts-deleted"
          status={
            <>
              <StatusRow lead={historyList.rows() ? t().deletedAccountCount({ count: historyList.total() }) : d().loadFailed} />
              <FilterBar
                history="manual"
                statements="below"
                search={
                  <Input
                    type="search"
                    icon="search"
                    name="q"
                    label={d().searchLabel}
                    placeholder={d().searchLabel}
                    value={state().search ?? ""}
                    // Enter sends `q` with the rest of the address also without JavaScript; the island searches in place
                    send={{
                      action: DELETED_PATH,
                      params: withKind("deleted", query().serialize({ ...state(), search: undefined })),
                      onSearch: search,
                      clearOnEscape: true,
                    }}
                  />
                }
                resultsState={historyList.rows() ? undefined : "error"}
                query={query()}
                state={state()}
                onChange={change}
                icons={{ reason: "filter" }}
                sheetResults={t().deletedAccountCount({ count: historyList.total() })}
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
                    <Button icon="arrow-up" href={deletedHref(query(), state())}>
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
            fallback={<Failed illustration={<Illustration name="error" />} text={d().loadFailed} onRetry={retry} />}
          >
            {(rows) => (
              <Table
                label={t().deletedAccounts}
                rows={rows()}
                virtual={{ restoreKey: source, lines: 2 }}
                paging={historyList.paging}
                loadingShape={{ lead: "avatar" }}
                rowKey={(row) => row.id}
                sticky
                current={props.entry ?? undefined}
                open={(row) => ({ href: deletedHref(query(), state(), row.page, row.id) })}
                empty={
                  changed() || state().search
                    ? {
                        illustration: <Illustration name="filter" />,
                        text: d().noMatches,
                        inlineAction: {
                          label: words().resetFilters,
                          href: kindHref("deleted"),
                          onNavigate: ({ href }) => openPage(href, { replace: true }),
                        },
                      }
                    : { illustration: <Illustration name="done" />, text: t().noDeletedAccounts }
                }
                phone={(row) => ({
                  lines: [row.name, reasonLabel(t(), row.reason)],
                  avatar: { name: row.name },
                  time: row.deleted,
                  marks: reasonChip(t(), d().demoted, row.reason),
                })}
                columns={(
                  [
                    {
                      title: t().account,
                      width: { min: 160, default: props.entry ? 248 : 220 },
                      cell: (row) => ({
                        lines: [
                          <Inline>
                            <Avatar name={row.name} decorative />
                            <Text>{row.name}</Text>
                          </Inline>,
                          row.uid,
                        ],
                      }),
                    },
                    {
                      title: t().reason,
                      // beside the open entry the longest reason needs the free room, and a name does not
                      width: { min: 220, default: 320 },
                      rest: Boolean(props.entry),
                      cell: (row) => ({ lines: [reasonChip(t(), d().demoted, row.reason), reasonLabel(t(), row.reason)] }),
                    },
                    { title: t().deleted, width: { min: 160, default: 170 }, cell: (row) => row.deleted, drop: true },
                    { title: t().email, width: { min: 160, default: 220 }, cell: (row) => row.mail || "–", drop: true },
                    { title: t().accountType, cell: (row) => kind(row), drop: true },
                  ] satisfies Column<DeletedRow>[]
                )
                  // beside the open entry the list keeps who and why; the rest stands in the entry
                  .filter((_, index) => !props.entry || index < 2)}
              />
            )}
          </Show>
        </Pane>
        {props.entry && historyList.rows() ? (
          <Pane
            detail
            label={props.open?.name ?? t().details}
            width={{ min: 340, default: 420 }}
            back={{ label: t().deletedAccounts, href: back() }}
            head={
              <Bar
                start={<Text type="lead">{props.open?.name ?? t().details}</Text>}
                end={<Button variant="ghost" icon="x" closes label={t().close} href={back()} />}
              />
            }
          >
            <Show when={props.open} fallback={<Empty illustration={<Illustration name="missing" />} text={d().entryGone} />}>
              {(entry) => (
                <>
                  <Section title={t().details}>
                    <Facts
                      items={[
                        { label: t().account, value: entry().name },
                        { label: "UID", value: entry().uid, mono: true, copy: entry().uid },
                        { label: t().email, value: entry().mail || "–" },
                        { label: t().provider, value: providerLabel(entry().provider) || "–" },
                        { label: t().profile, value: profileLabel(entry().profile) || "–" },
                        { label: t().reason, value: reasonLabel(t(), entry().reason) },
                        { label: t().deleted, value: entry().deleted },
                      ]}
                    />
                  </Section>
                  <Section title={t().metadata} count={entry().meta.length}>
                    <Show when={entry().meta.length > 0} fallback={<Empty quiet text={t().noMetadata} />}>
                      <Facts items={entry().meta.map((item) => ({ label: item.key, value: item.value, mono: true }))} />
                    </Show>
                  </Section>
                </>
              )}
            </Show>
          </Pane>
        ) : undefined}
      </Pane.Split>
    </Workspace>
  );
}
