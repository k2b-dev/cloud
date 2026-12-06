import { formatRelative } from "@k2b/cloud/shared";
import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { Avatar, Bar, Button, Canvas, Pane, Tabs, Text, useLocale } from "@k2b/ui/v2";
import { For, type JSX, Show } from "solid-js";
import type { CodeAdminApproval, CodeAdminApprovalDetail, CodeAdminDecided, CodeAdminSummary } from "../../../code/admin";
import { codeAreaHref } from "./area";
import { approvalPolicy, approvalReason, type CodeScreenBase, type Loaded, ok, ownerLabel } from "./data";
import { LoadFailed, Missing, useCodeText } from "./parts";
import { type CodeReviewProps, type CodeReviewTab, createCodeReview, ReviewDialog } from "./review";
import { type CodeReviewMessages, codeReviewMessages } from "./review-messages";
import { ReviewQuestion, ReviewSections, rowIcon } from "./review-page";

export type ApprovalsScreenProps = CodeScreenBase & {
  summary: Loaded<CodeAdminSummary>;
  approvals: Loaded<{ items: CodeAdminApproval[]; nextCursor: string | null }>;
  decided: Loaded<CodeAdminDecided[]>;
  approval: Loaded<CodeAdminApprovalDetail>;
};

/** The review of one version, from the server's read model and the list it was opened from. */
export function reviewProps(
  base: Pick<CodeScreenBase, "apps" | "viewerId" | "dateConfig" | "query">,
  r: CodeReviewMessages,
  detail: CodeAdminApprovalDetail,
  list: readonly { versionId: string }[],
  unknownAuthor: string,
  owner: string,
): CodeReviewProps {
  const index = list.findIndex((item) => item.versionId === detail.version.id);
  const others = list.filter((item) => item.versionId !== detail.version.id);
  const next = (index >= 0 ? list.slice(index + 1).concat(list.slice(0, index)) : others)[0];
  const origin = detail.origin;
  const tab: CodeReviewTab = base.query.tab === "code" || base.query.tab === "diff" ? base.query.tab : "overview";
  const author = detail.version.author.name ?? unknownAuthor;
  const when = formatRelative(detail.version.submittedAt, base.dateConfig);
  const owned = detail.code.owner.kind === "person" ? r.ownerPersonal({ who: owner }) : owner;
  return {
    codeId: detail.code.id,
    versionId: detail.version.id,
    number: detail.version.number,
    title: detail.code.title,
    viewerId: base.viewerId,
    dateConfig: base.dateConfig,
    tab,
    authorUserId: detail.version.author.id,
    recipient: author,
    byline:
      origin?.kind === "ai_chat" ? r.headSubChat({ who: author, when, owner: owned }) : r.headSubCli({ who: author, when, owner: owned }),
    next: origin?.kind === "ai_chat" ? (origin.automaticAfterReview ? "button" : "chat") : "cli",
    binding: detail.binding,
    status: detail.status,
    canApprove: detail.canApprove,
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
    reason: approvalReason(r, detail),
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
    listHref: codeAreaHref(detail.status === "pending" ? { sec: "approvals" } : { sec: "approvals", tab: "decided" }),
    nextHref: next ? codeAreaHref({ sec: "approvals", id: next.versionId }) : null,
    after: base.query.after,
  };
}

/**
 * Freigaben on v2, ported from the approved mockup cloud-dev/code-admin v13 (`#approvals`, `#decided`, `#approval`):
 * Open and Decided as the list's own views; each waiting version as one entry with the person who submitted it, whose
 * it is and what it asks for; the open review beside it as a page: the question, its views with the way to the other
 * approvals, why an admin decides, everything it may do, and the decisions at its foot. Styles:
 * `styles/code-approvals.port.css` (`.ca`). Not built: "Freigabe zurücknehmen" (#4884) and the reason row for own
 * scripts in pages, which comes with the Code HTML pages (#4793).
 */
