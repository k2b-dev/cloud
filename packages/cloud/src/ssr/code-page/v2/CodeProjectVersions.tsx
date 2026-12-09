import { refreshCurrentPath } from "@k2b/ssr/nav";
import { Bar, Canvas, Pane, Text, VirtualList } from "@k2b/ui/v2";
import { batch, createSignal, For, type JSX, Show } from "solid-js";
import { invokeCapabilityWithDataSchema } from "../../../capabilities/client";
import type { CodeVersionReadModel } from "../../../contracts/code-read-model";
import { type CodePageData, type CodePageReady, type CodePageVersion, coreQuery, VersionListSchema } from "../data";
import { versionStatus, withQuery } from "../page-kit";
import type { CodeProjectText } from "./CodeProject";
import { CodeProjectApproval, CodeProjectDiff } from "./CodeProjectApproval";
import { Empty } from "./parts";

/** Each page of older versions asks Core for this many more, as on the v1 page. */
const MORE = 20;
/** A version's row: two lines (20 + 16 px), 8 px above and below, and its line (`.cp-vrow`). */
const VERSION_ROW = 53;
/** The error of an older page that did not load, for the continuation the list hands to `VirtualList`. */
const OLDER_FAILED = new Error("Older versions could not be loaded.");

/**
 * A version's tone as the v2 page draws it: neutral while all is well (the running version keeps a quiet word beside
 * its dot), warn while it waits for a decision or for switching on, red once revoked.
 */
const toneOf = (tone: ReturnType<typeof versionStatus>["tone"]) =>
  tone === "ok" ? "ok" : tone === "warn" || tone === "ai" ? "warn" : tone === "danger" ? "bad" : "none";

/**
 * All versions in two panes (mockup code-ueberall v4, the files' versions list
 * `.vers .vr` and Rights' flat approval): every version a row on the left (dot, number, state; who and when below),
 * the chosen one on the right with the decision while it waits, what changes, what Gustav wrote and the examples. The
 * choice lives in the address (`&version=`), and without one the page chooses the waiting, running or newest version.
 * On the phone a chosen version is a page of its own; its way back is the host pane's (`codeProjectPane`). `head` is
 * the head of the versions' pane. The shared split owns its line and both pane heads start directly below the tabs.
 */
