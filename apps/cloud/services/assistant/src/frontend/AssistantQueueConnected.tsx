import type { AiDraftContentPart } from "@k2b/cloud/ai";
import { prompts, useLocale } from "@k2b/ui";
import type { Accessor, JSX, Setter } from "solid-js";
import { AssistantApiError, assistantApi } from "../api/client";
import AssistantQueue, { type AssistantQueueEntry } from "./AssistantQueue";
import { assistantMessages } from "./messages";
import { queueMessages } from "./queue-messages";
import { type QueueRemoval, removeQueuedEntry, sendQueuedEntryNow } from "./queue-send";
import AssistantQueueBoxV2 from "./v2/AssistantQueueBoxV2";

/**
 * What the chat lends its queue: the chat, its queued content, a fresh read, and the field. The three states live in
 * the chat, so a row that switches between its own line and the chip beside "Waiting for you" keeps them.
 */
export type AssistantQueueHost = {
  conversationId: Accessor<string | null>;
  content: (id: string) => readonly AiDraftContentPart[] | undefined;
  reload: () => Promise<unknown>;
  hasDraft: (conversationId: string) => boolean;
  generation: (conversationId: string) => number;
  /** Saves a message as the chat's draft while the field stays as it is, or with `null` what the field holds. Null: not saved. */
  saveDraft: (conversationId: string, content: readonly AiDraftContentPart[] | null) => Promise<{ revision: number } | null>;
  /** Which file kept the draft from being saved, in the person's language. */
  draftRefusal: (conversationId: string) => string | null;
  putIntoField: (conversationId: string, content: readonly AiDraftContentPart[], preserve: boolean) => void;
  fail: (message: string) => void;
  sendingId: Accessor<string | null>;
  setSendingId: Setter<string | null>;
  failedIds: Accessor<ReadonlySet<string>>;
  setFailedIds: Setter<ReadonlySet<string>>;
  busy: Accessor<boolean>;
  setBusy: Setter<boolean>;
};

/**
 * The queue with its actions, loaded with it on first use so the chat's own bundle carries none of them. "Send now",
 * "Remove" and "Edit" settle a lost answer through the entry's receipt (`queue-send.ts`) and read the queue again
 * afterwards. "Edit" asks before it replaces a draft in the field.
 */
export default function AssistantQueueConnected(props: {
  host: AssistantQueueHost;
  entries: readonly AssistantQueueEntry[];
  /** `box`: the v2 page's box between the plan and the field (mockup v2-assistant-panel-tabs v24). */
  layout: "line" | "chip" | "box";
  timeZone?: string;
  end?: JSX.Element;
}) {
  const locale = useLocale();
  const t = () => assistantMessages.resolve([locale()]).t;
  const texts = () => queueMessages.resolve([locale()]).t;
  const host = () => props.host;
  const ready = () => {
    const conversationId = host().conversationId();
    return conversationId && !host().sendingId() && !host().busy() ? conversationId : null;
  };
  const markFailed = (id: string, failed: boolean) =>
    host().setFailedIds((current) => {
      const next = new Set(current);
      if (failed) next.add(id);
      else next.delete(id);
      return next;
    });
  /** Runs a change of the queue that locks it meanwhile and reports a failure in the chat's status line. */
  const change = async (work: () => Promise<void>) => {
    host().setBusy(true);
    try {
      await work();
    } catch (error) {
      host().fail(error instanceof Error ? error.message : t().chatActionFailed);
    } finally {
      host().setBusy(false);
    }
  };

  const sendNow = async (entry: AssistantQueueEntry) => {
    const conversationId = ready();
    if (!conversationId) return;
    markFailed(entry.id, false);
    host().setSendingId(entry.id);
    try {
      const outcome = await sendQueuedEntryNow({
        send: () => assistantApi.sendQueuedMessageNow(conversationId, entry.id),
        receipt: () => assistantApi.queuedMessageSendReceipt(conversationId, entry.id),
        reload: host().reload,
      });
      markFailed(entry.id, outcome === "not-sent");
    } finally {
      host().setSendingId(null);
    }
  };
  const takeOut = (conversationId: string, entry: AssistantQueueEntry, edit?: { draftRevision: number }) =>
    removeQueuedEntry({
      remove: () => assistantApi.cancelQueuedMessage(conversationId, entry.id, edit),
      receipt: () => assistantApi.queuedMessageSendReceipt(conversationId, entry.id),
    });
  /** Says what kept an entry from leaving the queue; a refusal has its own words. */
  const explain = (result: QueueRemoval, unknown: string) => {
    if (result.state === "sent") host().fail(texts().alreadySent);
    else if (result.state === "unknown") host().fail(unknown);
    else if (result.state === "queued") {
      const refusal = result.error instanceof AssistantApiError ? result.error : null;
      if (refusal?.code === "draft_file_changed" || refusal?.code === "draft_changed")
        host().fail(`${refusal.message} ${texts().staysQueued}`);
      else host().fail(refusal?.message ?? texts().stillQueued);
    }
  };
  const remove = async (entry: AssistantQueueEntry) => {
    const conversationId = ready();
    if (!conversationId) return;
    await change(async () => {
      const result = await takeOut(conversationId, entry);
      if (result.state === "removed") markFailed(entry.id, false);
      await host().reload();
      explain(result, texts().removalUnknown);
    });
  };
  /**
   * "Edit" moves an entry from the queue into the field: one's own, or one whose sender may not go on. Cloud drops the
   * entry's files with it, so the draft takes the message first. If a file or this draft has changed by then, the entry
   * stays.
   */
  const edit = async (entry: AssistantQueueEntry) => {
    const conversationId = ready();
    const content = host().content(entry.id);
    if (!conversationId || !content) return;
    const generation = host().generation(conversationId);
    if (
      host().hasDraft(conversationId) &&
      !(await prompts.confirm(texts().replaceDraft, { title: texts().edit, confirmText: texts().edit }))
    )
      return;
    if (ready() !== conversationId) return;
    await change(async () => {
      const draft = await host().saveDraft(conversationId, content);
      if (!draft) {
        const reason = host().draftRefusal(conversationId);
        return host().fail(reason ? `${reason} ${texts().staysQueued}` : texts().stillQueued);
      }
      const result = await takeOut(conversationId, entry, { draftRevision: draft.revision });
      // While nobody can say what became of the entry, its text may exist only here: the field takes it, and says so.
      if (result.state === "removed" || result.state === "unknown")
        host().putIntoField(conversationId, content, generation !== host().generation(conversationId));
      else await host().saveDraft(conversationId, null);
      await host().reload();
      explain(result, texts().restoredUnknown);
    });
  };

  const layout = props.layout;
  if (layout === "box")
    return (
      <AssistantQueueBoxV2
        entries={props.entries}
        timeZone={props.timeZone}
        sendingId={host().sendingId()}
        failedIds={host().failedIds()}
        busy={host().busy()}
        onSendNow={(entry) => void sendNow(entry)}
        onEdit={(entry) => void edit(entry)}
        onRemove={(entry) => void remove(entry)}
      />
    );
  return (
    <AssistantQueue
      entries={props.entries}
      layout={layout}
      timeZone={props.timeZone}
      sendingId={host().sendingId()}
      failedIds={host().failedIds()}
      busy={host().busy()}
      onSendNow={(entry) => void sendNow(entry)}
      onEdit={(entry) => void edit(entry)}
      onRemove={(entry) => void remove(entry)}
      end={props.end}
    />
  );
}