export default function ApprovalsScreen(props: ApprovalsScreenProps) {
  const t = useCodeText();
  const locale = useLocale();
  const rt = (): CodeReviewMessages => codeReviewMessages.resolve([locale()]).t;
  const query = props.query;
  const summary = ok(props.summary) ? props.summary : null;
  const ago = (iso: string) => formatRelative(iso, props.dateConfig);
  const detail = ok(props.approval) ? props.approval : null;
  // A decided review stands beside the decided list; an open one beside the waiting ones.
  const decidedList = query.tab === "decided" || (detail !== null && detail.status !== "pending");
  const waiting = ok(props.approvals) ? props.approvals.items : [];
  const decided = ok(props.decided) ? props.decided : [];
  const listOf = (): readonly { versionId: string }[] => (decidedList ? decided : waiting);
  const ownerOf = (entry: Pick<CodeAdminApproval, "owner" | "ownerName">) =>
    !entry.owner
      ? t().ownerUnknown
      : entry.owner.kind === "person"
        ? rt().ownerPersonal({ who: ownerLabel(t(), entry.owner, entry.ownerName ?? null, props.apps) })
        : ownerLabel(t(), entry.owner, entry.ownerName ?? null, props.apps);
  const review = detail
    ? createCodeReview(
        reviewProps(props, rt(), detail, listOf(), t().unknownAuthor, ownerLabel(t(), detail.code.owner, detail.ownerName, props.apps)),
      )
    : null;
  const listHref = () => codeAreaHref(decidedList ? { sec: "approvals", tab: "decided" } : { sec: "approvals", after: query.after });
  const open = Boolean(query.id);
  const position = () => {
    if (!detail) return null;
    const list = listOf();
    const index = list.findIndex((entry) => entry.versionId === detail.version.id);
    if (index < 0) return null;
    const at = (entry: { versionId: string } | undefined) =>
      entry ? codeAreaHref({ sec: "approvals", id: entry.versionId, after: query.after }) : null;
    return {
      index,
      total: decidedList ? list.length : Math.max(list.length, summary?.approvals ?? 0),
      previous: at(list[index - 1]),
      next: at(list[index + 1]),
    };
  };
  const oldest = () =>
    waiting.reduce<string | null>((first, entry) => (!first || entry.submittedAt < first ? entry.submittedAt : first), null);
  const decidedLine = (entry: CodeAdminDecided) => {
    const who = entry.mine ? rt().you : (entry.decidedBy ?? t().unknownAuthor);
    const word =
      entry.outcome === "approved"
        ? rt().approvedBy({ who })
        : entry.outcome === "changes_requested"
          ? rt().changesBy({ who })
          : rt().rejectedBy({ who });
    return `${word} · ${ago(entry.decidedAt)}`;
  };
  const reviewPane = (): JSX.Element => {
    if (!query.id) return undefined;
    const back = { label: decidedList ? t().decided : t().approvals, href: listHref() };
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
    const at = position();
    return (
      <Pane
        detail
        ownHead
        label={rt().headTitle({ title: p.title, n: p.number })}
        back={back}
        scrollKey="admin-code-review"
        head={
          <Canvas label={rt().headTitle({ title: p.title, n: p.number })}>
            <ReviewQuestion review={review} codeHref={codeAreaHref({ sec: "code", id: p.codeId })} />
          </Canvas>
        }
        // the views of the review and the way to the other approvals, under the question (mockup tab bar)
        status={
          <Bar
            start={<Tabs label={rt().tabsLabel} items={review.tabs()} />}
            end={
              <Show when={at}>
                {(where) => (
                  <>
                    <Text type="meta" muted>
                      {rt().position({ i: where().index + 1, n: where().total })}
                    </Text>
                    <Button
                      variant="ghost"
                      icon="chevron-up"
                      label={rt().previous}
                      href={where().previous ?? undefined}
                      disabled={!where().previous}
                    />
                    <Button
                      variant="ghost"
                      icon="chevron-down"
                      label={rt().next}
                      href={where().next ?? undefined}
                      disabled={!where().next}
                    />
                  </>
                )}
              </Show>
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
  /** The list with its two views as its own tab bar (mockup `.bar.tabbar`: above the list, not across the review). */
  const listPane = () => (
    <Pane
      label={decidedList ? t().decided : t().approvals}
      width={open ? { min: 360, default: 380 } : undefined}
      scrollKey="admin-code-approvals"
    >
      <Canvas label={decidedList ? t().decided : t().approvals}>
        <div class="ca">
          <nav class="ca-tabbar" aria-label={t().approvals}>
            <div class="ca-btabs">
              <a href={codeAreaHref({ sec: "approvals" })} aria-current={decidedList ? undefined : "page"}>
                {rt().tabOpen}
                <Show when={summary?.approvals}>{(n) => <span class="ca-c">{n()}</span>}</Show>
              </a>
              <a href={codeAreaHref({ sec: "approvals", tab: "decided" })} aria-current={decidedList ? "page" : undefined}>
                {rt().tabDecided}
              </a>
            </div>
          </nav>
          <Show when={ok(decidedList ? props.decided : props.approvals)} fallback={<LoadFailed />}>
            <Show
              when={!decidedList}
              fallback={
                <Show
                  when={decided.length}
                  fallback={
                    <div class="ca-empty">
                      <span class="ca-ic" aria-hidden="true">
                        <i class="ti ti-history" />
                      </span>
                      <p class="ca-t1">{rt().emptyDecided}</p>
                    </div>
                  }
                >
                  <ul role="list" aria-label={t().decided}>
                    <For each={decided}>
                      {(entry) => (
                        <li>
                          <a
                            class="ca-lrow"
                            href={codeAreaHref({ sec: "approvals", id: entry.versionId })}
                            aria-current={query.id === entry.versionId ? "page" : undefined}
                          >
                            <span class="ca-body">
                              <span class="ca-t1">
                                {entry.title} · {rt().version({ n: entry.number })}
                              </span>
                              <span class="ca-t2">{decidedLine(entry)}</span>
                            </span>
                          </a>
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>
              }
            >
              <Show
                when={waiting.length}
                fallback={
                  <div class="ca-empty">
                    <span class="ca-ic" aria-hidden="true">
                      <i class="ti ti-inbox" />
                    </span>
                    <p class="ca-t1">{rt().emptyTitle}</p>
                    <Button href={codeAreaHref({ sec: "policy" })} icon="table-options">
                      {t().viewPolicy}
                    </Button>
                  </div>
                }
              >
                <p class="ca-lead">
                  {[
                    summary?.approvals ? t().nWaiting({ n: summary.approvals }) : t().nWaiting({ n: waiting.length }),
                    oldest() ? `${t().oldestWaits} ${ago(oldest()!)}` : null,
                    // the admin bar counts waiting approvals and open reports together; the reports are named here
                    summary?.reports ? `${summary.reports} ${t().openReports({ n: summary.reports })}` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                <ul role="list" aria-label={t().approvals}>
                  <For each={waiting}>
                    {(entry) => (
                      <li>
                        <a
                          class="ca-lrow"
                          href={codeAreaHref({ sec: "approvals", id: entry.versionId, after: query.after })}
                          aria-current={query.id === entry.versionId ? "page" : undefined}
                        >
                          <Avatar name={entry.author.name ?? t().unknownAuthor} decorative />
                          <span class="ca-body">
                            <span class="ca-t1">
                              {entry.title} ·{" "}
                              {entry.stat.first ? rt().versionFirst({ n: entry.number }) : rt().version({ n: entry.number })}
                            </span>
                            <span class="ca-t2">
                              {entry.author.name ?? t().unknownAuthor} · {ownerOf(entry)}
                            </span>
                            <Show when={entry.rows.length}>
                              <span class="ca-t3">
                                <For each={entry.rows}>
                                  {(row) => (
                                    <span class="ca-ask">
                                      <i class={`ti ti-${rowIcon(row)}`} aria-hidden="true" />
                                      {t().rowLabel({ row })}
                                    </span>
                                  )}
                                </For>
                              </span>
                            </Show>
                          </span>
                          <span class="ca-end">{ago(entry.submittedAt)}</span>
                        </a>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </Show>
          </Show>
        </div>
      </Canvas>
      <Show when={!decidedList && ok(props.approvals) && props.approvals.nextCursor}>
        {(cursor) => <Bar end={<Button href={codeAreaHref({ sec: "approvals", after: cursor() })}>{rt().loadMore}</Button>} />}
      </Show>
    </Pane>
  );

  return (
    <AdminWorkspace nav={props.nav} detail={open ? 560 : undefined} detailEmpty={{ icon: "inbox", text: rt().chooseApproval }}>
      {open ? (
        <Pane.Split>
          {listPane()}
          {reviewPane()}
        </Pane.Split>
      ) : (
        listPane()
      )}
      <Show when={review}>{(current) => <ReviewDialog review={current()} />}</Show>
    </AdminWorkspace>
  );
}
