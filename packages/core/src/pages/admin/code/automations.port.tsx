import { Button, tipText, useLocale } from "@k2b/ui/v2";
import { createSignal, For, onCleanup, Show } from "solid-js";
import { z } from "zod";
import type { CodeAdminSummary } from "../../../code/admin";
import { type CodeAreaQuery, codeAreaHref } from "./area";
import { postCodeAdmin } from "./client";
import { useCodeText } from "./parts";
import { codeReviewMessages } from "./review-messages";
export function AutomationMark(props: { app?: string | null }) {
  const icon = () =>
    props.app === "mail"
      ? "mail"
      : props.app === "spaces"
        ? "calendar"
        : props.app === "grids"
          ? "table"
          : props.app === "pulse"
            ? "chart-line"
            : "file-code";
  return (
    <span data-port="automation-mark" class="ca-sign" data-app={props.app ?? undefined}>
      <i class={`ti ti-${icon()}`} aria-hidden="true" />
    </span>
  );
}

export function AutomationTitle(props: { title: string; app?: string | null; scope: string; back: string; state: string }) {
  const t = useCodeText();
  return (
    <div data-port="code-review-head" class="ca ca-qhead">
      <Button icon="arrow-left" variant="ghost" label={t().sectionLabel({ s: "code" })} href={props.back} />
      <AutomationMark app={props.app} />
      <div class="ca-subject">
        <h1 title={props.title}>{props.title}</h1>
        <p title={props.scope}>{props.scope}</p>
      </div>
      <span class="ca-state" data-state={props.state}>
        <i class={props.state === "active" ? "ti ti-circle-check" : "ti ti-circle"} aria-hidden="true" />{" "}
        {t().statusLabel({ s: props.state })}
      </span>
    </div>
  );
}

export function AutomationToolbar(props: { summary: CodeAdminSummary | null; query: CodeAreaQuery; approvals?: boolean }) {
  const t = useCodeText(),
    locale = useLocale(),
    q = props.query;
  const tabs = () => [
    {
      label: t().allItems,
      n: props.summary?.codes,
      active: !props.approvals && !q.view && q.status !== "paused",
      href: codeAreaHref({ sec: "code", q: q.q }),
    },
    { label: t().approvals, n: props.summary?.approvals, active: props.approvals, href: codeAreaHref({ sec: "approvals", q: q.q }) },
    {
      label: t().statusLabel({ s: "paused" }),
      n: props.summary?.paused,
      active: q.status === "paused" && !q.view,
      href: codeAreaHref({ sec: "code", status: "paused", q: q.q }),
    },
    {
      label: t().reportList,
      n: props.summary?.reports,
      active: q.view === "reports",
      href: codeAreaHref({ sec: "code", view: "reports", q: q.q }),
    },
  ];
  return (
    <div data-port="automation-toolbar" class="ca ca-toolbar">
      <nav aria-label={t().sectionLabel({ s: "code" })}>
        <For each={tabs()}>
          {(item) => (
            <a href={item.href} aria-current={item.active ? "page" : undefined}>
              {item.label} <span>{item.n?.toLocaleString(locale())}</span>
            </a>
          )}
        </For>
      </nav>
    </div>
  );
}

