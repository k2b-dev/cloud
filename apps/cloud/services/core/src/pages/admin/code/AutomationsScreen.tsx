import { formatDateTime, formatRelative } from "@k2b/cloud/shared";
import { codeRunName } from "@k2b/cloud/ssr/code-page/targets";
import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { swapPage } from "@k2b/ssr/nav";
import {
  type Action,
  Bar,
  Button,
  Canvas,
  Chip,
  Dialog,
  Digest,
  Empty,
  Facts,
  Failed,
  FilterBar,
  Illustration,
  Notice,
  Pane,
  Progress,
  Row,
  Section,
  SectionSearch,
  Text,
  type TwoActions,
  useLocale,
  useToast,
  VirtualTableBody,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, Show } from "solid-js";
import { z } from "zod";
import type { CodeAdminCode, CodeAdminCodeDetail } from "../../../code/admin";
import type { CodePageReport, CodePageReportPage } from "../../../code/page-report-contracts";
import { CodePageReportPageSchema } from "../../../code/page-report-contracts";
import StateWord from "../_area/StateWord";
import { type ApprovalsScreenProps, createApprovalPanes } from "./ApprovalsScreen";
import { codeAreaHref, reviewAddress } from "./area";
import { AutomationTabs } from "./automation-frame";
import { AutomationMark, AutomationSearch, AutomationTitle, AutomationToolbar, VersionComparison } from "./automations.port";
import { CodeAdminRequestError, postCodeAdmin, reloadCodeArea } from "./client";
import { type CodeScreenBase, type Loaded, ok, ownerAppId, ownerLabel, statusText } from "./data";
import { createDatabaseDelete, databaseExportHref } from "./database";
import { createAutomations } from "./list-pages";
import { codeListHref, codeListQuery } from "./list-query";
import { LoadFailed, Missing, useCodeText } from "./parts";
import { CodeRefusal } from "./refusal";
import { codePageReportMessages } from "./report-messages";
import { codeReviewMessages } from "./review-messages";

export type AutomationsScreenProps = ApprovalsScreenProps & {
  codes: Loaded<{ items: CodeAdminCode[]; total: number; owners: number; nextCursor: string | null }>;
  code: Loaded<CodeAdminCodeDetail>;
  reports?: Loaded<CodePageReportPage>;
};

const mb = (bytes: number, locale: string) =>
  new Intl.NumberFormat(locale, { minimumFractionDigits: 0, maximumFractionDigits: 1 }).format(bytes / 1048576);

/** Pause or resume one automation: Cloud admins may pause any; resuming rechecks the active version's approval. */
function createPause(code: { id: string; title: string; paused: boolean }) {
  const t = useCodeText();
  const [busy, setBusy] = createSignal(false);
  const [failure, setFailure] = createSignal<string | null>(null);
  const change = async () => {
    const paused = !code.paused;
    const confirmed = await Dialog.confirm({
      title: paused ? t().pauseTitle({ title: code.title }) : t().resumeTitle({ title: code.title }),
      description: paused ? t().pauseBody : t().resumeBody,
      confirm: paused ? t().pause : t().resume,
      cancel: t().cancel,
    });
    if (!confirmed) return;
    setBusy(true);
    setFailure(null);
    try {
      await postCodeAdmin("pause", { codeId: code.id, paused }, z.object({ state: z.enum(["paused", "active"]) }));
      reloadCodeArea();
    } catch (error) {
      setBusy(false);
      setFailure(
        !(error instanceof CodeAdminRequestError) || error.status < 400 || error.status >= 500
          ? `${t().unknownTitle} ${t().reload}`
          : error.status === 409 && !paused
            ? error.code === "code_policy_never" || error.code === "code_sends_not_yet"
              ? t().resumeForbidden
              : error.code === "code_approval_required" || error.code === "code_approval_revoked" || error.code === "code_hash_mismatch"
                ? t().resumeRefused
                : t().pauseFailed
            : t().pauseFailed,
      );
    }
  };
  return { busy, failure, change };
}

