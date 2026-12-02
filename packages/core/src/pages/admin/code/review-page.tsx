import { formatRelative } from "@k2b/cloud/shared";
import { For, type JSX, Show } from "solid-js";
import { reloadCodeArea } from "./client";
import { type CodeReview, ReviewChanges, ReviewCodeSection, ReviewExtras, ReviewNotices } from "./review";

/**
 * The review of one version as an administrator's page (mockup cloud-dev/code-admin v13, `#approvals` and `#decided`):
 * the question as its head, then what the version does, why an admin decides, what changes, everything it may do,
 * and the two decisions at its foot. A decided version says what happened instead and has no decisions. It is a page
 * for administrators, not an inline approval card: chat, lists and panels keep Cloud's one `ApprovalFrame`.
 * Styles: `styles/code-approvals.port.css` (`.ca`). The screen places these parts in its Canvas.
 */

/** "[[Version 3]] von [[Urlaubsübersicht]] freigeben?": the marked words stand out, the Code's name leads to its page. */
const marked = (sentence: string, title: string, href: string): JSX.Element =>
  sentence
    .split(/\[\[|\]\]/)
    .map((part, index) => (index % 2 === 0 ? part : part === title ? <a href={href}>{part}</a> : <span class="ca-qmark">{part}</span>));

/** The head of the review: the question while it waits, what happened once decided, and who submitted it. */
export function ReviewQuestion(props: { review: CodeReview; codeHref: string }) {
  const review = props.review;
  const t = review.t;
  const p = review.props;
  const decision = () => p.decision;
  const mine = () => decision()?.byId === p.viewerId;
  const sentence = (): string => {
    if (!review.closed()) return t().question({ n: p.number, title: p.title });
    if (review.unknown()) return t().unknownSentence({ n: p.number });
    // A revoked approval overrides its historical decision (#4847).
    if (p.status === "revoked") return t().revokedSentence({ n: p.number });
    const done = decision();
    if (done) {
      const who = done.by;
      if (done.outcome === "approved") return mine() ? t().youApproved({ n: p.number }) : t().otherApproved({ who, n: p.number });
      if (done.outcome === "changes_requested") return mine() ? t().youChanges({ n: p.number }) : t().otherChanges({ who, n: p.number });
      return mine() ? t().youRejected({ n: p.number }) : t().otherRejected({ who, n: p.number });
    }
    if (p.status === "withdrawn") return t().withdrawnSentence({ who: p.recipient, n: p.number });
    return t().closedSentence({ n: p.number });
  };
  /** Once decided: what follows for the author and the running version; while open: who submitted it from where. */
  const sub = (): string => {
    if (!review.closed()) return p.byline;
    if (review.unknown()) return t().unknownWhy;
    if (p.status === "revoked") return t().afterRevoked;
    const done = decision();
    if (done?.outcome === "approved") return p.own ? t().afterApprovedSelf : t().afterApproved({ who: p.recipient });
    if (done?.outcome === "changes_requested")
      return p.own ? t().afterChangesSelf({ keep: review.keep() }) : t().afterChanges({ who: p.recipient, keep: review.keep() });
    if (done?.outcome === "rejected")
      return p.own
        ? t().afterRejectedSelf({ n: p.number, keep: review.keep() })
        : t().afterRejected({ who: p.recipient, n: p.number, keep: review.keep() });
    return p.status === "withdrawn" ? review.keep() : t().closedWhy;
  };
  return (
    <div class="ca ca-qhead">
      <h1 class="ca-q">{marked(sentence(), p.title, props.codeHref)}</h1>
      <p class="ca-qsub">
        <Show when={review.closed() && decision()}>{(done) => `${formatRelative(done().at, p.dateConfig)} · `}</Show>
        {sub()}
      </p>
    </div>
  );
}