export function AutomationSearch(props: {
  summary?: CodeAdminSummary | null;
  query: CodeAreaQuery;
  approvals?: boolean;
  decided?: boolean;
  search: string;
  onSearch: (value: string) => void;
  filters?: () => void;
}) {
  const t = useCodeText(),
    locale = useLocale(),
    q = props.query;
  const r = () => codeReviewMessages.resolve([locale()]).t;
  return (
    <div data-port="automation-toolbar" class="ca ca-toolbar">
      <div class="ca-tools">
        <form role="search" action="/admin/code" method="get" data-nav-replace>
          <input type="hidden" name="sec" value={props.approvals ? "approvals" : "code"} />
          <Show when={props.decided}>
            <input type="hidden" name="tab" value="decided" />
          </Show>
          <Show when={q.status}>
            <input type="hidden" name="status" value={q.status} />
          </Show>
          <Show when={q.app}>
            <input type="hidden" name="app" value={q.app} />
          </Show>
          <Show when={q.view}>
            <input type="hidden" name="view" value={q.view} />
          </Show>
          <input
            name="q"
            type="search"
            maxLength={100}
            aria-label={props.approvals ? r().searchApprovals : t().automationSearch}
            placeholder={t().automationHint}
            value={props.search}
            onInput={(e) => props.onSearch(e.currentTarget.value)}
          />
          <button type="submit" aria-label={r().searchAll} data-k2-tip={tipText()}>
            <i class="ti ti-search" aria-hidden="true" />
          </button>
        </form>
        <Show when={props.filters}>
          <Button variant="ghost" icon="adjustments-horizontal" label={t().refineList} onClick={props.filters} />
        </Show>
        <Show when={props.approvals}>
          <a
            class="ca-decided"
            aria-current={props.decided ? "page" : undefined}
            href={codeAreaHref({ sec: "approvals", tab: props.decided ? undefined : "decided", q: q.q })}
          >
            <i class="ti ti-history" aria-hidden="true" /> {props.decided ? r().tabOpen : r().tabDecided}{" "}
            {props.decided ? props.summary?.approvals : props.summary?.decisions}
          </a>
        </Show>
      </div>
    </div>
  );
}

/** The description is supplied by the author. A generated explanation is always a separate, explicit action. */
export function VersionComparison(props: {
  active: number | null;
  versionId?: string;
  number?: number;
  pending: boolean;
  summary?: string | null;
  explanation?: string | null;
  modelLabel?: string;
  restricted?: boolean;
}) {
  const locale = useLocale(),
    ta = useCodeText(),
    t = () => codeReviewMessages.resolve([locale()]).t;
  const [showExplanation, setShowExplanation] = createSignal(false);
  const [explanation, setExplanation] = createSignal(props.explanation);
  // Generating an explanation is an explicit action, including on an already decided version.
  const [explaining, setExplaining] = createSignal(false);
  const [explainFailed, setExplainFailed] = createSignal(false);
  const explainAbort = new AbortController();
  onCleanup(() => explainAbort.abort());
  const explain = async () => {
    if (!props.versionId || props.restricted || explaining()) return;
    setExplaining(true);
    setExplainFailed(false);
    try {
      const result = await postCodeAdmin("explain", { versionId: props.versionId }, z.object({ text: z.string() }), explainAbort.signal);
      setExplanation(result.text);
    } catch {
      if (!explainAbort.signal.aborted) setExplainFailed(true);
    } finally {
      setExplaining(false);
    }
  };

  const toggle = () => {
    if (showExplanation() && !explainFailed()) {
      setShowExplanation(false);
      return;
    }
    setShowExplanation(true);
    if (!explanation()) void explain();
  };
  return (
    <div data-port="code-version-summary" class="ca ca-intro">
      <div class="ca-switch">
        <div>
          <small>{ta().currentLabel}</small>
          <strong>{props.active ? t().version({ n: props.active }) : t().inactiveLabel}</strong>
        </div>
        <Show when={props.number && props.active !== props.number}>
          <i class="ti ti-arrow-right" aria-hidden="true" />
          <div>
            <small>{props.pending ? ta().forApproval : ta().reviewLabel}</small>
            <strong>{t().version({ n: props.number! })}</strong>
          </div>
        </Show>
        <Show when={props.versionId}>
          <button
            class="ca-explain"
            type="button"
            aria-expanded={showExplanation()}
            aria-label={t().explainWith}
            disabled={explaining()}
            onClick={toggle}
          >
            <i class="ti ti-sparkles" aria-hidden="true" />
            <span>{explaining() ? t().explaining : t().explainWith}</span>
          </button>
        </Show>
      </div>
      <Show when={props.summary}>{(summary) => <p class="ca-summary">{summary()}</p>}</Show>
      <Show when={showExplanation()}>
        <section class="ca-ai">
          <h2>{t().explanationHeading}</h2>
          <p>{explaining() ? t().explaining : explainFailed() ? t().explainFailed : (explanation() ?? t().noDescription)}</p>
          <Show when={explainFailed()}>
            <Button onClick={() => void explain()}>{t().explainRetry}</Button>
          </Show>
          <small>{props.modelLabel ?? t().aiMark}</small>
        </section>
      </Show>
    </div>
  );
}
