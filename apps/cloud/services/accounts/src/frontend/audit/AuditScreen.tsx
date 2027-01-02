import { useLocale } from "@k2b/ui";
import { Bar, Button, Canvas, Empty, Failed, FilterBar, Icon, Illustration, Input, Notice, Pane, Popover, Workspace } from "@k2b/ui/v2";
import type { LookupItem } from "@k2b/ui/v2/list-query";
import { createMemo, createSignal, For, Show } from "solid-js";
import AccountsNav from "../AccountsNav";
import ActivityTabs from "../activity/ActivityTabs";
import { withKind } from "../activity/kind";
import { usePageSwap } from "../lib/page-swap";
import { useListMessages } from "../list-messages";
import { useAccountsMessages } from "../messages";
import AuditHistory from "./AuditHistory";
import { entityLookup, serviceAccountLookup } from "./entities";
import { useAuditMessages } from "./messages";
import { AUDIT_PAGE_PATH, type AuditPlace, type AuditState, auditHref, auditQuery } from "./query";
import type { AuditRow } from "./rows";

export type AuditScreenProps = {
  state: AuditState;
  page: number;
  pages: number;
  /** The log may have more pages than `pages`: the count stopped at its bound. */
  morePages: boolean;
  /** The first and the last event of this page, from which the pages beside it start; null without events. */
  cursors: { first: string; last: string } | null;
  total: number;
  /** There may be more than `total` events and `automatic.hidden` automatic ones: the count stopped at its bound. */
  moreEvents: boolean;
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
 * Search and filters appear together under the activity tabs. The server filters the log on each
 * change. Each event reads as a sentence. Automatic app entries stay hidden until requested.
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
      serviceAccount: serviceAccountLookup(),
    }),
  );
  const [state, setState] = createSignal<AuditState>(props.state);
  const [ignored, setIgnored] = createSignal(props.ignored);
  const number = (value: number) => new Intl.NumberFormat(locale()).format(value);
  const changed = () => query().serialize(state()).toString() !== query().serialize(query().reset()).toString();
  const href = (next: AuditState, place?: AuditPlace) => auditHref(query(), next, place);
  /** A count as text, also when it stopped at its bound. */
  const counted = (value: number) => (props.moreEvents ? words().atLeast({ count: number(value) }) : number(value));
  const countedShort = (value: number) => `${number(value)}${props.moreEvents ? "+" : ""}`;

  // The arriving page owns the new address. A cancelled request keeps the existing entry.
  const change = (next: AuditState) => {
    setState(next);
    void openPage(href(next), { replace: true });
  };
  const search = (text: string) => {
    const next = query().set(state(), "q", text.trim());
    if (next) {
      void openPage(href(next), { replace: true });
    }
  };
  /** The log of one actor: a press on an actor's name narrows the log to that person. */
  const byActor = (userId: string) => {
    const next = query().set(state(), "actor", userId);
    return next ? href(next) : undefined;
  };
  const byAccount = (serviceAccountId: string) => {
    const next = query().set(state(), "serviceAccountId", serviceAccountId);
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
  const results = () => (props.rows ? words().events({ count: counted(props.total) }) : words().loadFailed);

  return (
    <Workspace
      sidebar={<AccountsNav active="activity" pendingRequests={props.pendingRequests} />}
      head={
        <Bar
          start={<ActivityTabs kind="audit" count={!props.rows ? undefined : props.moreEvents ? countedShort(props.total) : props.total} />}
        />
      }
    >
      <Pane
        label={t().auditLog}
        scrollKey="accounts-audit"
        above={
          <Show when={ignored()}>
            {(text) => (
              <Notice tone="warn" title={list().ignoredParts} actions={[{ label: list().hide, onClick: () => setIgnored(null) }]}>
                {text()}
              </Notice>
            )}
          </Show>
        }
        status={
          <Canvas label={t().auditLog}>
            <div class="acp">
              <div class="acp-tool">
                <div class="acp-filter">
                  <FilterBar
                    history="manual"
                    statements="below"
                    search={
                      <Input
                        type="search"
                        icon="search"
                        name="q"
                        label={t().searchAudit}
                        placeholder={t().searchAudit}
                        value={state().search ?? ""}
                        // Enter sends `q` with the rest of the address also without JavaScript; the island searches in place
                        send={{
                          action: AUDIT_PAGE_PATH,
                          params: withKind("audit", query().serialize({ ...state(), search: undefined })),
                          onSearch: search,
                          clearOnEscape: true,
                        }}
                      />
                    }
                    resultsState={props.rows ? undefined : "error"}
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
                </div>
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
                    <Popover tip={words().automaticHiddenHint({ count: counted(props.automatic.hidden) })}>
                      <a class="acp-q" href={props.automatic.href}>
                        <Icon name="robot" />
                        {words().automaticHidden({ count: countedShort(props.automatic.hidden) })}
                      </a>
                    </Popover>
                  </Show>
                </span>
              </div>
            </div>
          </Canvas>
        }
      >
        <Canvas label={t().auditLog}>
          <div class="acp">
            {/* k2b-ui gap: virtualized list (lane MW). Until it lands the server pages the list (at most one page of rows in the DOM). */}
            <Show
              when={props.rows}
              fallback={
                <Failed illustration={<Illustration name="error" />} text={words().loadFailed} onRetry={() => void showChanges()} />
              }
            >
              <Show
                when={days().length > 0}
                fallback={
                  changed() || state().search ? (
                    <Empty
                      illustration={<Illustration name="filter" />}
                      text={words().noMatches}
                      inlineAction={{
                        label: list().resetFilters,
                        href: AUDIT_PAGE_PATH,
                        onNavigate: ({ href }) => openPage(href, { replace: true }),
                      }}
                    />
                  ) : (
                    <Empty illustration={<Illustration name="welcome" />} text={t().noAuditEvents} />
                  )
                }
              >
                <For each={days()}>
                  {(group) => (
                    <section class="acp-events" aria-label={group.day}>
                      <h3 class="acp-day">
                        {group.day} <em>· {number(group.rows.length)}</em>
                      </h3>
                      <AuditHistory view="day" label={group.day} rows={group.rows} byActor={byActor} byAccount={byAccount} />
                    </section>
                  )}
                </For>
              </Show>
            </Show>
            <Show when={props.pages > 1}>
              <div class="acp-pager">
                <span>
                  {props.morePages
                    ? words().pageOfAtLeast({ page: number(props.page), pages: number(props.pages) })
                    : list().pageOf({ page: props.page, pages: props.pages })}
                </span>
                <Button
                  icon="chevron-left"
                  href={href(state(), { page: props.page - 1, before: props.cursors?.first })}
                  disabled={props.page <= 1}
                >
                  {list().previous}
                </Button>
                <Button
                  href={href(state(), { page: props.page + 1, after: props.cursors?.last })}
                  disabled={props.page >= props.pages}
                  forward
                >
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