/** Open reports on the pages of one automation, newest first; "Mark done" tells the person who filed it. */
function Reports(props: { codeId: string; page: CodePageReportPage; dateConfig: CodeScreenBase["dateConfig"] }) {
  const locale = useLocale();
  const t = () => codePageReportMessages.resolve([locale()]).t;
  const toast = useToast();
  const [items, setItems] = createSignal<CodePageReport[]>(props.page.items);
  const [cursor, setCursor] = createSignal(props.page.nextCursor);
  const [busy, setBusy] = createSignal<string | null>(null);
  const resolve = async (report: CodePageReport) => {
    setBusy(report.id);
    try {
      await postCodeAdmin(
        "reports/resolve",
        { codeId: props.codeId, reportId: report.id },
        z.object({ state: z.literal("resolved"), resolvedAt: z.string() }),
      );
      // The canonical read counts and lists again, the admin bar included.
      reloadCodeArea();
    } catch {
      setBusy(null);
      toast(t().resolveFailed, { status: "bad" });
    }
  };
  const more = async () => {
    const after = cursor();
    if (!after) return;
    try {
      const page = await postCodeAdmin("reports/list", { codeId: props.codeId, state: "open", cursor: after }, CodePageReportPageSchema);
      setItems((current) => [...current, ...page.items.filter((item) => !current.some((known) => known.id === item.id))]);
      setCursor(page.nextCursor);
    } catch {
      toast(t().moreFailed, { status: "bad", retry: () => void more() });
    }
  };
  return (
    <Section
      icon="flag"
      title={t().title}
      count={cursor() ? t().openMore({ n: items().length }) : items().length}
      summary={t().description}
      more={cursor() ? { label: t().more, onClick: () => void more() } : undefined}
    >
      <For each={items()}>
        {(report) => (
          <Row
            icon="flag"
            lines={[report.reason ? t().reason({ reason: report.reason }) : t().noReason, report.text]}
            meta={report.path}
            href={`/code/${encodeURIComponent(props.codeId)}${report.path}`}
            time={t().by({ name: report.reporter.name, when: formatDateTime(report.createdAt, props.dateConfig) })}
            action={{ label: t().resolve, icon: "check", onClick: () => void resolve(report), disabled: busy() === report.id }}
          />
        )}
      </For>
    </Section>
  );
}

/** The database of the open automation: what it holds against its limit, export, and deletion when it lies unused. */
function Database(props: {
  codeId: string;
  database: NonNullable<CodeAdminCodeDetail["database"]>;
  dateConfig: CodeScreenBase["dateConfig"];
}) {
  const t = useCodeText();
  const locale = useLocale();
  const database = props.database;
  const remove = database.unused ? createDatabaseDelete(props.codeId, database.unused) : null;
  const exported: Action = { label: t().databaseExport, icon: "download", href: databaseExportHref(props.codeId) };
  const actions = (): TwoActions => (remove ? [exported, remove.action()] : [exported]);
  return (
    <Section icon="database" title={t().database} actions={actions()}>
      <Facts
        items={[
          {
            label: t().databaseSize,
            value:
              database.bytes === null ? (
                <Text tone="warn">{t().databaseUnavailable}</Text>
              ) : (
                <Progress
                  value={database.bytes}
                  of={database.limit}
                  label={t().mbOf({ used: mb(database.bytes, locale()), limit: mb(database.limit, locale()) })}
                />
              ),
          },
          ...(database.owner
            ? [
                {
                  label: t().ownerCapacity,
                  value: t().mbOf({ used: mb(database.owner.reserved, locale()), limit: mb(database.owner.limit, locale()) }),
                },
              ]
            : []),
          ...(database.unused
            ? [
                { label: t().unusedSince, value: formatDateTime(database.unused.since, props.dateConfig) },
                {
                  label: t().deleteAt,
                  value: database.unused.deleteAt
                    ? new Intl.DateTimeFormat(locale(), { dateStyle: "long", timeZone: "UTC" }).format(new Date(database.unused.deleteAt))
                    : t().deletionOff,
                },
              ]
            : []),
        ]}
      />
    </Section>
  );
}

/**
 * All automations on v2: filter statements for state, app and search in the address (`status`, `app`, `q` as before),
 * one row per automation with its owner, state and last run, and the open one beside it with its facts, pause,
 * reports, database, versions and runs.
 */