export function CodeProjectVersions(props: {
  data: CodePageData;
  state: CodePageReady;
  text: CodeProjectText;
  head?: JSX.Element;
  onActivate: () => void;
}) {
  const v = props.text.v;
  const t = props.text.t;
  const [older, setOlder] = createSignal<CodePageVersion[]>([]);
  const [more, setMore] = createSignal(props.state.moreVersions);
  const [loading, setLoading] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const all = () => [...props.state.versions, ...older()];
  const selected = () => props.state.diff?.version ?? null;
  const title = () => (selected() ? t().versionLine({ version: selected()!.number }) : t().pickVersion);
  const words = (): CodeVersionReadModel | null => {
    const version = selected();
    if (!version) return null;
    const models = props.state.words;
    return [models?.selected, models?.proposal, models?.current].find((model) => model?.versionId === version.id) ?? null;
  };
  const status = (version: CodePageVersion) => versionStatus(version, props.state.active, t());
  // Loading again keeps the address, so the chosen version stays chosen.
  const retry = () => ({ label: v().tryAgain, onClick: () => void refreshCurrentPath() });
  const meta = (version: CodePageVersion) =>
    t().versionMeta({ name: version.createdBy?.name ?? null, date: props.text.short(version.createdAt), decision: version.decisionLabel });
  const loadOlder = async () => {
    const before = all().at(-1)?.number;
    if (!before || loading()) return;
    setLoading(true);
    setFailed(false);
    const result = await invokeCapabilityWithDataSchema(
      coreQuery("code.version.list", { codeId: props.state.code.id, limit: MORE, before }),
      VersionListSchema,
    ).catch(() => null);
    // one update: the list never sees the page done without its rows, which would ask for the same page again
    batch(() => {
      setLoading(false);
      if (!result?.ok) return setFailed(true);
      setOlder([
        ...older(),
        ...result.data.data.items.map((receipt) => ({
          id: receipt.version.id,
          number: receipt.version.number,
          status: receipt.status,
          // Names come with the page; older entries read on demand show their date only.
          createdBy: null,
          createdAt: receipt.version.createdAt,
          decisionLabel: receipt.decision?.label ?? null,
          decidedBy: null,
          active: receipt.version.id === props.state.code.activeVersionId,
        })),
      ]);
      setMore(result.data.data.nextBefore !== null);
    });
  };
  // The list's continuation: the list loads the next page near its end, and after a reload or Back the pages up to
  // the stored place.
  const paging = { hasMore: more, loadingMore: loading, error: () => (failed() ? OLDER_FAILED : null), loadMore: loadOlder };
  return (
    <Show
      when={!props.state.versionsFailed}
      fallback={<Empty icon="alert-triangle" tone="bad" title={t().versionsFailed} text={t().loadKeeps} retry={retry()} />}
    >
      <div class="cp-runs cp-vers">
        <Pane>
          <Pane.Split>
            <Pane
              label={v().versionsAll}
              width={{ fixed: 360 }}
              head={props.head ? <Bar start={props.head} /> : undefined}
              foot={
                // Only editors may read the source (F30), so only they get the way to it.
                <Show when={props.state.permission === "editor"}>
                  <Text type="meta" muted>
                    {v().versionsPullHint} <Text mono>cld code pull</Text>
                  </Text>
                </Show>
              }
            >
              <Canvas label={v().versionsAll} height="fill">
                {/* A history has no end the page knows of: only the rows in view are drawn, and the older versions load
                  before the list's end comes into view; a page that fails says so there, with its retry. */}
                <div class="cp-rscroll cp-vlist">
                  <VirtualList
                    label={v().versionsAll}
                    items={all()}
                    rowKey={(version) => version.id}
                    rowHeight={VERSION_ROW}
                    restoreKey={`code-versions:${props.state.code.id}`}
                    paging={paging}
                    row={(version) => (
                      <a
                        class="cp-vrow"
                        href={withQuery(props.data.href, { tab: "versions", version: version().id })}
                        aria-current={version().id === selected()?.id ? "true" : undefined}
                      >
                        <span class="cp-dot" data-tone={toneOf(status(version()).tone)} aria-hidden="true" />
                        <span class="cp-vt">
                          <b>{t().versionLine({ version: version().number })}</b>
                          <span class="cp-vst" data-tone={toneOf(status(version()).tone)}>
                            {" · "}
                            {status(version()).label}
                          </span>
                        </span>
                        <span class="cp-vm">{meta(version())}</span>
                      </a>
                    )}
                  />
                </div>
              </Canvas>
            </Pane>
            <Pane
              detail
              detailDefault={!props.state.versionSelected}
              label={title()}
              head={selected() ? <Bar start={<Text type="lead">{title()}</Text>} /> : undefined}
            >
              <Canvas label={title()}>
                <Show
                  when={selected() && words() ? { version: selected()!, words: words()! } : null}
                  fallback={
                    <Show
                      when={props.state.selectionFailed || selected()}
                      fallback={<Empty icon="list-search" title={t().pickVersion} text={null} />}
                    >
                      <Empty icon="alert-triangle" tone="bad" title={t().versionLoadFailed} text={t().selectionKeeps} retry={retry()} />
                    </Show>
                  }
                >
                  {(chosen) => (
                    <VersionDetail
                      data={props.data}
                      state={props.state}
                      version={chosen().version}
                      words={chosen().words}
                      text={props.text}
                      onActivate={props.onActivate}
                    />
                  )}
                </Show>
              </Canvas>
            </Pane>
          </Pane.Split>
        </Pane>
      </div>
    </Show>
  );
}

