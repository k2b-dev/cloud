import { refreshCurrentPath } from "@k2b/ssr/nav";
import { Empty, Failed, Seam, useToast, VirtualTableBody, VisuallyHidden } from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, Show } from "solid-js";
import { missingCodeChat } from "../CodeChatBinding";
import type { CodeLive } from "../CodeLiveStrip";
import type { CodeChatBinding, CodePageAutomation, CodePageData, CodePageLatestRun, CodePageReady, CodePageRun } from "../data";
import { opensPage, pagesReachable, routeKind, routeTitle, timing } from "../launch";
import { personal, sentence, withQuery } from "../page-kit";
import type { CodeProjectText } from "./CodeProject";
import { codeRoutes, routeAccessText } from "./CodeProjectRoutes";
import { copyText, dayTime, runDuration, runStateWord, runTone, runWord, triggerWord } from "./parts";

/** The chooser loads only when the owner opens it, as on the v1 page. */
export const chooseChat = (codeId: string, binding: CodeChatBinding, text: CodeProjectText) =>
  import("../CodeChatChooser").then((module) => module.openCodeChatChooser({ codeId, binding, text }));

/** The overview shows this many of the newest runs; the Runs tab has them all. */
const RECENT = 5;
/** A failed last run says why under its automation while it is this fresh (mockup: up to two days back). */
const FRESH_MS = 2 * 86_400_000;

/**
 * Overview (mockup cloud-dev/code-ueberall v4 `overview()`): the description, the pages, the automations with their last
 * run and the last runs on the left; what it runs as, its quota and how to edit it locally on the right. Every route is
 * on the Routes tab; the overview lists the pages people open.
 */
