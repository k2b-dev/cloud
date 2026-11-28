import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Chip,
  Empty,
  Failed,
  FilterBar,
  HeadSearch,
  List,
  Mark,
  Notice,
  Pane,
  Popover,
  Row,
  Section,
  Text,
  Workspace,
} from "@k2b/ui/v2";
import type { LookupItem } from "@k2b/ui/v2/list-query";
import { createMemo, createSignal, For, Show } from "solid-js";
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
  /** The event as a sentence: who, what, and the thing it was done to with its mark; a refusal or failure says so. */
  const sentence = (row: AuditRow) => (
    <>
      {row.actor.userId ? (
        <Text weight="strong" href={byActor(row.actor.userId)}>
          {row.actor.label}
        </Text>
      ) : (
        <Text weight="strong">{row.actor.label}</Text>
      )}
      {": "}
      {row.action.label}
      <Show when={row.target.label !== "–"}>
        {" · "}
        <Mark {...targetMark(row.target.type)} />
        {row.target.href ? (
          <Text weight="strong" href={row.target.href}>
            {row.target.label}
          </Text>
        ) : (
          <Text weight="strong">{row.target.label}</Text>
        )}
      </Show>
      <Show when={row.outcome !== "allowed"}>
        {" "}
        {row.outcome === "denied" ? <Chip status="warn">{t().denied}</Chip> : <Chip status="bad">{t().failed}</Chip>}
      </Show>
    </>
  );
  const results = () => (props.rows ? words().events({ count: number(props.total) }) : words().loadFailed);

  return (
    <Workspace
      sidebar={<AccountsNav active="activity" pendingRequests={props.pendingRequests} />}
      head={
        <Bar
          start={<ActivityTabs kind="audit" count={props.rows ? props.total : undefined} />}
          end={
            <>
              {/* What needs a look narrows the log in one press; automatic app entries say that they are hidden.
                  k2b-ui gap: FilterBar has no end of its own, so these stand at the head's end, not at the end of the
                  filter row as in the mockup. */}
              <Chip status="bad" href={narrowed("outcome", "failed")} pressed={state().filters.outcome === "failed"}>
                {words().failedOnes}
              </Chip>
              <Show when={!props.automatic.shown && props.automatic.hidden > 0}>
                <Popover tip={words().automaticHiddenHint({ count: number(props.automatic.hidden) })}>
                  <Chip icon="robot" href={props.automatic.href}>
                    {words().automaticHidden({ count: number(props.automatic.hidden) })}
                  </Chip>
                </Popover>
              </Show>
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
      <Pane
        label={t().auditLog}
        scrollKey="accounts-audit"
        status={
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
        }
      >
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
                <Section title={group.day} count={number(group.rows.length)}>
                  {/* one line per event: who, what, to whom, the reason or code quiet after it, the time at the end */}
                  <List label={group.day}>
                    <For each={group.rows}>
                      {(row) => (
                        <Row
                          lines={[
                            <>
                              {sentence(row)}{" "}
                              {/* why it was refused or failed, else the action's code for whoever searches the log by it; it
                                  follows the sentence, so on the phone it wraps with it instead of taking a column */}
                              <Text type="meta">{row.reason ?? row.action.code}</Text>
                            </>,
                          ]}
                          avatar={row.actor.userId ? { name: row.actor.label } : { name: row.actor.label, initials: "S", color: "#475569" }}
                          time={row.time}
                        />
                      )}
                    </For>
                  </List>
                </Section>
              )}
            </For>
          </Show>
        </Show>
        <Show when={props.pages > 1}>
          <Bar
            start={<Text type="meta">{list().pageOf({ page: props.page, pages: props.pages })}</Text>}
            end={
              <>
                <Button icon="chevron-left" href={href(state(), props.page - 1)} disabled={props.page <= 1}>
                  {list().previous}
                </Button>
                <Button href={href(state(), props.page + 1)} disabled={props.page >= props.pages} forward>
                  {list().next}
                </Button>
              </>
            }
          />
        </Show>
      </Pane>
    </Workspace>
  );
}
