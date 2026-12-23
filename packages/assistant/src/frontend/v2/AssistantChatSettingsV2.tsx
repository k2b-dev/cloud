import type { AiConversation, AiEnrichmentRun, AiEnrichmentStatus } from "@k2b/cloud/ai";
import { isComposingKey } from "@k2b/stdlib/browser";
import { LocaleProvider, useLocale } from "@k2b/ui";
import {
  Button,
  Check,
  Chip,
  Dialog,
  Empty,
  Failed,
  Field,
  Illustration,
  Inline,
  Input,
  List,
  Loading,
  Menu,
  Notice,
  overlayParent,
  Row,
  Section,
} from "@k2b/ui/v2";
import { createSignal, For, type JSX, onCleanup, onMount, Show } from "solid-js";
import { render } from "solid-js/web";
import { AssistantApiError, assistantApi } from "../../api/client";
import { useAssistantText } from "../ui-copy";

/** What the settings show and save: a row of the sidebar carries it, so a row's edit needs no read first. */
export type EditableChat = Pick<AiConversation, "id" | "title" | "description" | "pinnedAt">;
/** Saved, or the person asked to archive the chat: its caller asks and archives as the chat's menu does. */
export type ChatSettingsResult = { action: "save"; conversation: AiConversation } | { action: "archive"; conversation: EditableChat };
export type ChatSettingsOptions = {
  /** Archiving waits, such as for a running answer or an open question; the reason says why. */
  archiveDisabled?: boolean;
  archiveDisabledReason?: string;
};

