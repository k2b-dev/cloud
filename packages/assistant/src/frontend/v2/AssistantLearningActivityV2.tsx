import type { AiMemoryLearningChange, AiMemoryLearningRun } from "@k2b/cloud/ai";
import { LocaleProvider, useLocale } from "@k2b/ui";
import { Button, Dialog, Empty, Facts, Failed, List, Loading, Notice, overlayParent, Row, Text } from "@k2b/ui/v2";
import { createMemo, createResource, createSignal, For, type JSX, Show } from "solid-js";
import { render } from "solid-js/web";
import { assistantApi } from "../../api/client";
import { assistantConversationHref } from "../assistant-navigation";
import { useAssistantCopy, useAssistantText } from "../ui-copy";

/**
 * What Gustav learned for Personalization, run by run, as a v2 dialog: each run a row with its chat, what changed and
 * its state; its details one press away. Lists, not tables: the dialog loads with its first press, and a table would
 * load the table's code with the chat. Pages of twenty runs, newest first, by cursor.
 */
const PAGE_SIZE = 20;

const formatTime = (iso: string, locale: string): string =>
  new Date(iso).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
const formatDuration = (durationMs: number | null): string =>
  durationMs === null ? "–" : durationMs >= 1_000 ? `${(durationMs / 1_000).toFixed(1)}s` : `${durationMs}ms`;

/** Mounts one dialog of this module with the page's locale; resolves when it closes. */
const mount = (locale: string, dialog: (close: () => void) => JSX.Element): Promise<void> =>
  new Promise((resolve) => {
    const host = document.createElement("div");
    host.className = "k2-ui";
    host.style.display = "contents";
    overlayParent().append(host);
    let stop = () => {};
    const close = () => {
      stop();
      host.remove();
      resolve();
    };
    stop = render(() => <LocaleProvider locale={locale}>{dialog(close)}</LocaleProvider>, host);
  });

/** What a run changed, in words: "1 added · 2 updated", or "No changes". */
const changesOf = (run: AiMemoryLearningRun, text: (value: string) => string) =>
  [
    run.addedCount ? `${run.addedCount} ${text("added")}` : "",
    run.updatedCount ? `${run.updatedCount} ${text("updated")}` : "",
    run.mergedCount ? `${run.mergedCount} ${text("merged")}` : "",
    run.retiredCount ? `${run.retiredCount} ${text("retired")}` : "",
  ]
    .filter(Boolean)
    .join(" · ") || text("No changes");

const useRunWords = () => {
  const text = useAssistantText();
  return {
    text,
    summary: (run: AiMemoryLearningRun) => changesOf(run, text),
    kind: (run: AiMemoryLearningRun) => text(run.kind === "workflow" ? "Repeated workflow" : "Chat turn"),
    /** State, kind and, for a run that ended with changes or failed, what changed. */
    line: (run: AiMemoryLearningRun) =>
      [
        { running: text("Running"), ok: text("Learned"), skipped: text("No changes"), failed: text("Failed") }[run.status],
        text(run.kind === "workflow" ? "Repeated workflow" : "Chat turn"),
        run.status === "ok" || run.status === "failed" ? changesOf(run, text) : "",
      ]
        .filter(Boolean)
        .join(" · "),
    status: (run: AiMemoryLearningRun) =>
      ({ running: text("Running"), ok: text("Learned"), skipped: text("No changes"), failed: text("Failed") })[run.status],
    /** Only a learned or a failed run asks for attention; the others say their state in words. */
    state: (run: AiMemoryLearningRun) => (run.status === "ok" ? ("ok" as const) : run.status === "failed" ? ("bad" as const) : undefined),
    change: (change: AiMemoryLearningChange) =>
      ({ added: text("Added"), updated: text("Updated"), merged: text("Merged"), retired: text("Retired") })[change.action],
    memoryKind: (change: AiMemoryLearningChange) =>
      text(change.kind === "preference" ? "Preference" : change.kind === "workflow" ? "Workflow" : "Fact"),
  };
};

function RunDetails(props: { run: AiMemoryLearningRun }) {
  const words = useRunWords();
  const { text } = words;
  const locale = useLocale();
  return (
    <>
      <Show when={props.run.error}>{(error) => <Notice tone="bad">{error()}</Notice>}</Show>
      <Facts
        items={[
          { label: text("Evidence chat"), value: props.run.conversationTitle },
          { label: text("Run"), value: words.kind(props.run) },
          { label: text("Status"), value: words.status(props.run) },
          { label: text("Changes"), value: words.summary(props.run) },
          { label: text("Tokens"), value: props.run.accountedTokens.toLocaleString(locale()) },
          { label: text("Duration"), value: formatDuration(props.run.durationMs) },
          ...(props.run.modelId ? [{ label: text("Model"), value: props.run.modelId, mono: true }] : []),
        ]}
      />
      <Show
        when={props.run.changes.length > 0}
        fallback={
          <Empty icon="history" text={`${text("No personalization changed")} ${text("This run found nothing durable to save.")}`} />
        }
      >
        <List label={text("Memories changed by this learning run")}>
          <For each={props.run.changes}>
            {(change) => (
              <Row
                lines={[
                  change.content,
                  [
                    words.change(change),
                    words.memoryKind(change),
                    change.resourceRef ? `${text("Cloud resource")} ${change.resourceRef.type}:${change.resourceRef.id}` : "",
                    change.previousContent ? `${text("Previous value")}: ${change.previousContent}` : "",
                  ]
                    .filter(Boolean)
                    .join(" · "),
                ]}
              />
            )}
          </For>
        </List>
      </Show>
    </>
  );
}

