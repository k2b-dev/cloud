import { Button } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import { invokeCapabilityWithDataSchema } from "../../../capabilities/client";
import type { CodeVersionReadModel } from "../../../contracts/code-read-model";
import { switchOnReady } from "../CodeActivation";
import { type CodePageData, type CodePageReady, type CodePageVersion, coreQuery, VersionListSchema } from "../data";
import { personal, versionStatus, withQuery } from "../page-kit";
import type { CodeProjectText } from "./CodeProject";
import { Empty } from "./parts";

/** Each "Load older versions" asks Core for this many more. */
const MORE = 20;

/** The status tones of a version as the v2 page draws them: a dot in the list, a coloured word in the detail. */
const toneOf = (tone: ReturnType<typeof versionStatus>["tone"]) =>
  tone === "ok" ? "ok" : tone === "warn" ? "warn" : tone === "danger" ? "bad" : "none";

/**
 * All versions under the files' bar, laid out like Runs (code-ueberall v4 `.vers .vr` rows, the run list's frame):
 * every version as a row on the left (dot, number, state, who and when), the chosen one on the right with its
 * approval, what changes, what Gustav wrote and the examples. The choice lives in the address (`?version=`); on the
 * phone the chosen version is a second step with a way back.
 */
export function CodeProjectVersions(props: { data: CodePageData; state: CodePageReady; text: CodeProjectText; onActivate: () => void }) {
  const v = props.text.v;
  const t = props.text.t;
  const [older, setOlder] = createSignal<CodePageVersion[]>([]);
  const [more, setMore] = createSignal(props.state.moreVersions);
  const [loading, setLoading] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const all = () => [...props.state.versions, ...older()];
  const selected = () => props.state.diff?.version ?? null;
  const words = (): CodeVersionReadModel | null => {
    const version = selected();
    if (!version) return null;
    const models = props.state.words;
    return [models?.selected, models?.proposal, models?.current].find((model) => model?.versionId === version.id) ?? null;
  };
  const status = (version: CodePageVersion) => versionStatus(version, props.state.active, t());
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
  };
  return (
    <Show
      when={!props.state.versionsFailed}
      fallback={<Empty icon="alert-triangle" tone="bad" title={t().versionsFailed} text={t().loadKeeps} />}
    >
      <div class="cp-runs cp-vers">
        <div class="cp-rleft">
          <div class="cp-rscroll" role="list" aria-label={v().versionsAll}>
            <For each={all()}>
              {(version) => (
                <div role="listitem">
                  <a
                    class="cp-vrow"
                    href={withQuery(props.data.href, { tab: "versions", version: version.id })}
                    aria-current={version.id === selected()?.id ? "true" : undefined}
                  >
                    <span class="cp-dot" data-tone={toneOf(status(version).tone)} aria-hidden="true" />
                    <b>{t().versionLine({ version: version.number })}</b>
                    <span class="cp-vst" data-tone={toneOf(status(version).tone)}>
                      {status(version).label}
                    </span>
                    <span class="cp-vm">{meta(version)}</span>
                  </a>
                </div>
              )}
            </For>
            <Show when={failed()}>
              <p class="cp-none" role="alert">
                {t().olderFailed}
              </p>
            </Show>
            <Show when={more()}>
              <div class="cp-more">
                <Button variant="text" icon={failed() ? "refresh" : "chevron-down"} busy={loading()} onClick={() => void loadOlder()}>
                  {t().olderVersions}
                </Button>
              </div>
            </Show>
          </div>
          {/* Only editors may read the source (F30), so only they get the way to it. */}
          <Show when={props.state.permission === "editor"}>
            <p class="cp-vhint">
              {v().versionsPullHint} <code>cld code pull</code>
            </p>
          </Show>
        </div>
        <div class="cp-rright">
          <a class="cp-back" href={withQuery(props.data.href, { tab: "versions" })}>
            <i class="ti ti-chevron-left" aria-hidden="true" />
            {v().versionsAll}
          </a>
          <Show
            when={selected() && words() ? { version: selected()!, words: words()! } : null}
            fallback={
              <Show
                when={props.state.selectionFailed || selected()}
                fallback={<Empty icon="list-search" title={t().pickVersion} text={null} />}
              >
                <Empty icon="alert-triangle" tone="bad" title={t().versionLoadFailed} text={t().selectionKeeps} />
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
        </div>
      </div>
    </Show>
  );
}