export function CodeProjectOverview(props: {
  data: CodePageData;
  state: CodePageReady;
  text: CodeProjectText;
  live: CodeLive;
  footer?: JSX.Element;
}) {
  const v = props.text.v;
  const t = props.text.t;
  const toast = useToast();
  const [sidebar, setSidebar] = createSignal(300);
  const editor = () => props.state.permission === "editor";
  const routes = createMemo(() => codeRoutes(props.state));
  // Download URLs come from the server's route projection only; the browser never builds one.
  const links = createMemo(() => new Map(props.state.routeLinks?.items.map((item) => [item.entrypoint, item.href])));
  const downloadHref = (route: CodePageAutomation) => (routeKind(route) === "download" ? links().get(route.entrypoint) : undefined);
  // What people open in the browser: pages and downloads with a URL (mockup v4: "Seite" and "Download"), in the
  // manifest's order. A download without one (a named segment, or no URL for this viewer) stays on the Routes tab.
  const pages = createMemo(() => routes().filter((route) => opensPage(route) || Boolean(downloadHref(route))));
  const automations = createMemo(() =>
    (props.state.automations ?? []).filter((automation) => automation.kind !== "route" && !automation.isNew),
  );
  // A run's live state over the loaded one.
  const withLive = (run: CodePageRun): CodePageRun => {
    const live = props.live.runs().find((item) => item.id === run.id);
    return live ? { ...run, state: live.state } : run;
  };
  const recent = (): CodePageRun[] => (props.state.runs?.items ?? []).slice(0, RECENT).map(withLive);
  // Why a run failed: its words when the page read them, else the sentence Core gave with its automation's newest run.
  const reason = (run: Pick<CodePageRun, "id" | "state">) =>
    run.state === "failed"
      ? (props.state.words?.runs[run.id]?.reason ??
        (props.state.automations ?? []).flatMap((automation) =>
          automation.latestRun !== "unavailable" && automation.latestRun?.id === run.id ? [automation.latestRun.reason] : [],
        )[0] ??
        null)
      : null;
  const loaded = createMemo(() => new Map((props.state.runs?.items ?? []).map((run) => [run.id, run.state])));
  /**
   * An automation's newest run: Core's answer at load, or a run of it that started or ended since (live). Undefined is
   * a page that never asked Core; it reads like an answer that did not come.
   */
  const latest = (automation: CodePageAutomation): CodePageLatestRun | null | "unavailable" => {
    // Null: it never ran; undefined: nobody asked Core.
    const known = automation.latestRun === undefined ? "unavailable" : automation.latestRun;
    // Only what happened since the page loaded: a loaded run the stream repeats unchanged is in Core's answer already.
    // Kept per automation apart from the bounded run window, so runs of other automations cannot push it out.
    const reported = props.live.latest().get(automation.entrypoint);
    const live = reported && loaded().get(reported.id) !== reported.state ? reported : undefined;
    const answer = known === "unavailable" ? null : known;
    if (!live || (answer && Date.parse(live.createdAt) < Date.parse(answer.createdAt))) return known;
    const ended = answer?.id === live.id ? answer : null;
    return {
      id: live.id,
      state: live.state === "succeeded" || live.state === "failed" || live.state === "running" ? live.state : "queued",
      createdAt: live.createdAt,
      endedAt: ended?.endedAt ?? null,
      reason: ended?.reason ?? null,
    };
  };
  const when = (iso: string) => dayTime(iso, props.data.dates, props.text);
  const next = (automation: CodePageAutomation) =>
    automation.nextRunAt ? props.text.moment(automation.nextRunAt) : automation.kind === "event" ? v().nextEvent : v().nextNone;
  const automationName = (automation: CodePageAutomation) =>
    automation.title ?? sentence(timing(automation, props.text), props.text.locale());
  // A run carries its entrypoint's title; an older one is named after its automation, else after what started it.
  const runName = (run: CodePageRun) =>
    run.title ??
    (props.state.automations ?? []).find((automation) => automation.entrypoint === run.entrypoint)?.title ??
    triggerWord(run.trigger, v());
  const description = () => props.state.words?.current?.description ?? null;
  const database = () => props.state.code.database;
  // Only Code that writes to a chat has one; its read model lists the chat as a target it may write to.
  const writesToChat = () =>
    props.state.chatBinding !== undefined &&
    (Boolean(missingCodeChat(props.state)) ||
      (props.state.words?.current?.mayDo.items ?? []).some((row) => row.target?.ref.type === "core.ai.chat"));
  const ai = () => props.state.code.ai;
  const megabytes = (bytes: number) => (bytes / 1_000_000).toLocaleString(props.text.locale(), { maximumFractionDigits: 1 });
  const formatCost = (amount: number) => amount.toLocaleString(props.text.locale(), { minimumFractionDigits: 2, maximumFractionDigits: 6 });
  // A bar never vanishes below 2 %; a zero allowance (AI switched off for Code) reads as used up.
  const share = (used: number, limit: number) => (limit > 0 ? Math.max(2, Math.min(100, (used / limit) * 100)) : 100);
  const runsAsText = () => {
    if (!personal(props.data)) return v().runsAsAccountText({ name: t().accountName({ name: props.data.owner.title }) });
    const other = props.data.owner.runsAs;
    if (!other) return v().runsAsYouText;
    return other.name ? v().runsAsPersonText({ name: other.name }) : v().runsAsOwnerText;
  };
  return (
    <div class="cp-cols cp-ov" style={{ "--cp-sidebar": `${sidebar()}px` }}>
      <div class="cp-main">
        <section class="cp-sec">
          <h2>
            {v().readme}
            {/* Core's read model says who wrote the description; the page never claims a file it did not read. */}
            <Show when={description()?.state === "visible" && description()?.modelLabel}>
              {(label) => <span class="cp-c cp-src">{label()}</span>}
            </Show>
            <Show when={editor()}>
              <a class="cp-all" href={withQuery(props.data.href, { tab: "code" })}>
                {v().allFiles}
                <span aria-hidden="true">›</span>
              </a>
            </Show>
          </h2>
          <p class="cp-prose">{(description()?.state === "visible" ? description()?.text : null) ?? v().readmeNone}</p>
        </section>
        <Show when={pages().length > 0}>
          <section class="cp-sec">
            <h2>
              {v().pagesHead}
              <span class="cp-c">{pages().length}</span>
              <a class="cp-all" href={withQuery(props.data.href, { tab: "routes" })}>
                {v().allRoutes({ count: routes().length })}
                <span aria-hidden="true">›</span>
              </a>
            </h2>
            <table class="cp-tb" aria-rowcount={pages().length + 1}>
              <thead>
                <tr>
                  <th scope="col" class="cp-w">
                    {v().pageColumn}
                  </th>
                  <th scope="col" class="cp-hp">
                    {v().pathColumn}
                  </th>
                  <th scope="col" class="cp-hp">
                    {v().forColumn}
                  </th>
                  <th scope="col" class="cp-end">
                    <VisuallyHidden>{t().more}</VisuallyHidden>
                  </th>
                </tr>
              </thead>
              <VirtualTableBody
                items={pages()}
                rowKey={(item) => item.entrypoint}
                columns={4}
                estimate={() => 40}
                row={(page) => (
                  <tr>
                    <td class="cp-w">
                      <span class="cp-nm">{routeTitle(page(), props.text)}</span>
                    </td>
                    <td class="cp-hp">
                      <span class="cp-path">{page().route!.path}</span>
                    </td>
                    <td class="cp-hp">{routeAccessText(page(), props.text)}</td>
                    <td class="cp-end">
                      <Show when={pagesReachable(props.state)}>
                        <Show
                          when={downloadHref(page())}
                          fallback={
                            <Show when={page().pageLink}>
                              {(link) => (
                                <a class="cp-rowact" href={link().href}>
                                  <i class="ti ti-arrow-up-right" aria-hidden="true" />
                                  {v().open}
                                </a>
                              )}
                            </Show>
                          }
                        >
                          {(href) => (
                            <a class="cp-rowact" href={href()} download="">
                              <i class="ti ti-download" aria-hidden="true" />
                              {v().download}
                            </a>
                          )}
                        </Show>
                      </Show>
                    </td>
                  </tr>
                )}
              />
            </table>
          </section>
        </Show>
        <Show when={automations().length > 0}>
          <section class="cp-sec">
            <h2>
              {v().automationsTitle}
              <span class="cp-c">{automations().length}</span>
            </h2>
            <table class="cp-tb cp-ta" aria-rowcount={automations().length + 1}>
              <thead>
                <tr>
                  <th scope="col" class="cp-w">
                    {v().automationColumn}
                  </th>
                  <th scope="col" class="cp-hp cp-trig">
                    {v().triggerColumn}
                  </th>
                  <th scope="col">{v().lastColumn}</th>
                  <th scope="col" class="cp-hp cp-end">
                    {v().nextColumn}
                  </th>
                </tr>
              </thead>
              <VirtualTableBody
                items={automations()}
                rowKey={(item) => item.entrypoint}
                columns={4}
                estimate={() => 40}
                row={(automation) => {
                  const last = () => latest(automation());
                  const ran = () => {
                    const run = last();
                    return run === "unavailable" ? null : run;
                  };
                  const why = () => {
                    const run = ran();
                    return run && Date.parse(props.data.dates.now) - Date.parse(run.createdAt) <= FRESH_MS
                      ? (run.reason ?? reason(run))
                      : null;
                  };
                  return (
                    <tr data-two={why() ? "" : undefined}>
                      <td class="cp-w">
                        <span class="cp-nm">{automationName(automation())}</span>
                        <Show when={why()}>{(text) => <div class="cp-sub">{text()}</div>}</Show>
                      </td>
                      {/* one line; cut with its full words as the title */}
                      <td class="cp-hp cp-trig" title={timing(automation(), props.text)}>
                        {timing(automation(), props.text)}
                      </td>
                      <td>
                        <Show
                          when={ran()}
                          fallback={<span class="cp-muted">{last() === "unavailable" ? v().lastUnavailable : v().lastNone}</span>}
                        >
                          {(run) => (
                            <span class="cp-state" data-tone={lastTone(run().state)}>
                              <Show
                                when={run().state === "running" || run().state === "queued"}
                                fallback={
                                  <>
                                    {/* The dot's colour says how it ended; words say it to everyone. */}
                                    <VisuallyHidden>{runStateWord(run().state, v())}, </VisuallyHidden>
                                    {when(run().createdAt)}
                                  </>
                                }
                              >
                                {runWord(run().state, v()).toLowerCase()}
                              </Show>
                            </span>
                          )}
                        </Show>
                      </td>
                      <td class="cp-hp cp-end">
                        {props.state.code.state === "paused" ? <span class="cp-muted">{v().automationsPaused}</span> : next(automation())}
                      </td>
                    </tr>
                  );
                }}
              />
            </table>
          </section>
        </Show>
        <section class="cp-sec">
          <h2>
            {v().recentTitle}
            <a class="cp-all" href={withQuery(props.data.href, { tab: "runs" })}>
              {v().allRuns}
              <span aria-hidden="true">›</span>
            </a>
          </h2>
          <Show when={props.state.runs} fallback={<Failed quiet text={t().runsLoadFailed} onRetry={() => void refreshCurrentPath()} />}>
            <Show when={recent().length > 0} fallback={<Empty quiet text={v().noRuns} />}>
              <ul class="cp-inl">
                <For each={recent()}>
                  {(run) => {
                    const why = () =>
                      run.state === "failed" || run.state === "cancelled" ? (reason(run) ?? runWord(run.state, v())) : null;
                    return (
                      <li>
                        <a
                          class="cp-orr"
                          href={withQuery(props.data.href, { tab: "runs", run: run.id })}
                          aria-label={[runName(run), when(run.createdAt), runStateWord(run.state, v())].join(", ")}
                        >
                          <span class="cp-dot" data-tone={runTone(run.state)} aria-hidden="true" />
                          <span class="cp-ot">{when(run.createdAt)}</span>
                          <span class="cp-on">{runName(run)}</span>
                          <span class="cp-og">{triggerWord(run.trigger, v())}</span>
                          <span class="cp-od">{runDuration(run, props.text.locale())}</span>
                          <Show when={why()}>{(text) => <span class="cp-ow">{text()}</span>}</Show>
                        </a>
                      </li>
                    );
                  }}
                </For>
              </ul>
            </Show>
          </Show>
        </section>
        <Show when={props.footer}>
          <section class="cp-sec">{props.footer}</section>
        </Show>
      </div>
      <Seam
        label={v().runsAsTitle}
        after
        min={260}
        reset={300}
        value={sidebar()}
        onChange={setSidebar}
        max={(row) => Math.max(260, row.clientWidth - 401)}
      />
      <aside class="cp-ctx" aria-label={v().runsAsTitle}>
        <section class="cp-sec">
          <h2>
            {v().runsAsTitle}
            <Show when={editor()}>
              <a class="cp-all" href={withQuery(props.data.href, { tab: "rights" })}>
                {v().tabRights}
                <span aria-hidden="true">›</span>
              </a>
            </Show>
          </h2>
          <p>{runsAsText()}</p>
          {/* waits for P5: handle, chat and Code ID move to Rights; until then they keep their copy and choose deeds here. */}
          <Show when={!personal(props.data) && props.state.code.serviceAccountHandle}>
            {(handle) => (
              <dl class="cp-kv">
                <div>
                  <dt>{v().handle}</dt>
                  <dd>
                    <span class="cp-mono">{handle()}</span>
                    <button type="button" class="cp-ib" aria-label={v().copy} onClick={() => void copyText(handle(), toast, v())}>
                      <i class="ti ti-copy" aria-hidden="true" />
                    </button>
                  </dd>
                </div>
              </dl>
            )}
          </Show>
          <Show when={writesToChat()}>
            {/* The chat personal Code writes to with chat.send: named for its owner, who may choose another one. */}
            <dl class="cp-kv">
              <div>
                <dt>{v().chat}</dt>
                <dd>
                  <Show when={props.state.chatBinding} fallback={<span class="cp-muted">{t().chatReadFailed}</span>}>
                    {(binding) => (
                      <>
                        <span>
                          {(() => {
                            const chat = binding().chat;
                            return chat?.state === "available" ? chat.title : chat?.state === "hidden" ? v().chatHidden : v().chatNone;
                          })()}
                        </span>
                        <Show when={binding().canChange}>
                          <button type="button" class="cp-tact" onClick={() => void chooseChat(props.state.code.id, binding(), props.text)}>
                            {binding().chat?.state === "available" ? t().chatChooseOther : t().chatChoose}
                          </button>
                        </Show>
                      </>
                    )}
                  </Show>
                </dd>
              </div>
            </dl>
          </Show>
          <Show when={editor()}>
            <dl class="cp-kv">
              <div>
                <dt>{v().codeId}</dt>
                <dd>
                  <span class="cp-mono">{props.state.code.id}</span>
                  <button type="button" class="cp-ib" aria-label={v().copy} onClick={() => void copyText(props.state.code.id, toast, v())}>
                    <i class="ti ti-copy" aria-hidden="true" />
                  </button>
                </dd>
              </div>
            </dl>
          </Show>
        </section>
        <Show when={ai() || database()}>
          <section class="cp-sec">
            <h2>{v().quotaTitle}</h2>
            <dl class="cp-kv">
              <Show when={ai()}>
                {(day) => (
                  <div>
                    <dt>{v().aiToday}</dt>
                    <Show when={day().spent !== null} fallback={<dd class="cp-muted">{v().aiUnmeasured}</dd>}>
                      <dd>
                        <span class="cp-prog" aria-hidden="true">
                          <b style={{ width: `${share(day().spent ?? 0, day().limit)}%` }} />
                        </span>
                        {v().aiOf({ unit: day().unit, used: formatCost(day().spent ?? 0), limit: formatCost(day().limit) })}
                      </dd>
                    </Show>
                  </div>
                )}
              </Show>
              <Show when={database()}>
                {(db) => (
                  <div>
                    <dt>{v().database}</dt>
                    <Show
                      when={db().state === "ready" && db().bytes !== null}
                      fallback={<dd class="cp-muted">{db().state === "unavailable" ? v().databaseUnavailable : v().databaseUnused}</dd>}
                    >
                      <dd>
                        <span class="cp-prog" aria-hidden="true">
                          <b style={{ width: `${share(db().bytes ?? 0, db().limit)}%` }} />
                        </span>
                        {v().databaseOf({ used: megabytes(db().bytes ?? 0), limit: megabytes(db().limit) })}
                      </dd>
                    </Show>
                  </div>
                )}
              </Show>
            </dl>
          </section>
        </Show>
        <Show when={editor()}>
          <section class="cp-sec">
            <h2>{v().localTitle}</h2>
            <div class="cp-cmd">
              <span>cld code pull {props.state.code.id}</span>
              <button
                type="button"
                class="cp-ib"
                aria-label={v().copyPull}
                onClick={() => void copyText(`cld code pull ${props.state.code.id}`, toast, v())}
              >
                <i class="ti ti-copy" aria-hidden="true" />
              </button>
            </div>
            <p class="cp-hint">
              {v().localHint} <code>cld code submit</code> {v().localHintEnd}
            </p>
          </section>
        </Show>
      </aside>
    </div>
  );
}

/** The last run's dot: green when it worked, red when it failed, the app's tone while it runs. */
const lastTone = (state: CodePageRun["state"]) => runTone(state) ?? "ok";