function LearningActivity(props: { close: () => void }) {
  const words = useRunWords();
  const { text } = words;
  const copy = useAssistantCopy();
  const locale = useLocale();
  // The cursor of each page so far (the first has none): Next adds the page's `nextCursor`, Previous goes back one. Runs
  // that arrive meanwhile never shift the pages behind.
  const [cursors, setCursors] = createSignal<(string | undefined)[]>([undefined]);
  const page = () => cursors().length;
  const [activity, { refetch }] = createResource(
    () => ({ before: cursors().at(-1) }),
    ({ before }) => assistantApi.listMemoryLearningRuns({ before, perPage: PAGE_SIZE }),
  );
  // A resource in error throws when read: every read asks for the error first.
  const runs = () => (activity.error ? undefined : activity());
  // The count as the first page found it: runs that arrive later stand before that page, never in the pages after it.
  // The last page (no `nextCursor`) is the last of the count.
  const total = createMemo<number>((previous) => {
    const loaded = runs();
    return loaded && page() === 1 ? loaded.total : previous;
  }, 0);
  const pages = createMemo(() => (runs()?.nextCursor ? Math.max(page() + 1, Math.ceil(total() / PAGE_SIZE)) : page()));
  const [detail, setDetail] = createSignal<AiMemoryLearningRun>();
  const paged = () => page() > 1 || !!runs()?.nextCursor;
  const back = () => setDetail(undefined);
  return (
    <Dialog
      title={detail() ? text("Learning run details") : text("Personalization learning activity")}
      meta={
        detail()
          ? formatTime(detail()!.createdAt, locale())
          : text("See when Gustav learned from completed private-chat turns, consolidated workflows, and exactly what changed.")
      }
      wide
      open
      onOpenChange={(open) => !open && (detail() ? back() : props.close())}
      foot={
        detail() ? (
          <Button icon="chevron-left" onClick={back}>
            {text("Back")}
          </Button>
        ) : paged() ? (
          <>
            <Button disabled={page() <= 1 || activity.loading} onClick={() => setCursors((list) => list.slice(0, -1))}>
              {text("Previous")}
            </Button>
            <Button
              disabled={!runs()?.nextCursor || activity.loading}
              onClick={() => {
                const next = runs()?.nextCursor;
                if (next) setCursors((list) => [...list, next]);
              }}
            >
              {text("Next")}
            </Button>
          </>
        ) : undefined
      }
    >
      <Show
        when={detail()}
        fallback={
          <Show
            when={runs()}
            fallback={
              <Show when={activity.error} fallback={<Loading rows={4} lines={2} />}>
                <Failed text={text("Could not load learning activity")} onRetry={() => void refetch()} />
              </Show>
            }
          >
            {(loaded) => (
              <Show
                when={loaded().runs.length > 0}
                fallback={
                  <Empty
                    icon="history"
                    text={text("No learning runs yet. Activity appears after Gustav checks a completed private-chat turn.")}
                  />
                }
              >
                <List label={text("Personalization learning runs")}>
                  <For each={loaded().runs}>
                    {(run) => (
                      <Row
                        // Its state in words, all four: the dot alone would tell learned from failed only by colour.
                        lines={[run.conversationTitle, words.line(run)]}
                        time={formatTime(run.createdAt, locale())}
                        state={words.state(run) ? { status: words.state(run)!, label: words.status(run) } : undefined}
                        href={
                          run.conversationId
                            ? assistantConversationHref(globalThis.location?.href ?? "/app/assistant", run.conversationId)
                            : undefined
                        }
                        action={{ label: text("Details"), onClick: () => setDetail(run) }}
                      />
                    )}
                  </For>
                </List>
                <Show when={paged()}>
                  <Text muted>{copy().learningRunsPage({ count: total(), page: page(), pages: pages() })}</Text>
                </Show>
              </Show>
            )}
          </Show>
        }
      >
        {(run) => <RunDetails run={run()} />}
      </Show>
    </Dialog>
  );
}

export const openLearningActivityV2 = (locale: string) => mount(locale, (close) => <LearningActivity close={close} />);