/** One version: its head, the approval while it waits, what changes, Gustav's words and the examples, without boxes. */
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
  const approval = () => {
    const version = props.version;
    if (version.active) return false;
    if (version.status === "rejected" || version.status === "changes_requested" || version.status === "pending") return true;
    return version.id === props.state.waiting?.id;
  };
  return (
    <>
      <section class="cp-dsec" aria-labelledby="cp-version-title">
        <div class="cp-dtop">
          <h3 id="cp-version-title">{t().versionLine({ version: props.version.number })}</h3>
          <span class="cp-state" data-tone={toneOf(status().tone)}>
            {status().label}
          </span>
        </div>
        <p class="cp-dfacts">
          <span>
            {t().versionMeta({
              name: props.version.createdBy?.name ?? null,
              date: props.text.short(props.version.createdAt),
              decision: props.version.decisionLabel,
            })}
          </span>
        </p>
        <Show when={approval()}>
          <VersionApproval data={props.data} state={props.state} version={props.version} text={props.text} onActivate={props.onActivate} />
        </Show>
      </section>
      <Changes words={props.words} text={props.text} />
      <Show when={props.words.description.text}>
        {(story) => (
          <section class="cp-dsec">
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

/**
 * The decision about a waiting version, flat under its head: one sentence and, when it is ready, the page's blue
 * primary "Switch on version n". What it changes stands in its own section below.
 *
 * Interim slot: once P5 (`feat/code-page-v2-rights`) lands, its flat `Approval` from `CodeProjectRights.tsx` moves to
 * one shared v2 part that Rights and this view both render (here without "See changes", which would point here).
 */
function VersionApproval(props: {
  data: CodePageData;
  state: CodePageReady;
  version: CodePageVersion;
  text: CodeProjectText;
  onActivate: () => void;
}) {
  const t = props.text.t;
  const running = () => props.state.active?.number ?? null;
  const number = () => props.version.number;
  const status = () => props.version.status;
  const decided = () => status() === "changes_requested" || status() === "rejected";
  const decidedBy = () => props.version.decidedBy?.name ?? null;
  const canSwitchOn = () =>
    status() !== "pending" && !decided() && switchOnReady(props.state) && props.state.waiting?.id === props.version.id;
  const phone = () => !props.data.activation.allowed && props.data.activation.reason === "phone";
  const sentence = () =>
    (status() === "pending"
      ? [t().approvalWaiting({ version: number() }), t().approvalAdminNext, t().approvalKeep({ running: running() })]
      : status() === "changes_requested"
        ? [
            t().approvalChanges({ version: number() }),
            t().approvalReviewed({ name: decidedBy() }),
            t().approvalKeepNow({ running: running() }),
          ]
        : status() === "rejected"
          ? [
              t().approvalRejected({ version: number() }),
              t().approvalRejectedBy({ name: decidedBy() }),
              t().approvalKeepNow({ running: running() }),
            ]
          : [
              personal(props.data)
                ? `${t().askBefore}${t().versionLine({ version: number() })}${t().askAfter}`
                : `${t().askBefore}${t().versionLine({ version: number() })}${t().askMiddle}${props.data.owner.title}${t().askAfter}`,
              t().approvalKeep({ running: running() }),
            ]
    )
      .filter(Boolean)
      .join(" ");
  return (
    <div class="cp-vapp">
      <p>{sentence()}</p>
      <Show when={decided() && props.version.decisionComment}>
        {(comment) => (
          <p>
            <span class="cp-muted">
              {status() === "changes_requested" ? t().messageFrom({ name: decidedBy() }) : t().reasonFrom({ name: decidedBy() })}:{" "}
            </span>
            {comment()}
          </p>
        )}
      </Show>
      <Show when={canSwitchOn() && props.data.activation.allowed}>
        {/* Blue as every page's primary; Gustav's deed stays plum. */}
        <div class="cp-deeds">
          <span class="k2-ui cp-ai" data-k2b-primary="blue">
            <Button variant="primary" icon="player-play" onClick={() => props.onActivate()}>
              {t().switchOnVersion({ version: number() })}
            </Button>
          </span>
        </div>
      </Show>
      <Show when={canSwitchOn() && phone()}>
        <p class="cp-muted">{t().phoneShort}</p>
      </Show>
    </div>
  );
}

/** What changed in access and triggers, in words, as signed rows; the unchanged rest folds into one line. */
function Changes(props: { words: CodeVersionReadModel; text: CodeProjectText }) {
  const t = props.text.t;
  const [open, setOpen] = createSignal(false);
  const changes = () => props.words.changes;
  const first = () => changes().state === "first";
  const moved = () => changes().rows.items.filter((row) => row.kind !== "same");
  const same = () => changes().rows.items.filter((row) => row.kind === "same");
  const sign = (kind: string) => (kind === "remove" ? "−" : kind === "same" ? "=" : "+");
  return (
    <section class="cp-dsec">
      <h3>
        {first() ? t().firstTitle : t().changesTitle}
        <Show when={!first()}>
          <span class="cp-c">{changes().text}</span>
        </Show>
      </h3>
      <Show when={first()}>
        <p class="cp-muted">{t().firstVersionNote}</p>
      </Show>
      <Show when={changes().state !== "unavailable"} fallback={<p class="cp-muted">{changes().text}</p>}>
        <ul class="cp-chg" aria-label={first() ? t().firstTitle : t().changesTitle}>
          <For each={[...moved(), ...(first() || open() ? same() : [])]}>
            {(row) => (
              <li data-kind={row.kind === "remove" ? "remove" : row.kind === "same" ? "same" : "add"}>
                <span class="cp-sign" aria-hidden="true">
                  {sign(row.kind)}
                </span>
                <span>
                  {row.text}
                  <Show when={row.note}>
                    <span class="cp-vm">{row.note}</span>
                  </Show>
                </span>
              </li>
            )}
          </For>
          <Show when={!first() && !open() && same().length > 0}>
            <li data-kind="same">
              <span class="cp-sign" aria-hidden="true">
                =
              </span>
              <span>
                {t().sameRows({ count: same().length + changes().rows.more })}{" "}
                <button type="button" class="cp-link" onClick={() => setOpen(true)}>
                  {t().seeAll}
                </button>
              </span>
            </li>
          </Show>
        </ul>
      </Show>
      <p class="cp-hint">{changes().assurance}</p>
    </section>
  );
}

/** The examples Gustav tried: what "successful" means, then each case with its result word and any difference. */
function Examples(props: { words: CodeVersionReadModel; text: CodeProjectText }) {
  const t = props.text.t;
  const examples = () => props.words.examples;
  return (
    <section class="cp-dsec">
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
                <span class="cp-vst" data-tone={example.state === "succeeded" ? "ok" : "bad"}>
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
