import { formatRelative } from "@k2b/cloud/shared";
import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { Bar, Button, Canvas, Pane, Tabs, Text, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, Show } from "solid-js";
import type { CodeAdminApproval, CodeAdminApprovalDetail, CodeAdminDecided, CodeAdminSummary } from "../../../code/admin";
import { codeAreaHref } from "./area";
import { approvalPolicy, type CodeScreenBase, type Loaded, ok, ownerAppId, ownerLabel } from "./data";
import { LoadFailed, Missing, useCodeText } from "./parts";
import { type CodeReviewProps, type CodeReviewTab, createCodeReview, ReviewDialog } from "./review";
import { type CodeReviewMessages, codeReviewMessages } from "./review-messages";
import { ReviewQuestion, ReviewSections } from "./review-page.port";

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
    q: base.query.q,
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
    listHref: codeAreaHref({
      sec: "approvals",
      tab: detail.status === "pending" ? undefined : "decided",
      q: base.query.q,
      after: base.query.after,
    }),
    after: base.query.after,
  };
}

/** Port of code-freigabe-kompakt v6. The same list becomes the narrow rail beside a review. */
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
  const decided = ok(props.decided) ? props.decided.items : [];
  const listOf = (): readonly { versionId: string }[] => (decidedList ? decided : waiting);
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
  const listHref = () => codeAreaHref({ sec: "approvals", tab: decidedList ? "decided" : undefined, after: query.after, q: query.q });
  const open = Boolean(query.id);
  const position = () => {
    if (!detail) return null;
    const list = listOf();
    const index = list.findIndex((entry) => entry.versionId === detail.version.id);
    if (index < 0) return null;
    const at = (entry: { versionId: string } | undefined) =>
      entry ? codeAreaHref({ sec: "approvals", id: entry.versionId, after: query.after, q: query.q }) : null;
    return {
      index,
      total: decidedList ? list.length : Math.max(list.length, summary?.approvals ?? 0),
      previous: at(list[index - 1]),
      next: at(list[index + 1]),
    };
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
  const rows = createMemo(() => {
    const needle = search().trim().toLowerCase().split(/\s+/);
    const entries: (CodeAdminApproval | CodeAdminDecided)[] = decidedList ? decided : waiting;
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
        return { entry, done, version, reason, other, author, area, time, title, values, text };
      })
      .filter((row) => search() === query.q || needle.every((word) => row.text.includes(word)))
      .sort((a, b) => direction * collator.compare(a.values[column]!, b.values[column]!));
  });
  const next = () => (decidedList ? ok(props.decided) && props.decided.nextCursor : ok(props.approvals) && props.approvals.nextCursor);
  const listPane = () => (
    <Pane
      label={decidedList ? t().decided : t().approvals}
      width={open ? { min: 340, default: 420 } : undefined}
      scrollKey="admin-code-approvals"
      head={
        <Canvas label={t().approvals}>
          <div class="ca ca-toolbar">
            <nav aria-label={t().approvals}>
              <a href={codeAreaHref({ sec: "approvals", q: query.q })} aria-current={decidedList ? undefined : "page"}>
                {rt().tabOpen} <span>{summary?.approvals ?? waiting.length}</span>
              </a>
              <a href={codeAreaHref({ sec: "approvals", tab: "decided", q: query.q })} aria-current={decidedList ? "page" : undefined}>
                {rt().tabDecided} <span>{summary?.decisions}</span>
              </a>
            </nav>
            <form role="search" action="/admin/code" method="get">
              <input type="hidden" name="sec" value="approvals" />
              <Show when={decidedList}>
                <input type="hidden" name="tab" value="decided" />
              </Show>
              <input
                name="q"
                type="search"
                maxLength={100}
                aria-label={rt().searchApprovals}
                placeholder={rt().searchShort}
                value={search()}
                onInput={(e) => setSearch(e.currentTarget.value)}
              />
              <button type="submit" title={rt().searchAll} aria-label={rt().searchAll}>
                <i class="ti ti-search" aria-hidden="true" />
              </button>
            </form>
          </div>
        </Canvas>
      }
    >
      <Canvas label={decidedList ? t().decided : t().approvals} height="fill">
        <div class="ca ca-list">
          <Show when={!open && !decidedList && summary?.reports}>
            <a class="ca-reports" href={codeAreaHref({ sec: "code" })}>
              {summary?.reports} {t().openReports({ n: summary?.reports ?? 0 })}
            </a>
          </Show>
          <Show when={decidedList ? ok(props.decided) : ok(props.approvals)} fallback={<LoadFailed />}>
            <Show
              when={rows().length}
              fallback={
                <div class="ca-empty" role="status">
                  <Show
                    when={query.q || search()}
                    fallback={
                      <>
                        <p>{decidedList ? rt().emptyDecided : rt().emptyTitle}</p>
                        <Show when={!decidedList}>
                          <Button href={codeAreaHref({ sec: "policy" })}>{t().viewPolicy}</Button>
                        </Show>
                      </>
                    }
                  >
                    <p>{rt().noMatch}</p>
                    <Button href={codeAreaHref({ sec: "approvals", tab: decidedList ? "decided" : undefined })}>{rt().clearQuery}</Button>
                  </Show>
                </div>
              }
            >
              <table aria-label={decidedList ? t().decided : t().approvals}>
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
                <tbody>
                  <For each={rows()}>
                    {(row) => (
                      <tr
                        data-current={query.id === row.entry.versionId ? "" : undefined}
                        data-outcome={row.done?.revoked ? "revoked" : row.done?.outcome}
                      >
                        <td>
                          <a
                            aria-current={query.id === row.entry.versionId ? "page" : undefined}
                            href={codeAreaHref({ sec: "approvals", id: row.entry.versionId, after: query.after, q: query.q })}
                          >
                            <i aria-hidden="true" class="ti ti-file-code" />
                            <span title={row.title}>{row.title}</span>
                            <small>V{row.entry.number}</small>
                          </a>
                        </td>
                        <td title={row.version}>{row.entry.number}</td>
                        <td title={row.area}>{row.area}</td>
                        <td>{row.author}</td>
                        <td title={row.reason}>
                          <i
                            aria-hidden="true"
                            class={`ti ti-${row.done?.revoked ? "arrow-back-up" : row.done?.outcome === "approved" ? "circle-check" : row.done?.outcome === "changes_requested" ? "message" : row.done ? "circle-x" : "clock"}`}
                          />
                          {row.reason}
                          <span class="ca-by"> · {row.author}</span>
                        </td>
                        <td>{row.other}</td>
                        <td>
                          <time dateTime={row.time} title={row.time}>
                            <span class="ca-age">{ago(row.time)}</span>
                            <span class="ca-stamp">{stamp(row.time)}</span>
                          </time>
                        </td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </Show>
            <Show when={next()}>
              {(cursor) => (
                <Bar
                  end={
                    <Button
                      href={codeAreaHref({ sec: "approvals", after: cursor(), tab: decidedList ? "decided" : undefined, q: query.q })}
                    >
                      {rt().loadMore}
                    </Button>
                  }
                />
              )}
            </Show>
          </Show>
        </div>
      </Canvas>
    </Pane>
  );

  return (
    <AdminWorkspace nav={props.nav} detail={open ? 560 : undefined}>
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
