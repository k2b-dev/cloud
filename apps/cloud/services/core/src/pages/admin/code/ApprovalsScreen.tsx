import { formatRelative } from "@k2b/cloud/shared";
import { swapPage } from "@k2b/ssr/nav";
import { Bar, Button, Canvas, Empty, Failed, Illustration, Pane, Text, useLocale, VirtualTableBody } from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, Show } from "solid-js";
import type { CodeAdminApproval, CodeAdminApprovalDetail, CodeAdminDecided, CodeAdminSummary } from "../../../code/admin";
import { automationList, codeAreaHref } from "./area";
import { AutomationTabs } from "./automation-frame";
import { AutomationMark, AutomationSearch, AutomationTitle, AutomationToolbar } from "./automations.port";
import { approvalPolicy, type CodeScreenBase, type Loaded, ok, ownerAppId, ownerLabel } from "./data";
import { createApprovals } from "./list-pages";
import { LoadFailed, Missing, useCodeText } from "./parts";
import { type CodeReviewProps, type CodeReviewTab, createCodeReview, ReviewDialog } from "./review";
import { type CodeReviewMessages, codeReviewMessages } from "./review-messages";
import { ReviewSections } from "./review-page.port";

export type ApprovalsScreenProps = CodeScreenBase & {
  summary: Loaded<CodeAdminSummary>;
  approvals: Loaded<{ items: CodeAdminApproval[]; nextCursor: string | null }>;
  decided: Loaded<{ items: CodeAdminDecided[]; nextCursor: string | null }>;
  approval: Loaded<CodeAdminApprovalDetail>;
};

/** The review of one version, from the server's read model and the list it was opened from. */
export function reviewProps(
  base: Pick<CodeScreenBase, "apps" | "viewerId" | "dateConfig" | "query">,
  r: CodeReviewMessages,
  detail: CodeAdminApprovalDetail,
  unknownAuthor: string,
  owner: string,
): CodeReviewProps {
  const origin = detail.origin;
  const tab: CodeReviewTab = base.query.tab === "code" || base.query.tab === "diff" ? base.query.tab : "overview";
  const author = detail.version.author.name ?? unknownAuthor;
  const appId = ownerAppId(detail.code.owner);
  const app = appId && detail.code.owner.kind === "resource" ? base.apps[appId]?.name : null;
  const owned = detail.code.owner.kind === "person" ? r.ownerPersonal({ who: owner }) : owner;
  return {
    codeId: detail.code.id,
    versionId: detail.version.id,
    number: detail.version.number,
    title: detail.code.title,
    summary: detail.summary,
    viewerId: base.viewerId,
    dateConfig: base.dateConfig,
    tab,
    authorUserId: detail.version.author.id,
    recipient: author,
    scope: app && detail.ownerName ? `${app} · ${owned}` : owned,
    submittedAt: detail.version.submittedAt,
    database: detail.database,
    secrets: detail.secrets.map(({ name, origin, pathPrefix }) => ({ name, origin, pathPrefix })),
    next: origin?.kind === "ai_chat" ? (origin.automaticAfterReview ? "button" : "chat") : "cli",
    binding: detail.binding,
    status: detail.status,
    canApprove: detail.canApprove,
    replaceVersionId: detail.canUpdate ? detail.activeVersion?.id : undefined,
    activationState: detail.activationState,
    state: detail.code.state,
    access: detail.access ?? [],
    pages: detail.pages ?? [],
    internet: detail.internet,
    personal: detail.code.owner.kind === "person",
    query: base.query,
    own: detail.own,
    soleAdminNotice: detail.soleAdminNotice,
    staleComparison: detail.staleComparison,
    newer: detail.newer
      ? {
          number: detail.newer.number,
          author: detail.newer.author ?? unknownAuthor,
          href: codeAreaHref({ sec: "approvals", id: detail.newer.versionId }),
        }
      : null,
    reasonPolicy: approvalPolicy(r, detail),
    why: detail.why,
    runsAs: owned,
    ai: detail.ai,
    readModel: detail.readModel ?? null,
    explanation: detail.explanation,
    activeVersion: detail.activeVersion?.number ?? null,
    comparison: detail.comparison?.number ?? null,
    files: detail.files,
    decision: detail.decision
      ? {
          outcome: detail.decision.outcome,
          comment: detail.decision.comment ?? null,
          by: detail.decision.decidedByName ?? unknownAuthor,
          byId: detail.decision.decidedBy ?? null,
          at: detail.decision.decidedAt,
        }
      : null,
    previous: detail.previousChangesRequest
      ? {
          number: detail.previousChangesRequest.number,
          message: detail.previousChangesRequest.message,
          comments: detail.previousChangesRequest.comments,
        }
      : null,
    comments: detail.comments?.items ?? [],
    commentsNext: detail.comments?.nextBefore ?? null,
    commentsTotal: detail.comments?.total ?? 0,
    listHref: codeAreaHref(automationList(base.query, detail.status !== "pending")),
  };
}