export default function AutomationsScreen(props: AutomationsScreenProps) {
  const t = useCodeText();
  const locale = useLocale();
  const r = () => codeReviewMessages.resolve([locale()]).t;
  const query = props.query;
  const approvals = createApprovalPanes(props);
  const review = query.sec === "approvals";
  const list = approvals.list;
  const selectedCode = review ? approvals.selectedCode : query.id;
  const appList = () =>
    [
      ...Object.entries(props.apps).map(([id, app]) => ({ id, name: app.name })),
      ...(query.app && query.app !== "person" && !props.apps[query.app] ? [{ id: query.app, name: query.app }] : []),
    ].sort((a, b) => a.name.localeCompare(b.name));
  const listQuery = createMemo(() => codeListQuery(locale(), appList()));
  const initial = codeListQuery(locale(), appList()).parse(
    new URLSearchParams(
      Object.entries({ status: query.status, app: query.app, q: query.q }).flatMap(([key, value]) => (value ? [[key, value]] : [])),
    ),
  ).state;
  const [state, setState] = createSignal(initial);
  const summary = ok(props.summary) ? props.summary : null;
  const pages = createAutomations(list, props.codes);
  const codes = ok(props.codes) ? props.codes : null;
  const detail = !review && ok(props.code) ? props.code : null;
  const open = Boolean(query.id);
  const [search, setSearch] = createSignal(query.q ?? "");
  const [showFilters, setShowFilters] = createSignal(Boolean(query.app || (query.status && query.status !== "paused")));
  const [detailSearch, setDetailSearch] = createSignal("");
  const filtered = () => Boolean(query.status || query.app || query.q || query.view || search());
  const ago = (iso: string) => formatRelative(iso, props.dateConfig);
  const when = (iso: string) => formatDateTime(iso, props.dateConfig);
  const listHref = codeAreaHref(list);
  const owner = (code: CodeAdminCode) => ownerLabel(t(), code.owner, code.ownerName, props.apps);
  const lastRun = (code: CodeAdminCode): JSX.Element =>
    code.lastRun ? (
      code.lastRun.state === "failed" ? (
        <Text tone="bad">{t().lastRunFailed({ when: ago(code.lastRun.at) })}</Text>
      ) : (
        ago(code.lastRun.at)
      )
    ) : (
      <Text muted>{t().neverRun}</Text>
    );
  const pause =
    detail && detail.code.activeVersionNumber !== null && (detail.code.state === "active" || detail.code.state === "paused")
      ? createPause({ id: detail.code.id, title: detail.code.title, paused: detail.code.state === "paused" })
      : null;

  const address = (code: CodeAdminCode) =>
    code.pending && !query.view && !query.status
      ? codeAreaHref(reviewAddress({ ...query, after: pages.afterFor(code.id) }, code.pending.id))
      : codeAreaHref({ ...list, id: code.id, after: pages.afterFor(code.id) });
  const [sort, setSort] = createSignal({ index: 0, dir: 1 });
  const labels = () => [t().automation, r().area, t().creator, r().versionLabel, t().status, t().lastCall];
  const localFilter = () => search().trim() !== (query.q ?? "");
  const rows = createMemo(() => {
    const words = search().toLocaleLowerCase(locale()).trim().split(/\s+/);
    const collator = new Intl.Collator(locale(), { numeric: true, sensitivity: "base" });
    const { index, dir } = sort();
    return pages
      .items()
      .map((code) => {
        const app = ownerAppId(code.owner),
          name = app ? (props.apps[app]?.name ?? app) : t().personal;
        const fields = [
          code.title,
          owner(code),
          code.createdBy ?? t().unknownAuthor,
          String(code.activeVersionNumber ?? ""),
          statusText(t(), code),
          code.lastRun?.at ?? "",
        ];
        const kind = code.lastRun ? (code.lastRun.trigger === "path" ? r().pageLabel : t().trigger({ t: code.lastRun.trigger })) : name;
        const text = [...fields, name, app, kind, code.pending?.number, code.reported ? t().reported : ""]
          .join(" ")
          .toLocaleLowerCase(locale());
        return { code, fields, app, name, kind, text };
      })
      .filter((row) => !localFilter() || words.every((word) => row.text.includes(word)))
      .sort((a, b) => dir * collator.compare(a.fields[index]!, b.fields[index]!));
  });
  const table = () => (
    <Canvas label={t().sectionLabel({ s: "code" })} height="fill">
      <div class="ca ca-all">
        <Show
          when={rows().length}
          fallback={
            <Empty
              fill
              illustration={<Illustration name={filtered() ? "filter" : "welcome"} />}
              text={filtered() ? t().emptyFilter : t().emptyCodeSub}
              inlineAction={{
                href: codeAreaHref({ sec: filtered() ? "code" : "policy" }),
                label: filtered() ? t().resetFilters : t().viewPolicy,
                onNavigate: filtered() ? ({ href }) => swapPage(href, { replace: true }) : undefined,
              }}
            />
          }
        >
          <table
            aria-rowcount={!localFilter() && pages.paging.hasMore() ? -1 : rows().length + 1}
            aria-label={t().sectionLabel({ s: "code" })}
          >
            <thead>
              <tr>
                <For each={labels()}>
                  {(label, i) => (
                    <th scope="col" aria-sort={sort().index === i() ? (sort().dir === 1 ? "ascending" : "descending") : undefined}>
                      <button type="button" onClick={() => setSort((prev) => ({ index: i(), dir: prev.index === i() ? -prev.dir : 1 }))}>
                        {label}
                        <Show when={sort().index === i()}>
                          <i class={sort().dir === 1 ? "ti ti-arrow-up" : "ti ti-arrow-down"} aria-hidden="true" />
                        </Show>
                      </button>
                    </th>
                  )}
                </For>
              </tr>
            </thead>
            <VirtualTableBody
              items={rows()}
              columns={6}
              rowKey={(row) => row.code.id}
              estimate={() => 64}
              restoreKey={localFilter() ? undefined : pages.restoreKey}
              paging={localFilter() ? undefined : pages.paging}
              row={(row) => (
                <tr data-pending={row().code.pending ? "" : undefined} data-current={selectedCode === row().code.id ? "" : undefined}>
                  <td>
                    <a href={address(row().code)} aria-current={selectedCode === row().code.id ? "page" : undefined}>
                      <AutomationMark app={row().app} />
                      <div class="ca-row-title">
                        <span title={row().code.title}>{row().code.title}</span>
                        <small>
                          <span class="ca-wide">{row().kind}</span>
                          <span class="ca-compact">
                            {owner(row().code)}
                            {row().code.activeVersionNumber ? ` · V${row().code.activeVersionNumber}` : ""}
                          </span>
                        </small>
                      </div>
                    </a>
                  </td>
                  <td title={owner(row().code)}>
                    {owner(row().code)}
                    <Show when={row().app && row().code.owner.kind === "resource" && row().code.ownerName}>
                      <small>{row().name}</small>
                    </Show>
                  </td>
                  <td>{row().code.createdBy ?? t().unknownAuthor}</td>
                  <td>
                    {row().code.activeVersionNumber ? `V${row().code.activeVersionNumber}` : "–"}{" "}
                    <Show when={row().code.pending}>
                      {(pending) => (
                        <b class="ca-pill">
                          V{pending().number} {t().openWord}
                        </b>
                      )}
                    </Show>
                  </td>
                  <td>
                    <span
                      class="ca-state"
                      title={statusText(t(), row().code)}
                      data-state={row().code.reported ? "report" : row().code.state}
                    >
                      <i
                        class={
                          row().code.reported
                            ? "ti ti-flag"
                            : row().code.state === "active"
                              ? "ti ti-circle-check"
                              : row().code.state === "paused"
                                ? "ti ti-player-pause"
                                : "ti ti-circle"
                        }
                        aria-hidden="true"
                      />
                      {row().code.reported ? (
                        t().reported
                      ) : (
                        <>
                          {t().statusLabel({ s: row().code.state })}
                          <Show
                            when={row().code.state === "paused" && statusText(t(), row().code) !== t().statusLabel({ s: row().code.state })}
                          >
                            <span class="ca-reason">{statusText(t(), row().code)}</span>
                          </Show>
                        </>
                      )}
                    </span>
                  </td>
                  <td>{lastRun(row().code)}</td>
                </tr>
              )}
            />
          </table>
        </Show>
        <Show when={!localFilter() && pages.paging.error()}>
          <Failed text={t().pageFailed} onRetry={() => void pages.paging.loadMore()} />
        </Show>
      </div>
    </Canvas>
  );

  const detailPane = (): JSX.Element => {
    if (!query.id) return undefined;
    const back = {
      label: list.sec === "approvals" ? (list.tab === "decided" ? t().decided : t().approvals) : t().sectionLabel({ s: "code" }),
      href: listHref,
    };
    if (!detail)
      return (
        <Pane
          detail
          label={t().sectionLabel({ s: "code" })}
          back={back}
          head={
            <Bar
              start={<Text type="body">{t().sectionLabel({ s: "code" })}</Text>}
              end={<Button variant="ghost" icon="x" closes label={t().close} href={listHref} />}
            />
          }
        >
          <Show when={props.code === "missing"} fallback={<LoadFailed />}>
            <Missing text={t().codeMissing} back={{ sec: "code" }} />
          </Show>
        </Pane>
      );
    const code = detail.code;
    // Code of an app runs as its service account; this detail is its Code page (concept 14 W13).
    const account = code.owner.kind === "app" ? t().accountName({ app: props.apps[code.owner.appId]?.name ?? code.owner.appId }) : null;
    // Runs read as their automations do on the Code page; the own place by the name this admin may read, else type and ID.
    const ownerTitle = code.owner.kind === "resource" ? (code.ownerName ?? "") : "";
    const reports = props.reports;
    const version =
      detail.versions.find((entry) => entry.version.id === query.selected && entry.status !== "submitted")?.version.id ??
      detail.pendingVersionId ??
      detail.versions.find((entry) => entry.version.number === code.activeVersionNumber && entry.status !== "submitted")?.version.id ??
      detail.versions.find((entry) => entry.status !== "submitted")?.version.id;
    const selected = detail.versions.find((entry) => entry.version.id === version);
    const app = ownerAppId(code.owner);
    const match = (...words: string[]) =>
      words.join(" ").toLocaleLowerCase(locale()).includes(detailSearch().trim().toLocaleLowerCase(locale()));
    const versionStatus = (entry: CodeAdminCodeDetail["versions"][number]) =>
      entry.decision?.soleAdmin ? t().selfApproved : t().versionStatus({ s: entry.status });
    const versions = () =>
      detail.versions.filter((entry) =>
        match(
          entry.authorName ?? t().unknownAuthor,
          versionStatus(entry),
          entry.summary ?? "",
          t().versionRow({ n: entry.version.number }),
          entry.version.number === code.activeVersionNumber ? r().activeLabel : "",
          when(entry.decision?.decidedAt ?? entry.version.createdAt),
        ),
      );
    const runTitle = (run: CodeAdminCodeDetail["runs"][number]) =>
      codeRunName(run, run.automation ? [run.automation] : null, ownerTitle, locale());
    const duration = (run: CodeAdminCodeDetail["runs"][number]) =>
      run.endedAt && run.startedAt
        ? new Intl.NumberFormat(locale(), { style: "unit", unit: "millisecond", unitDisplay: "short" }).format(
            Date.parse(run.endedAt) - Date.parse(run.startedAt),
          )
        : "–";
    const runs = () =>
      detail.runs.filter((run) =>
        match(runTitle(run), duration(run), t().runState({ s: run.state }), t().trigger({ t: run.trigger }), when(run.createdAt)),
      );
    return (
      <Pane
        detail
        ownHead
        label={code.title}
        back={back}
        scrollKey="admin-code-detail"
        head={
          <Canvas label={code.title}>
            <AutomationTitle
              title={code.title}
              app={app}
              state={code.state}
              back={listHref}
              scope={
                app && code.owner.kind === "resource" && code.ownerName ? `${props.apps[app]?.name ?? app} · ${owner(code)}` : owner(code)
              }
            />
          </Canvas>
        }
        status={<Bar start={<AutomationTabs id={code.id} query={query} version={version} pending={!!detail.pendingVersionId} />} />}
      >
        <Show when={!query.tab}>
          <Show when={pause?.failure()}>{(message) => <Notice tone="bad">{message()}</Notice>}</Show>
          <Show when={query.version}>
            {(versionId) => (
              <Notice
                tone="note"
                icon="arrow-forward-up"
                actions={[{ label: t().openReview, href: codeAreaHref({ sec: "approvals", id: versionId(), tab: "code" }) }]}
              >
                {t().sourceMoved}
              </Notice>
            )}
          </Show>
          <Canvas label={r().tabOverview}>
            <div class="ca ca-overview">
              <VersionComparison
                active={code.activeVersionNumber}
                number={selected?.version.number ?? code.pending?.number}
                versionId={version}
                pending={!!version && code.pending?.id === version}
                summary={selected?.summary}
              />
              <Show when={code.pending}>
                {(pending) => (
                  <p class="ca-why">
                    {t().waitsForApproval}{" "}
                    <a class="ca-link" href={codeAreaHref(reviewAddress(query, pending().id))}>
                      <span>{t().openApproval}</span>
                    </a>
                  </p>
                )}
              </Show>
              <h2>{r().execution}</h2>
              <dl class="ca-facts">
                <div>
                  <dt>{r().area}</dt>
                  <dd>{owner(code)}</dd>
                </div>
                <Show when={account}>
                  {(value) => (
                    <div>
                      <dt>{t().runsAs}</dt>
                      <dd>{value()}</dd>
                    </div>
                  )}
                </Show>
                <div>
                  <dt>{t().creator}</dt>
                  <dd>{code.createdBy ?? t().unknownAuthor}</dd>
                </div>
                <div>
                  <dt>{t().createdAt}</dt>
                  <dd>{when(code.createdAt)}</dd>
                </div>
                <div>
                  <dt>{t().status}</dt>
                  <dd>{statusText(t(), code)}</dd>
                </div>
              </dl>
              <h2>{t().lastCall}</h2>
              <Show when={code.lastRun} fallback={<p>{t().noRuns}</p>}>
                {(last) => (
                  <a class="ca-link" href={codeAreaHref({ ...query, sec: "code", tab: "runs" })}>
                    <span>
                      {when(last().at)} · {t().runState({ s: last().state })}
                    </span>
                  </a>
                )}
              </Show>
            </div>
          </Canvas>
          <Show when={account && code.serviceAccountHandle}>
            {(handle) => <Facts items={[{ label: t().handle, value: handle(), mono: true, copy: handle() }]} />}
          </Show>
          <Show when={account ? detail.refusal : null}>
            {(shown) => {
              const run = detail.runs.find((entry) => entry.id === shown().refusal.runId);
              return (
                <Section icon="alert-triangle" title={t().lastRunTitle} count={run ? when(run.createdAt) : undefined}>
                  <Canvas label={t().lastRunTitle}>
                    <CodeRefusal refusal={shown().refusal} account={account!} handle={code.serviceAccountHandle} editor={shown().editor} />
                  </Canvas>
                </Section>
              );
            }}
          </Show>
          <Show when={reports === "failed"}>
            <Notice tone="bad" icon="flag">
              {codePageReportMessages.resolve([locale()]).t.failed}
            </Notice>
          </Show>
          <Show when={ok(reports) && reports.items.length ? reports : null}>
            {(page) => <Reports codeId={code.id} page={page()} dateConfig={props.dateConfig} />}
          </Show>
          <Show when={detail.database}>
            {(database) => <Database codeId={code.id} database={database()} dateConfig={props.dateConfig} />}
          </Show>
          <Show when={detail.cleanup.length}>
            <Section icon="recycle" title={t().cleanup} count={detail.cleanup.length}>
              <For each={detail.cleanup}>
                {(job) => (
                  <Row
                    icon="recycle"
                    lines={[
                      job.kind === "database.delete" ? t().jobDeleteDatabase : t().jobDelete,
                      `${t().attempts({ n: job.attempts })} · ${t().nextAttempt({ when: when(job.nextAttemptAt) })}`,
                    ]}
                    end={<StateWord muted={job.state !== "running"}>{t().jobState({ s: job.state })}</StateWord>}
                  />
                )}
              </For>
            </Section>
          </Show>
          <Show when={pause}>
            {(current) => (
              <Bar
                end={
                  <Button
                    icon={code.state === "paused" ? "player-play" : "player-pause"}
                    keep
                    busy={current().busy()}
                    onClick={() => void current().change()}
                  >
                    {code.state === "paused" ? t().resume : t().pause}
                  </Button>
                }
              />
            )}
          </Show>
        </Show>
        <Show when={query.tab}>
          <Section
            title={query.tab === "versions" ? t().versions : t().callList}
            search={<SectionSearch label={r().searchShort} value={detailSearch()} onInput={setDetailSearch} />}
          >
            <Show
              when={query.tab === "versions"}
              fallback={
                <Show
                  when={runs().length}
                  fallback={
                    <Empty
                      illustration={<Illustration name={detailSearch() ? "search" : "welcome"} />}
                      text={detailSearch() ? r().noMatch : t().noRuns}
                    />
                  }
                >
                  <Digest
                    timeline
                    label={t().callList}
                    activity={runs().map((run) => ({
                      id: run.id,
                      icon: "player-play",
                      tone: run.state === "failed" ? "bad" : undefined,
                      text: runTitle(run),
                      description: `${t().duration} · ${duration(run)}`,
                      at: run.createdAt,
                      time: when(run.createdAt),
                      tag:
                        run.state === "failed" ? (
                          <Chip status="bad">{t().runState({ s: run.state })}</Chip>
                        ) : (
                          <Chip>{t().runState({ s: run.state })}</Chip>
                        ),
                    }))}
                  />
                </Show>
              }
            >
              <Show
                when={versions().length}
                fallback={
                  <Empty
                    illustration={<Illustration name={detailSearch() ? "search" : "welcome"} />}
                    text={detailSearch() ? r().noMatch : t().noVersions}
                  />
                }
              >
                <Digest
                  timeline
                  label={t().versions}
                  activity={versions().map((entry) => {
                    const author = entry.authorName ?? t().unknownAuthor;
                    const at = entry.decision?.decidedAt ?? entry.version.createdAt;
                    return {
                      id: entry.version.id,
                      actor: author,
                      person: { name: author },
                      text: <strong>{t().versionRow({ n: entry.version.number })}</strong>,
                      href: entry.status === "submitted" ? undefined : codeAreaHref(reviewAddress(query, entry.version.id)),
                      description: [versionStatus(entry), entry.summary].filter(Boolean).join(" · "),
                      tag: entry.version.number === code.activeVersionNumber ? <Chip>{r().activeLabel}</Chip> : undefined,
                      at,
                      time: when(at),
                    };
                  })}
                />
              </Show>
            </Show>
          </Section>
        </Show>
      </Pane>
    );
  };

  const listPane = () => (
    <Pane
      label={t().sectionLabel({ s: "code" })}
      width={open ? { min: 340, default: 420 } : undefined}
      scrollKey="admin-code-list"
      head={
        <Canvas label={t().sectionLabel({ s: "code" })}>
          <AutomationToolbar summary={summary} query={query} />
        </Canvas>
      }
      status={
        <>
          <Canvas label={t().automationSearch}>
            <AutomationSearch query={query} search={search()} onSearch={setSearch} filters={() => setShowFilters((v) => !v)} />
          </Canvas>
          <Show when={showFilters()}>
            <FilterBar
              history="manual"
              query={listQuery()}
              state={state()}
              onChange={(next) => {
                setState(next);
                void swapPage(codeListHref(next, selectedCode, query.view), { replace: true });
              }}
              icons={{ status: "circle-dot", app: "apps" }}
              results={codes ? t().codeCount({ n: codes.total }) : undefined}
            />
          </Show>
        </>
      }
    >
      <Show when={codes} fallback={<LoadFailed />}>
        {table()}
      </Show>
    </Pane>
  );
  const left = list.sec === "code" ? listPane : approvals.listPane;
  return (
    <AdminWorkspace nav={props.nav} detail={open ? 560 : undefined}>
      {open ? (
        <Pane.Split>
          {left()}
          {review ? approvals.reviewPane() : detailPane()}
        </Pane.Split>
      ) : (
        left()
      )}
      {approvals.dialog()}
    </AdminWorkspace>
  );
}