/** One version: its head with the decision while it waits, what changes, Gustav's words and the examples, flat. */
function VersionDetail(props: {
  data: CodePageData;
  state: CodePageReady;
  version: CodePageVersion;
  words: CodeVersionReadModel;
  text: CodeProjectText;
  onActivate: () => void;
}) {
  const t = props.text.t;
  const status = () => versionStatus(props.version, props.state.active, t());
  /** A version that waits for a decision or for switching on says so under its head and offers the deed. */
  const waits = () => {
    const version = props.version;
    if (version.active) return false;
    if (version.status === "rejected" || version.status === "changes_requested" || version.status === "pending") return true;
    return version.id === props.state.waiting?.id;
  };
  const changes = () => props.words.changes;
  const first = () => changes().state === "first";
  return (
    <>
      <section class="cp-ds">
        <p class="cp-dfacts">
          <span class="cp-state" data-tone={toneOf(status().tone)}>
            {status().label}
          </span>
          <span>
            {t().versionMeta({
              name: props.version.createdBy?.name ?? null,
              date: props.text.short(props.version.createdAt),
              decision: props.version.decisionLabel,
            })}
          </span>
        </p>
        <Show when={waits()}>
          <div class="cp-vapp">
            <CodeProjectApproval
              data={props.data}
              state={props.state}
              version={props.version}
              words={props.words}
              text={props.text}
              inPlace
              onActivate={props.onActivate}
            />
          </div>
        </Show>
      </section>
      <section class="cp-ds">
        <h3>
          {first() ? t().firstTitle : t().changesTitle}
          <Show when={!first() && changes().state !== "unavailable"}>
            <span class="cp-c">{changes().text}</span>
          </Show>
        </h3>
        <Show when={first()}>
          <p class="cp-muted">{t().firstVersionNote}</p>
        </Show>
        <Show when={changes().state !== "unavailable"} fallback={<p class="cp-muted">{changes().text}</p>}>
          <CodeProjectDiff rows={changes().rows} text={props.text} openable all={first()} />
        </Show>
        <p class="cp-hint">{changes().assurance}</p>
      </section>
      <Show when={props.words.description.text}>
        {(story) => (
          <section class="cp-ds">
            <h3>
              {t().changedBy({ name: props.text.editorName() })}
              <Show when={props.words.description.state === "visible"}>
                <span class="cp-c cp-src">{props.words.description.modelLabel}</span>
              </Show>
            </h3>
            <p class="cp-prose">{story()}</p>
          </section>
        )}
      </Show>
      <Show when={props.words.examples.state !== "none" || props.words.examples.items.length > 0}>
        <Examples words={props.words} text={props.text} />
      </Show>
    </>
  );
}

/** The examples Gustav tried: what "successful" means, then each case with its result word and any difference. */
function Examples(props: { words: CodeVersionReadModel; text: CodeProjectText }) {
  const t = props.text.t;
  const examples = () => props.words.examples;
  return (
    <section class="cp-ds">
      <h3>
        {t().examplesTitle}
        <span class="cp-c">{examples().summary}</span>
      </h3>
      <Show
        when={examples().items.length > 0}
        fallback={<p class="cp-muted">{examples().state === "none" ? t().examplesNone : examples().summary}</p>}
      >
        <p class="cp-muted">{examples().explanation}</p>
        <ul class="cp-exs">
          <For each={examples().items}>
            {(example) => (
              <li>
                <span class="cp-dot" data-tone={example.state === "succeeded" ? "ok" : "bad"} aria-hidden="true" />
                <b>{example.name}</b>
                <span class="cp-vst" data-tone={example.state === "succeeded" ? "none" : "bad"}>
                  {example.status}
                </span>
                <span class="cp-vm">{example.sentence}</span>
                <Show when={example.differences.length > 0}>
                  <dl class="cp-exdiff">
                    <For each={example.differences}>
                      {(difference) => (
                        <>
                          <Show when={difference.subject}>{(subject) => <dt class="cp-exsub">{subject()}</dt>}</Show>
                          <dt>{t().expected}</dt>
                          <dd>{difference.expected}</dd>
                          <dt>{t().happened}</dt>
                          <dd>{difference.actual}</dd>
                        </>
                      )}
                    </For>
                  </dl>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </section>
  );
}