/** The approvals view of Automations. The version ID in existing notification links still selects the review. */
export function createApprovalPanes(props: ApprovalsScreenProps) {
  const t = useCodeText();
  const locale = useLocale();
  const rt = (): CodeReviewMessages => codeReviewMessages.resolve([locale()]).t;
  const query = props.query;
  const summary = ok(props.summary) ? props.summary : null;
  const ago = (iso: string) => formatRelative(iso, props.dateConfig);
  const detail = query.sec === "approvals" && ok(props.approval) ? props.approval : null;
  // A decided review stands beside the decided list; an open one beside the waiting ones.
  const list = automationList(query, detail !== null && detail.status !== "pending");
  const decidedList = list.tab === "decided";
  const pages = createApprovals(list, decidedList ? props.decided : props.approvals);

  const ownerOf = (entry: Pick<CodeAdminApproval, "owner" | "ownerName">) =>
    !entry.owner
      ? t().ownerUnknown
      : entry.owner.kind === "person"
        ? rt().ownerPersonal({ who: ownerLabel(t(), entry.owner, entry.ownerName ?? null, props.apps) })
        : ownerLabel(t(), entry.owner, entry.ownerName ?? null, props.apps);
  const review = detail
    ? createCodeReview(
        reviewProps(props, rt(), detail, t().unknownAuthor, ownerLabel(t(), detail.code.owner, detail.ownerName, props.apps)),
      )
    : null;
  const listHref = () => codeAreaHref(list);
  const open = Boolean(query.id);
  const reviewPane = (): JSX.Element => {
    if (!query.id) return undefined;
    const back = {
      label: list.sec === "code" ? t().sectionLabel({ s: "code" }) : decidedList ? t().decided : t().approvals,
      href: listHref(),
    };
    if (!review)
      return (
        <Pane
          detail
          label={t().approvals}
          back={back}
          head={
            <Bar
              start={<Text type="body">{t().approvals}</Text>}
              end={<Button variant="ghost" icon="x" label={rt().close} href={listHref()} closes />}
            />
          }
        >
          <Show when={props.approval === "missing"} fallback={<LoadFailed />}>
            <Missing text={t().closedTitle} back={{ sec: "approvals" }} />
          </Show>
        </Pane>
      );
    const p = review.props;

    return (
      <Pane
        detail
        ownHead
        label={rt().headTitle({ title: p.title, n: p.number })}
        back={back}
        scrollKey="admin-code-review"
        head={
          <Canvas label={rt().headTitle({ title: p.title, n: p.number })}>
            <AutomationTitle
              title={p.title}
              app={detail && ownerAppId(detail.code.owner)}
              scope={p.scope}
              state={p.state}
              back={listHref()}
            />
          </Canvas>
        }
        status={
          <Bar
            start={
              <AutomationTabs
                query={query}
                id={p.codeId}
                version={p.versionId}
                pending={p.status === "pending"}
                review={review.tabs()}
                decided={decidedList}
              />
            }
          />
        }
      >
        <Canvas label={rt().headTitle({ title: p.title, n: p.number })} height="fill">
          <ReviewSections review={review} />
        </Canvas>
      </Pane>
    );
  };
  const [search, setSearch] = createSignal(query.q ?? "");
  const { locale: dateLocale, timeZone } = props.dateConfig;
  const day = new Intl.DateTimeFormat(dateLocale, { day: "2-digit", month: "2-digit", timeZone });
  const clock = new Intl.DateTimeFormat(dateLocale, { hour: "2-digit", minute: "2-digit", timeZone });
  const stamp = (iso: string) => `${day.format(new Date(iso))} · ${clock.format(new Date(iso))}`;
  const [sort, setSort] = createSignal({ column: 6, direction: -1 });
  const columns = () => [
    rt().automation,
    rt().versionLabel,
    rt().area,
    rt().byAuthor,
    decidedList ? rt().verdict : rt().reasonLabel,
    decidedList ? rt().byReviewer : rt().linesLabel,
    decidedList ? t().decided : rt().submitted,
  ];
  const localFilter = () => search().trim() !== (query.q ?? "");
  const rows = createMemo(() => {
    const needle = search().trim().toLowerCase().split(/\s+/);
    const entries = pages.items();
    const collator = new Intl.Collator(locale(), { numeric: true, sensitivity: "base" });
    const { column, direction } = sort();
    return entries
      .map((entry) => {
        const done = "outcome" in entry ? entry : null;
        const stat = "stat" in entry ? entry.stat : null;
        const title = entry.title,
          number = entry.number,
          author = entry.author.name ?? t().unknownAuthor,
          area = ownerOf(entry);
        const time = "submittedAt" in entry ? entry.submittedAt : entry.decidedAt;
        const version = stat?.first ? rt().versionFirst({ n: number }) : rt().version({ n: number });
        const reason = done
          ? done.revoked
            ? rt().revokedWord
            : done.outcome === "approved"
              ? rt().approvedWord
              : done.outcome === "changes_requested"
                ? rt().requestedWord
                : rt().rejectedWord
          : "rows" in entry
            ? entry.rows.map((row) => t().rowLabel({ row })).join(" · ") || entry.mainChange || "—"
            : "—";
        const other = done
          ? (done.decidedBy ?? t().unknownAuthor)
          : stat?.first
            ? `+${stat.lines}`
            : stat && stat.added !== null && stat.removed !== null
              ? `+${stat.added} −${stat.removed}`
              : "—";
        const values = [title, version, area, author, reason, other, time];
        const text = [...values, ago(time), stamp(time), "V" + number].join(" ").toLowerCase();
        return {
          entry,
          app: entry.owner && ownerAppId(entry.owner),
          activeNumber: "activeNumber" in entry ? entry.activeNumber : null,
          done,
          version,
          reason,
          other,
          author,
          area,
          time,
          title,
          values,
          text,
        };
      })
      .filter((row) => !localFilter() || needle.every((word) => row.text.includes(word)))
      .sort((a, b) => direction * collator.compare(a.values[column]!, b.values[column]!));
  });
  const listPane = () => (
    <Pane
      label={decidedList ? t().decided : t().approvals}
      width={open ? { min: 340, default: 420 } : undefined}
      scrollKey="admin-code-approvals"
      head={
        <Canvas label={t().sectionLabel({ s: "code" })}>
          <AutomationToolbar summary={summary} query={query} approvals />
        </Canvas>
      }
      status={
        <Canvas label={t().automationSearch}>
          <AutomationSearch summary={summary} query={query} approvals decided={decidedList} search={search()} onSearch={setSearch} />
        </Canvas>
      }
    >
      <Canvas label={decidedList ? t().decided : t().approvals} height="fill">
        <div class="ca ca-list">
          <Show when={decidedList ? ok(props.decided) : ok(props.approvals)} fallback={<LoadFailed />}>
            <Show
              when={rows().length}
              fallback={
                <Show
                  when={query.q || search()}
                  fallback={
                    <Empty
                      fill
                      illustration={<Illustration name={decidedList ? "welcome" : "done"} />}
                      text={decidedList ? rt().emptyDecided : rt().emptyTitle}
                      inlineAction={decidedList ? undefined : { href: codeAreaHref({ sec: "policy" }), label: t().viewPolicy }}
                    />
                  }
                >
                  <Empty
                    fill
                    illustration={<Illustration name="search" />}
                    text={rt().noMatch}
                    inlineAction={{
                      href: codeAreaHref({ sec: "approvals", tab: decidedList ? "decided" : undefined }),
                      label: rt().clearQuery,
                      onNavigate: ({ href }) => swapPage(href, { replace: true }),
                    }}
                  />
                </Show>
              }
            >
              <table
                aria-rowcount={!localFilter() && pages.paging.hasMore() ? -1 : rows().length + 1}
                aria-label={decidedList ? t().decided : t().approvals}
              >
                <thead>
                  <tr>
                    <For each={columns()}>
                      {(name, i) => (
                        <th
                          scope="col"
                          aria-sort={sort().column === i() ? (sort().direction === 1 ? "ascending" : "descending") : undefined}
                        >
                          <button
                            type="button"
                            onClick={() => setSort((prev) => ({ column: i(), direction: prev.column === i() ? -prev.direction : 1 }))}
                          >
                            {name}
                            <i
                              aria-hidden="true"
                              class={`ti ti-${sort().column === i() ? (sort().direction === 1 ? "arrow-up" : "arrow-down") : "selector"}`}
                            />
                          </button>
                        </th>
                      )}
                    </For>
                  </tr>
                </thead>
                <VirtualTableBody
                  items={rows()}
                  columns={7}
                  rowKey={(row) => row.entry.versionId}
                  estimate={() => 46}
                  restoreKey={localFilter() ? undefined : pages.restoreKey}
                  paging={localFilter() ? undefined : pages.paging}
                  row={(row) => (
                    <tr
                      data-current={(query.selected ?? query.id) === row().entry.versionId ? "" : undefined}
                      data-outcome={row().done?.revoked ? "revoked" : row().done?.outcome}
                    >
                      <td>
                        <a
                          aria-current={(query.selected ?? query.id) === row().entry.versionId ? "page" : undefined}
                          href={codeAreaHref({
                            sec: "approvals",
                            id: row().entry.versionId,
                            after: pages.afterFor(row().entry.versionId),
                            q: query.q,
                          })}
                        >
                          <AutomationMark app={row().app} />
                          <div class="ca-row-title">
                            <span title={row().title}>{row().title}</span>
                            <small>
                              {row().area}
                              {row().activeNumber ? ` · V${row().activeNumber}` : ""}
                            </small>
                          </div>
                          <b class="ca-pill" data-done={row().done ? "" : undefined}>
                            V{row().entry.number} {row().done ? row().reason : rt().tabOpen.toLocaleLowerCase(locale())}
                          </b>
                        </a>
                      </td>
                      <td title={row().version}>{row().entry.number}</td>
                      <td title={row().area}>{row().area}</td>
                      <td>{row().author}</td>
                      <td title={row().reason}>
                        <i
                          aria-hidden="true"
                          class={`ti ti-${row().done?.revoked ? "arrow-back-up" : row().done?.outcome === "approved" ? "circle-check" : row().done?.outcome === "changes_requested" ? "message" : row().done ? "circle-x" : "clock"}`}
                        />
                        {row().reason}
                      </td>
                      <td>{row().other}</td>
                      <td>
                        <time dateTime={row().time} title={row().time}>
                          <span class="ca-age">{ago(row().time)}</span>
                        </time>
                      </td>
                    </tr>
                  )}
                />
              </table>
            </Show>
            <Show when={!localFilter() && pages.paging.error()}>
              <Failed text={t().pageFailed} onRetry={() => void pages.paging.loadMore()} />
            </Show>
          </Show>
        </div>
      </Canvas>
    </Pane>
  );

  return {
    listPane,
    reviewPane,
    list,
    selectedCode: detail?.code.id,
    dialog: () => <Show when={review}>{(current) => <ReviewDialog review={current()} />}</Show>,
  };
}