const formatRunTime = (iso: string, locale: string): string =>
  new Date(iso).toLocaleString(locale, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const formatRunDuration = (durationMs: number | null): string =>
  durationMs === null ? "–" : durationMs >= 1000 ? `${(durationMs / 1000).toFixed(1)}s` : `${durationMs}ms`;

/**
 * How Cloud finds this chat in its search: when it was indexed, its keywords, its last runs, and indexing again. A
 * queued run shows until a newer run arrives, read again every five seconds for three minutes at most.
 */
function SearchIndex(props: { conversationId: string }) {
  const text = useAssistantText();
  const locale = useLocale();
  const [status, setStatus] = createSignal<AiEnrichmentStatus | null>(null);
  const [runs, setRuns] = createSignal<AiEnrichmentRun[]>([]);
  const [state, setState] = createSignal<"loading" | "ready" | "failed">("loading");
  const [queuedAt, setQueuedAt] = createSignal<number | null>(null);
  const [reindexing, setReindexing] = createSignal(false);
  const [reindexFailed, setReindexFailed] = createSignal(false);
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    if (timer) clearInterval(timer);
    timer = undefined;
  };
  let read = 0;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    read++;
    stop();
  });
  const [unconfirmed, setUnconfirmed] = createSignal(false);
  const [reading, setReading] = createSignal(false);
  const load = async () => {
    if (reading()) return;
    const mine = ++read;
    setReading(true);
    try {
      const result = await assistantApi.getEnrichment(props.conversationId);
      if (mine !== read) return;
      setStatus(result.status);
      setRuns(result.runs);
      setState("ready");
      setUnconfirmed(false);
      const queued = queuedAt();
      if (queued && result.runs.some((run) => Date.parse(run.createdAt) >= queued)) {
        setQueuedAt(null);
        stop();
      }
    } catch {
      if (mine === read) setState("failed");
    } finally {
      if (mine === read) setReading(false);
    }
  };
  const reindex = async () => {
    if (reindexing() || queuedAt()) return;
    setReindexing(true);
    setReindexFailed(false);
    try {
      await assistantApi.reindexConversation(props.conversationId);
      if (disposed) return;
      setQueuedAt(Date.now() - 1_000);
      stop();
      timer = setInterval(() => {
        const queued = queuedAt();
        if (!queued || Date.now() - queued > 180_000) {
          setUnconfirmed(true);
          setQueuedAt(null);
          return stop();
        }
        void load();
      }, 5_000);
      void load();
    } catch {
      setReindexFailed(true);
    } finally {
      setReindexing(false);
    }
  };
  onMount(() => void load());
  const statusLine = () => {
    if (queuedAt() && state() !== "failed") return text("Reindex queued — running in the background…");
    const current = status();
    if (!current) return text("Index state unavailable.");
    if (!current.enrichedAt) return text("Not indexed yet — the next background run will pick this chat up.");
    const indexed = `${text("Last indexed")} ${formatRunTime(current.enrichedAt, locale())}`;
    return `${indexed} · ${text(current.dirty ? "changes pending" : "up to date")}`;
  };
  const runState = (run: AiEnrichmentRun) =>
    run.status === "ok"
      ? (["ok", text("ok")] as const)
      : run.status === "failed"
        ? (["bad", text("failed")] as const)
        : (["warn", text("skipped")] as const);
  const result = (run: AiEnrichmentRun) =>
    run.status === "failed"
      ? (run.error ?? text("failed"))
      : `${run.keywordsCount} ${text("keywords")}${run.titleUpdated ? ` · ${text("title updated")}` : ""}`;
  return (
    <Section
      level={3}
      title={text("Search index")}
      summary={status() || state() === "ready" ? statusLine() : undefined}
      actions={[
        {
          label: text(queuedAt() ? "Queued" : "Reindex"),
          icon: "refresh",
          busy: reindexing(),
          disabled: Boolean(queuedAt()) || state() !== "ready" || reading(),
          onClick: () => void reindex(),
        },
      ]}
    >
      <Show when={(state() === "failed" && runs().length > 0) || unconfirmed()}>
        <Notice tone="bad" actions={[{ label: text("Reload status"), busy: reading(), onClick: () => void load() }]}>
          {unconfirmed() ? text("Indexing has not been confirmed.") : text("Index state unavailable.")}
        </Notice>
      </Show>
      <Show when={reindexFailed()}>
        <Notice tone="bad">{text("The chat could not be indexed again. Try again.")}</Notice>
      </Show>
      <Show when={(status()?.keywords.length ?? 0) > 0}>
        <Inline>
          <For each={status()?.keywords ?? []}>{(keyword) => <Chip>{keyword}</Chip>}</For>
        </Inline>
      </Show>
      <Show
        when={state() !== "failed" || runs().length > 0}
        fallback={
          // no run is there to keep, so the failure stands where the runs would; it stays while the state is read again
          // every few seconds, and only a person's own retry puts the loading lines in its place
          <Show when={!unconfirmed()}>
            <Failed
              title={text("Index status not loaded")}
              titleLevel={4}
              text={text("You can {action}.")}
              retryLabel={text("try again")}
              onRetry={() => {
                setState("loading");
                void load();
              }}
            />
          </Show>
        }
      >
        {/* A list, not a table: the runs are few, and a table here would load the table's code with the chat. */}
        <Show when={state() !== "loading"} fallback={<Loading rows={3} lines={2} />}>
          <Show
            when={runs().length > 0}
            fallback={
              <Empty
                illustration={<Illustration name="welcome" />}
                title={text("No index runs yet")}
                titleLevel={4}
                text={text("Once this chat has been indexed, the run appears here.")}
              />
            }
          >
            <List label={text("Index runs")}>
              <For each={runs()}>
                {(run) => (
                  <Row
                    lines={[result(run), `${run.trigger} · ${formatRunDuration(run.durationMs)}`]}
                    time={formatRunTime(run.createdAt, locale())}
                    state={{ status: runState(run)[0], label: runState(run)[1] }}
                  />
                )}
              </For>
            </List>
          </Show>
        </Show>
      </Show>
    </Section>
  );
}

