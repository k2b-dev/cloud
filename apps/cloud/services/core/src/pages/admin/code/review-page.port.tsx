import { formatRelative } from "@k2b/cloud/shared";
import { refreshCurrentPath } from "@k2b/ssr/nav";
import { Button, Check, Empty, Failed, Illustration, Tabs, VirtualTableBody } from "@k2b/ui/v2";
import { createMemo, createSignal, type JSX, Show } from "solid-js";
import { codeAreaHref } from "./area";
import { VersionComparison } from "./automations.port";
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

function AccessTable(props: { review: CodeReview }) {
  const review = props.review,
    t = review.t,
    p = review.props;
  const [query, setQuery] = createSignal("");
  const rows = createMemo(() => {
    const list: { label: string; area: string; impact: string; file?: string; line?: number }[] = [];
    for (const entry of p.access)
      list.push({
        ...entry,
        label: entry.kind === "query" ? t().readLabel : entry.policyRow ? review.ta().rowLabel({ row: entry.policyRow }) : t().actLabel,
        impact: [entry.title, entry.policyRow ? t().rowConsequence({ row: entry.policyRow }) : ""].filter(Boolean).join(" · "),
      });
    for (const route of p.pages)
      list.push({
        ...route,
        label: t().pageLabel,
        area: route.method + " " + route.path,
        impact: [
          route.public ? t().publicPage : t().privatePage,
          route.ownerData ? t().rowConsequence({ row: "owner_data" }) : "",
          route.scripts ? t().rowConsequence({ row: "page_scripts" }) : "",
        ]
          .filter(Boolean)
          .join(" · "),
      });
    for (const secret of p.secrets) list.push({ label: t().secret, area: secret.name, impact: secret.origin + secret.pathPrefix });
    if (p.database) list.push({ label: t().database, area: p.runsAs, impact: t().databaseAccess });
    for (const rule of p.why) {
      if (rule.source === "default" && p.access.some((entry) => entry.policyRow === rule.row)) continue;
      const script = rule.row === "page_scripts" ? p.pages.find((page) => page.scripts) : undefined;
      list.push({
        label: review.ta().rowLabel({ row: rule.row }),
        area: rule.groups.length ? t().rowFromGroups({ groups: rule.groups.join(", ") }) : p.runsAs,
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
          impact: [fact.text, fact.note].filter(Boolean).join(" · "),
        });
    // The reviewed version is a snapshot. Repeated grants stay distinct and keep their original place across searches.
    return list.map((row, position) => ({
      ...row,
      key: `${p.versionId}:${position}`,
      search: [row.label, row.area, row.impact, row.file && row.line ? row.file + ":" + row.line : ""].join(" ").toLowerCase(),
    }));
  });
  const lengths = createMemo(
    () => new Map(p.files?.map((file) => [file.path, file.lines.reduce((n, line) => (line.kind === "del" ? n : n + 1), 0)])),
  );
  const filtered = createMemo(() => {
    const term = query().trim().toLowerCase();
    return term ? rows().filter((row) => row.search.includes(term)) : rows();
  });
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
          <div role="status">
            <Show when={p.readModel} fallback={<Failed text={t().accessFailed} onRetry={() => void refreshCurrentPath()} />}>
              <Show when={rows().length} fallback={<Empty illustration={<Illustration name="done" />} text={t().noAccessAsked} />}>
                <Empty
                  illustration={<Illustration name="search" />}
                  text={t().noMatch}
                  inlineAction={{ label: t().clearQuery, onClick: () => setQuery("") }}
                />
              </Show>
            </Show>
          </div>
        }
      >
        <table aria-label={t().accessHeading} aria-rowcount={filtered().length + 1}>
          <thead>
            <tr>
              <th scope="col">{t().accessLabel}</th>
              <th scope="col">{t().impact}</th>
              <th scope="col">{t().source}</th>
            </tr>
          </thead>
          <VirtualTableBody
            items={filtered()}
            rowKey={(row) => row.key}
            columns={3}
            // The longer policy explanations wrap separately from grants with a source location.
            estimate={(row) => (row.file ? 64 : 88)}
            row={(row) => {
              const source = () => {
                const { file, line } = row();
                return file && line && (lengths().get(file) ?? 0) >= line ? { file, line } : undefined;
              };
              return (
                <tr>
                  <td>{row().label}</td>
                  <td>
                    {row().impact}
                    <small>{row().area}</small>
                  </td>
                  <td>
                    <Show when={source()}>
                      {(target) => (
                        <button class="ca-link" type="button" onClick={() => review.jump(target().file, target().line)}>
                          <span data-code-source-region="admin-approval">
                            {target().file}:{target().line}
                          </span>
                          <i class="ti ti-arrow-up-right" aria-hidden="true" />
                        </button>
                      )}
                    </Show>
                  </td>
                </tr>
              );
            }}
          />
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
        <Show
          when={review.tab() === "overview"}
          fallback={
            <Show when={review.tabs().length > 2}>
              <Tabs label={t().tabDiff} items={review.tabs().slice(1)} />
            </Show>
          }
        >
          <VersionComparison
            versionId={p.versionId}
            number={p.number}
            active={p.activeVersion}
            pending={p.status === "pending"}
            summary={p.summary}
            explanation={model()?.description.text ?? p.explanation}
            modelLabel={model()?.description.modelLabel}
            restricted={model()?.description.state === "restricted"}
          />
        </Show>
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
              {fact(t().area, p.scope)}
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
                <Button variant="ghost" danger icon="arrow-back-up" disabled={review.busy()} onClick={() => void review.revoke()}>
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
            <Button variant="ghost" danger disabled={!review.mayDecide() || review.busy()} onClick={() => void review.ask("reject")}>
              {t().reject}
            </Button>
            <Button variant="secondary" disabled={!review.mayDecide() || review.busy()} onClick={() => void review.ask("changes")}>
              {t().requestChanges}
            </Button>
            <Button
              variant="primary"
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
