import { formatRelative } from "@k2b/cloud/shared";
import { Button, Check } from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, Show } from "solid-js";
import { codeAreaHref } from "./area";
import { reloadCodeArea } from "./client";
import { type CodeReview, ReviewChanges, ReviewCodeSection, ReviewExtras, ReviewNotices } from "./review";

/** The active version and the administrative decision are separate facts. */
function DecisionStatus(props: { review: CodeReview; codeHref: string }) {
  const review = props.review;
  const t = review.t;
  const p = review.props;
  const decision = () => p.decision;
  const mine = () => decision()?.byId === p.viewerId;
  const sentence = (): string => {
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
  const running = () => p.state === "active" && p.activeVersion === p.number;
  const updating = () => p.activationState && !["failed", "cancelled", "active"].includes(p.activationState);
  const failed = () => review.arrival()?.updateFailed || p.activationState === "failed" || p.activationState === "cancelled";
  return (
    <div class="ca-result">
      <strong>
        <i
          aria-hidden="true"
          class={`ti ti-${p.status === "approved" ? "circle-check" : p.status === "revoked" ? "arrow-back-up" : "info-circle"}`}
        />
        {sentence().replaceAll("[[", "").replaceAll("]]", "")}
      </strong>
      <p>
        <Show when={decision()}>{(done) => `${formatRelative(done().at, p.dateConfig)} · `}</Show>
        <Show when={p.status === "approved"} fallback={sub()}>
          {running()
            ? t().activeLabel
            : updating()
              ? t().updatePending
              : failed()
                ? t().updateFailed
                : p.state === "paused"
                  ? t().pausedLabel
                  : sub()}
          <Show when={!running()}>
            {" "}
            · <a href={props.codeHref}>{t().openCode}</a>
          </Show>
          <Show when={updating()}>
            <Button variant="ghost" icon="refresh" onClick={() => reloadCodeArea()}>
              {t().checkState}
            </Button>
          </Show>
        </Show>
      </p>
    </div>
  );
}

export function ReviewQuestion(props: { review: CodeReview; codeHref: string }) {
  const review = props.review,
    t = review.t,
    p = review.props;
  const explain = () => {
    if (review.showExplanation() && !review.explainFailed()) {
      review.setShowExplanation(false);
      return;
    }
    review.setShowExplanation(true);
    if (!review.explanation() && p.readModel?.description.state !== "restricted") void review.explain();
  };
  return (
    <div data-port="code-review-head" class="ca ca-qhead">
      <span class="ca-sign">
        <i class="ti ti-file-code" aria-hidden="true" />
      </span>
      <div class="ca-subject">
        <h1>
          <a title={p.title} href={props.codeHref}>
            {p.title}
          </a>
        </h1>
        <p title={p.scope}>
          {p.scope} · {t().version({ n: p.number })}
        </p>
      </div>
      <button
        class="ca-explain"
        type="button"
        aria-expanded={review.showExplanation()}
        aria-label={t().explainWith}
        disabled={review.explaining()}
        onClick={explain}
      >
        <i class="ti ti-sparkles" aria-hidden="true" />
        <span>{review.explaining() ? t().explaining : t().explainWith}</span>
      </button>
    </div>
  );
}

function AccessTable(props: { review: CodeReview }) {
  const review = props.review,
    t = review.t,
    p = review.props;
  const [query, setQuery] = createSignal("");
  const rows = createMemo(() => {
    const list: { label: string; area: string; impact: string; icon: string; file?: string; line?: number }[] = [];
    for (const entry of p.access)
      list.push({
        ...entry,
        label: entry.kind === "query" ? t().readLabel : entry.policyRow ? review.ta().rowLabel({ row: entry.policyRow }) : t().actLabel,
        icon: entry.kind === "query" ? "eye" : "pencil",
        impact: [entry.title, entry.policyRow ? t().rowConsequence({ row: entry.policyRow }) : ""].filter(Boolean).join(" · "),
      });
    for (const route of p.pages)
      list.push({
        ...route,
        label: t().pageLabel,
        area: route.method + " " + route.path,
        icon: "world",
        impact: [
          route.public ? t().publicPage : t().privatePage,
          route.ownerData ? t().rowConsequence({ row: "owner_data" }) : "",
          route.scripts ? t().rowConsequence({ row: "page_scripts" }) : "",
        ]
          .filter(Boolean)
          .join(" · "),
      });
    for (const secret of p.secrets)
      list.push({ label: t().secret, area: secret.name, icon: "key", impact: secret.origin + secret.pathPrefix });
    if (p.database) list.push({ label: t().database, area: p.runsAs, icon: "database", impact: t().databaseAccess });
    for (const rule of p.why) {
      if (rule.source === "default" && p.access.some((entry) => entry.policyRow === rule.row)) continue;
      const script = rule.row === "page_scripts" ? p.pages.find((page) => page.scripts) : undefined;
      list.push({
        label: review.ta().rowLabel({ row: rule.row }),
        area: rule.groups.length ? t().rowFromGroups({ groups: rule.groups.join(", ") }) : p.runsAs,
        icon: rowIcon(rule.row),
        impact: [t().rowReason({ row: rule.row }), t().rowConsequence({ row: rule.row })].join(" "),
        file: script?.file,
        line: script?.line,
      });
    }
    if (!p.access.length)
      for (const fact of p.readModel?.mayDo.items ?? [])
        list.push({
          label: t().factMay,
          area: fact.app ?? p.runsAs,
          icon: "key",
          impact: [fact.text, fact.note].filter(Boolean).join(" · "),
        });
    return list;
  });
  const lengths = createMemo(
    () => new Map(p.files?.map((file) => [file.path, file.lines.reduce((n, line) => (line.kind === "del" ? n : n + 1), 0)])),
  );
  const filtered = () =>
    rows().filter((r) =>
      [r.label, r.area, r.impact, r.file && r.line ? r.file + ":" + r.line : ""]
        .join(" ")
        .toLowerCase()
        .includes(query().trim().toLowerCase()),
    );
  return (
    <section class="ca-access">
      <div class="ca-heading">
        <h2>{t().accessHeading}</h2>
        <input
          type="search"
          aria-label={t().searchAccess}
          placeholder={t().searchAccess}
          value={query()}
          onInput={(e) => setQuery(e.currentTarget.value)}
        />
      </div>
      <Show
        when={filtered().length}
        fallback={
          <p role="status">
            {!p.readModel ? review.ta().notLoaded : rows().length ? t().noMatch : t().mayNothing}{" "}
            <Show when={query()}>
              <Button variant="ghost" onClick={() => setQuery("")}>
                {t().clearQuery}
              </Button>
            </Show>
          </p>
        }
      >
        <table aria-label={t().accessHeading}>
          <thead>
            <tr>
              <th scope="col">{t().accessLabel}</th>
              <th scope="col">{t().area}</th>
              <th scope="col">{t().impact}</th>
              <th scope="col">{t().source}</th>
            </tr>
          </thead>
          <tbody>
            <For each={filtered()}>
              {(row) => (
                <tr>
                  <td>
                    <span class="ca-op">
                      <i class={`ti ti-${row.icon}`} aria-hidden="true" />
                      {row.label}
                    </span>
                  </td>
                  <td>{row.area}</td>
                  <td>{row.impact}</td>
                  <td>
                    <Show when={row.file && row.line && (lengths().get(row.file) ?? 0) >= row.line}>
                      <button class="ca-link" type="button" onClick={() => review.jump(row.file!, row.line!)}>
                        <span>
                          {row.file}:{row.line}
                        </span>
                        <i class="ti ti-arrow-up-right" aria-hidden="true" />
                      </button>
                    </Show>
                  </td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </Show>
    </section>
  );
}

export function ReviewSections(props: { review: CodeReview }) {
  const review = props.review,
    t = review.t,
    p = review.props;
  const model = () => p.readModel;
  const fact = (label: string, value: JSX.Element) => (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
  const message = () => {
    const lost = review.unknown();
    if (lost?.text) return { label: t().unconfirmedMessage, text: lost.text, who: t().youCap };
    const done = p.decision;
    if (!done?.comment) return null;
    const mine = done.byId === p.viewerId;
    const label = mine ? (done.outcome === "rejected" ? t().yourReason : t().yourMessage) : t().theirMessage({ who: done.by });
    return { label, text: done.comment, who: mine ? t().youCap : done.by };
  };
  return (
    <div data-port="code-review" class="ca ca-page">
      <div class="ca-scroll" data-view={review.tab()}>
        <ReviewNotices review={review} />
        <Show when={review.showExplanation()}>
          <section class="ca-ai">
            <h2>{t().explanationHeading}</h2>
            <p>
              {review.explaining()
                ? t().explaining
                : review.explainFailed()
                  ? t().explainFailed
                  : (review.explanation() ?? t().noDescription)}
            </p>
            <Show when={review.explainFailed()}>
              <Button onClick={() => void review.explain()}>{t().explainRetry}</Button>
            </Show>
            <small>{model()?.description.modelLabel ?? t().aiMark}</small>
          </section>
        </Show>
        <Show when={review.closed() && message()}>
          {(note) => (
            <section class="ca-sec">
              <h2>{note().label}</h2>
              <p class="ca-text">{note().text}</p>
              <p class="ca-why">{note().who}</p>
            </section>
          )}
        </Show>
        <Show
          when={review.tab() === "overview"}
          fallback={
            <>
              <ReviewCodeSection review={review} />
              <Show when={review.tab() === "diff"}>
                <ReviewChanges review={review} />
              </Show>
            </>
          }
        >
          <AccessTable review={review} />
          <section class="ca-sec">
            <h2>{t().execution}</h2>
            <dl class="ca-facts">
              <Show when={p.pages.length}>
                {fact(t().pagesLabel, [...new Set(p.pages.map((r) => (r.public ? t().publicPage : t().privatePage)))].join(" · "))}
              </Show>
              {fact(t().factRunsAs, p.personal ? p.runsAs : `${t().serviceName} · ${p.runsAs}`)}
              <Show when={model()?.timing.items.length}>
                {fact(
                  t().trigger,
                  [...new Set(model()?.timing.items.map((x) => [x.text, x.note].filter(Boolean).join(" · "))), model()?.timing.moreText]
                    .filter(Boolean)
                    .join(" · "),
                )}
              </Show>
              {fact(t().internetLabel, p.internet.join(", ") || t().noneLabel)}
              {fact(t().aiLabel, p.ai ? t().yes : t().no)}
              {fact(t().byAuthor, `${p.recipient} · ${formatRelative(p.submittedAt, p.dateConfig)}`)}
            </dl>
            <p class="ca-why">{p.reasonPolicy}</p>
            <Show when={model()?.assurance}>
              <p class="ca-why">{model()?.assurance}</p>
            </Show>
          </section>
          <ReviewExtras review={review} />
        </Show>
      </div>
      <footer class="ca-deck">
        <Show
          when={!review.closed()}
          fallback={
            <>
              <DecisionStatus review={review} codeHref={codeAreaHref({ sec: "code", id: p.codeId })} />
              <Show when={review.mayRevoke()}>
                <Button variant="ghost" icon="arrow-back-up" disabled={review.busy()} onClick={() => void review.revoke()}>
                  {t().revokeAction}
                </Button>
              </Show>
              <Show when={review.unknown()}>
                <Button onClick={() => reloadCodeArea()}>{t().checkState}</Button>
              </Show>
            </>
          }
        >
          <Show when={review.unavailable()}>{(text) => <p class="ca-why">{text()}</p>}</Show>
          <Show when={p.replaceVersionId && review.mayDecide()}>
            <Check
              label={t().replaceVersion({ before: p.activeVersion!, n: p.number })}
              checked={review.replace()}
              disabled={review.busy()}
              onChange={(v) => review.setReplace(v)}
            />
          </Show>
          <div class="ca-actions">
            <Button variant="ghost" disabled={!review.mayDecide() || review.busy()} onClick={() => void review.ask("reject")}>
              {t().reject}
            </Button>
            <Button variant="secondary" disabled={!review.mayDecide() || review.busy()} onClick={() => void review.ask("changes")}>
              {t().requestChanges}
            </Button>
            <Button
              variant="primary"
              icon="check"
              disabled={!review.mayDecide() || review.busy() || review.dialog()}
              onClick={() => void review.approve()}
            >
              {p.replaceVersionId ? (review.replace() ? t().approveUpdate : t().approveOnly) : t().approve({ n: p.number })}
            </Button>
          </div>
        </Show>
      </footer>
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