/** The sections of the open view and, while the version waits, the decisions at the foot. */
export function ReviewSections(props: { review: CodeReview }) {
  const review = props.review;
  const t = review.t;
  const p = review.props;
  const model = () => p.readModel;
  const dedupe = (items: readonly { text: string; note?: string }[]) =>
    items.filter((row, index) => items.findIndex((other) => other.text === row.text && other.note === row.note) === index);
  const message = () => {
    const lost = review.unknown();
    if (lost?.text) return { label: t().unconfirmedMessage, text: lost.text, who: t().youCap };
    const done = p.decision;
    if (!done?.comment) return null;
    const mine = done.byId === p.viewerId;
    const label = mine ? (done.outcome === "rejected" ? t().yourReason : t().yourMessage) : t().theirMessage({ who: done.by });
    return { label, text: done.comment, who: mine ? t().youCap : done.by };
  };
  /** While open: why you decide; once approved: what was approved (by you or someone); else why an admin was asked. */
  const whyTitle = () => {
    if (!review.closed()) return t().whyYou;
    const done = p.decision;
    if (done?.outcome !== "approved") return t().whyAsked;
    return done.byId === p.viewerId ? t().whyDecided : t().whyApproved;
  };
  const what = () => review.explanation() ?? (model()?.description.state === "visible" ? model()?.description.text : null) ?? null;
  return (
    <div class="ca ca-page">
      <ReviewNotices review={review} />
      <Show when={review.closed() && message()}>
        {(note) => (
          <section class="ca-sec">
            <h2>{note().label}</h2>
            <p class="ca-text">{note().text}</p>
            <p class="ca-why">{note().who}</p>
          </section>
        )}
      </Show>
      <Show when={review.tab() === "overview"} fallback={<ReviewCodeSection review={review} />}>
        <section class="ca-sec">
          <h2>{t().whatItDoes}</h2>
          <Show
            when={what()}
            fallback={
              <>
                <p class="ca-text ca-muted">{review.explainFailed() ? t().explainFailed : t().noDescription}</p>
                <button type="button" class="ca-aibtn" disabled={review.explaining()} onClick={() => void review.explain()}>
                  <i class={`ti ti-${review.explainFailed() ? "refresh" : "sparkles"}`} aria-hidden="true" />
                  {review.explaining() ? t().explaining : review.explainFailed() ? t().explainRetry : t().explain}
                </button>
              </>
            }
          >
            {(text) => <p class="ca-text">{text()}</p>}
          </Show>
          <p class="ca-why">{(model()?.description.modelLabel ?? t().aiMark).replace(/^\s*✦\s*/, "")}</p>
        </section>
        <section class="ca-sec">
          <h2>{whyTitle()}</h2>
          <p class="ca-leadtext">{p.reasonPolicy}</p>
          <For each={p.why}>
            {(row) => (
              <div class="ca-risk">
                <i class={`ti ti-${rowIcon(row.row)}`} aria-hidden="true" />
                <div>
                  <p class="ca-r1">{t().rowReason({ row: row.row })}</p>
                  <p class="ca-r2">{t().rowConsequence({ row: row.row })}</p>
                  <Show when={row.source !== "default" && row.groups.length}>
                    <p class="ca-r3">{t().rowFromGroups({ groups: row.groups.join(", ") })}</p>
                  </Show>
                </div>
              </div>
            )}
          </For>
        </section>
        <Show when={review.mayRevoke()}>
          {/* Mockup `#decided`: taking back an approval; Core keeps no reason with it (#4884). */}
          <section class="ca-sec">
            <div class="ca-danger">
              <div class="ca-sp">
                <p class="ca-dt">{t().revokeSection}</p>
                <p class="ca-dx">{t().revokeSectionText({ n: p.number })}</p>
              </div>
              <button type="button" class="ca-btn" data-danger="" disabled={review.busy()} onClick={() => void review.revoke()}>
                {t().revokeAction}
              </button>
            </div>
          </section>
        </Show>
        <ReviewChanges review={review} />
        <Show when={model()}>
          {(readModel) => (
            <section class="ca-sec">
              <h2>{t().mayDo({ n: p.number })}</h2>
              <dl class="ca-facts">
                <dt>{t().factRunsAs}</dt>
                <dd>{p.runsAs}</dd>
                <Show when={readModel().timing.items.length}>
                  <dt>{t().factWhen}</dt>
                  <For each={dedupe(readModel().timing.items)}>{(row) => <dd>{row.note ? `${row.text} · ${row.note}` : row.text}</dd>}</For>
                </Show>
                <dt>{t().factMay}</dt>
                <Show when={readModel().mayDo.items.length} fallback={<dd>{t().mayNothing}</dd>}>
                  <For each={dedupe(readModel().mayDo.items)}>{(row) => <dd>{row.note ? `${row.text} · ${row.note}` : row.text}</dd>}</For>
                </Show>
                <Show when={readModel().mayDo.moreText}>{(more) => <dd>{more()}</dd>}</Show>
                <dt>{t().factAi}</dt>
                <dd>{p.ai ? t().yes : t().no}</dd>
              </dl>
            </section>
          )}
        </Show>
        <ReviewExtras review={review} />
      </Show>
      <Show when={!review.closed()}>
        <div class="ca-deck">
          <button
            type="button"
            class="ca-btn"
            data-primary=""
            // While the decision dialog is open the approval waits for it, as Cloud's approval card does.
            disabled={!!review.unavailable() || review.busy() || review.dialog()}
            onClick={() => void review.approve()}
          >
            <i class="ti ti-check" aria-hidden="true" />
            {t().approve({ n: p.number })}
          </button>
          <button type="button" class="ca-btn" disabled={!!review.unavailable() || review.busy()} onClick={() => review.ask()}>
            {t().rejectOrChange}
          </button>
          <span class="ca-why">{review.unavailable() ?? review.keep()}</span>
        </div>
      </Show>
      <Show when={review.unknown()}>
        <div class="ca-deck">
          <button type="button" class="ca-btn" onClick={() => reloadCodeArea()}>
            {t().checkState}
          </button>
        </div>
      </Show>
    </div>
  );
}

/** The sign of the policy row an admin is asked for, as in the list. */
export const rowIcon = (row: string): string =>
  ({
    silent_shared: "eye",
    internet: "world",
    ai: "sparkles",
    ai_chat_you: "message",
    public_routes: "world-www",
    owner_data: "users",
    silent_draft: "pencil",
    silent_you: "user",
    read: "book",
    ask_sends: "send",
    ask_deletes: "trash",
    ask_cannot_undo: "arrow-back-up",
    ask_involves_people: "users-group",
    ask_changes_access: "lock-access",
    ask_keeps_working: "repeat",
    ask_sensitive: "shield-lock",
    ask_app_asks: "apps",
  })[row] ?? "lock";
