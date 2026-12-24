import type { AiMemoryLearningChange, AiMemoryLearningRun } from "@k2b/cloud/ai";
import { query } from "@k2b/stdlib/solid";
import { LocaleProvider, useLocale } from "@k2b/ui";
import { Button, Dialog, Digest, Empty, Facts, Failed, Illustration, List, Loading, Notice, overlayParent, Row, Text } from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, Show } from "solid-js";
import { render } from "solid-js/web";
import { assistantApi } from "../../api/client";
import { assistantConversationHref } from "../assistant-navigation";
import { useAssistantCopy, useAssistantText } from "../ui-copy";

/** The private learning history opens on demand, newest first. Expanding one run keeps its chat link and cursor. */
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
      <Text weight="strong">{text("Learning run details")}</Text>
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
          <Empty
            illustration={<Illustration name="done" />}
            title={text("Nothing saved")}
            titleLevel={3}
            text={text("This run found nothing that Gustav should remember for good.")}
          />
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
  const activity = query.create({
    source: () => cursors().at(-1),
    load: (before, { abortSignal }) => assistantApi.listMemoryLearningRuns({ before, perPage: PAGE_SIZE, signal: abortSignal }),
  });
  // While a cursor changes, neither the old entries nor their Next button belong to the requested page.
  const runs = () => (activity.error() || activity.stale() ? undefined : activity.data());
  // The count as the first page found it: runs that arrive later stand before that page, never in the pages after it.
  // The last page (no `nextCursor`) is the last of the count.
  const total = createMemo<number>((previous) => {
    const loaded = runs();
    return loaded && page() === 1 ? loaded.total : previous;
  }, 0);
  const pages = createMemo(() => (runs()?.nextCursor ? Math.max(page() + 1, Math.ceil(total() / PAGE_SIZE)) : page()));
  const paged = () => page() > 1 || !!runs()?.nextCursor;
  const busy = () => activity.loading() || activity.refreshing();
  return (
    <Dialog
      title={text("Personalization learning activity")}
      meta={text("See when Gustav learned from completed private-chat turns, consolidated workflows, and exactly what changed.")}
      wide
      open
      onOpenChange={(open) => !open && props.close()}
      foot={
        paged() && (
          <>
            <Button disabled={page() <= 1 || busy()} onClick={() => setCursors((list) => list.slice(0, -1))}>
              {text("Previous")}
            </Button>
            <Button
              disabled={!runs()?.nextCursor || busy()}
              onClick={() => {
                const next = runs()?.nextCursor;
                if (next) setCursors((list) => [...list, next]);
              }}
            >
              {text("Next")}
            </Button>
          </>
        )
      }
    >
      <Show
        when={runs()}
        fallback={
          <Show when={activity.error()} fallback={<Loading rows={4} lines={2} lead="timeline" />}>
            <Failed
              title={text("Learning activity not loaded")}
              titleLevel={3}
              text={text("You can {action}.")}
              retryLabel={text("try again")}
              onRetry={() => void activity.refresh()}
            />
          </Show>
        }
      >
        {(loaded) => (
          <Show
            when={loaded().runs.length > 0}
            fallback={
              <Empty
                illustration={<Illustration name="welcome" />}
                title={text("No learning runs yet")}
                titleLevel={3}
                text={text("Once Gustav has checked a private chat, the run appears here.")}
              />
            }
          >
            <Digest
              timeline
              label={text("Personalization learning runs")}
              activity={loaded().runs.map((run) => ({
                id: run.id,
                icon: run.status === "failed" ? "alert-circle" : run.kind === "workflow" ? "repeat" : "message",
                tone: words.state(run),
                text: run.conversationTitle,
                description: words.line(run),
                time: formatTime(run.createdAt, locale()),
                at: run.createdAt,
                href: run.conversationId
                  ? assistantConversationHref(globalThis.location?.href ?? "/app/assistant", run.conversationId)
                  : undefined,
                detail: () => <RunDetails run={run} />,
              }))}
            />
            <Show when={paged()}>
              <Text muted>{copy().learningRunsPage({ count: total(), page: page(), pages: pages() })}</Text>
            </Show>
          </Show>
        )}
      </Show>
    </Dialog>
  );
}

export const openLearningActivityV2 = (locale: string) => mount(locale, (close) => <LearningActivity close={close} />);