function ChatSettings(props: { conversation: EditableChat; options: ChatSettingsOptions; close: (result?: ChatSettingsResult) => void }) {
  const text = useAssistantText();
  const initial = {
    title: props.conversation.title,
    description: props.conversation.description,
    pinned: Boolean(props.conversation.pinnedAt),
  };
  const [title, setTitle] = createSignal(initial.title);
  const [description, setDescription] = createSignal(initial.description);
  const [pinned, setPinned] = createSignal(initial.pinned);
  const [saving, setSaving] = createSignal(false);
  /** Why the last save failed, said in this page's words for a code it knows (else empty); null while nothing failed. */
  const [failed, setFailed] = createSignal<string | null>(null);
  const reasons: Record<string, string> = {
    NOT_FOUND: text("This chat no longer exists."),
    BAD_INPUT: text("Check the name and the description."),
    FORBIDDEN: text("You may not change this chat."),
    UNAUTHENTICATED: text("You are signed out. Sign in again."),
  };
  const [tried, setTried] = createSignal(false);
  const changed = () => title() !== initial.title || description() !== initial.description || pinned() !== initial.pinned;
  const nameMissing = () => !title().trim();
  const save = async () => {
    setTried(true);
    if (saving() || !changed() || nameMissing()) return;
    setSaving(true);
    setFailed(null);
    try {
      const conversation = await assistantApi.updateConversation(props.conversation.id, {
        title: title().trim(),
        description: description().trim(),
        pinned: pinned(),
      });
      props.close({ action: "save", conversation });
    } catch (error) {
      // The server's own words stay out: they are English and technical. Only a known code adds its reason.
      setFailed((error instanceof AssistantApiError && error.code && reasons[error.code]) || "");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      title={text("Chat Settings")}
      meta={props.conversation.title}
      wide
      open
      onOpenChange={(open) => !open && props.close()}
      foot={
        <>
          <Menu
            label={text("More actions")}
            variant="ghost"
            items={[
              {
                label: text("Archive chat"),
                icon: "archive",
                disabled: props.options.archiveDisabled,
                description: props.options.archiveDisabled ? props.options.archiveDisabledReason : undefined,
                onClick: () => props.close({ action: "archive", conversation: props.conversation }),
              },
            ]}
          />
          <Button onClick={() => props.close()}>{text("Cancel")}</Button>
          <Button variant="primary" busy={saving()} disabled={!changed()} onClick={() => void save()}>
            {text("Save")}
          </Button>
        </>
      }
    >
      <Field
        name="title"
        label={text("Name")}
        hint={text("Shown in the chat list and header.")}
        error={tried() && nameMissing() ? text("Name is required.") : undefined}
      >
        <Input
          value={title()}
          maxLength={120}
          onInput={setTitle}
          onKeyDown={(event) => event.key === "Enter" && !isComposingKey(event) && void save()}
        />
      </Field>
      <Field
        name="description"
        label={text("Description")}
        optional={text("optional")}
        hint={text("Optional context shown with this chat.")}
      >
        <Input
          multiline
          rows={3}
          maxLength={500}
          value={description()}
          placeholder={text("Optional context for this chat...")}
          onInput={setDescription}
        />
      </Field>
      <Check
        switch
        label={text("Pin this chat")}
        description={text("Keep this chat at the top of your chat list.")}
        checked={pinned()}
        onChange={setPinned}
      />
      <Show when={failed() !== null}>
        <Notice tone="bad">
          {text("The chat could not be saved. Your changes are still here.")} {failed()}
        </Notice>
      </Show>
      <SearchIndex conversationId={props.conversation.id} />
    </Dialog>
  );
}

/**
 * The chat's settings on v2: its name, description and pin, how search finds it, and archiving it from the quiet menu
 * of the foot. Opened from code where the focused control stands; `Dialog` gives the focus back to what opened it.
 */
export const openChatSettingsV2 = (
  conversation: EditableChat,
  locale: string,
  options: ChatSettingsOptions = {},
): Promise<ChatSettingsResult | undefined> =>
  new Promise((resolve) => {
    const host = document.createElement("div");
    host.className = "k2-ui";
    host.style.display = "contents";
    overlayParent().append(host);
    let stop = () => {};
    const close = (result?: ChatSettingsResult) => {
      stop();
      host.remove();
      resolve(result);
    };
    stop = render(
      (): JSX.Element => (
        <LocaleProvider locale={locale}>
          <ChatSettings conversation={conversation} options={options} close={close} />
        </LocaleProvider>
      ),
      host,
    );
  });
