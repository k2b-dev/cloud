import { refreshCurrentPath } from "@k2b/ssr/nav";
import { Bar, Canvas, Pane, Text } from "@k2b/ui/v2";
import { For, type JSX, Show } from "solid-js";
import type { CodeVersionReadModel } from "../../../contracts/code-read-model";
import type { CodePageData, CodePageReady, CodePageVersion } from "../data";
import { versionMeta, versionStatus, versionTone } from "../page-kit";
import { VersionHistory } from "../VersionHistory";
import type { CodeProjectText } from "./CodeProject";
import { CodeProjectApproval, CodeProjectDiff } from "./CodeProjectApproval";
import { Empty } from "./parts";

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
  const selected = () => props.state.diff?.version ?? null;
  const title = () => (selected() ? t().versionLine({ version: selected()!.number }) : t().pickVersion);
  const words = (): CodeVersionReadModel | null => {
    const version = selected();
    if (!version) return null;
    const models = props.state.words;
    return [models?.selected, models?.proposal, models?.current].find((model) => model?.versionId === version.id) ?? null;
  };
  // Loading again keeps the address, so the chosen version stays chosen.
  const retry = () => ({ label: v().tryAgain, onClick: () => void refreshCurrentPath() });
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
                <div class="cp-rscroll cp-vlist">
                  <VersionHistory data={props.data} state={props.state} text={props.text} label={v().versionsAll} />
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
          <span class="cp-state" data-tone={versionTone(status().tone) ?? "none"}>
            {status().label}
          </span>
          <span>{versionMeta(props.version, props.text)}</span>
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
