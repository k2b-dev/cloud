import { mutation as mutations } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { createMemo, on, onCleanup } from "solid-js";
import { apiClient } from "../../api/client";
import type { ConversationContentSummary } from "../../service/conversation-summary";
import { readApiError } from "./api-response";
import type { MailSummaryGenerateMode } from "./MailConversationSummaryCard";
import { mailConversationUiMessages } from "./mail-conversation-ui-messages";
import { createRetryToasts } from "./mail-feedback";
import { mailSummaryMessages } from "./mail-summary-messages";
import { captureMailWorkspaceRefreshError } from "./mail-workspace-refresh";

type SummaryGenerate = { mailboxId: string; conversationId: string; expectedSummaryRevision: number; mode: MailSummaryGenerateMode };

/**
 * A person asks the AI for the open conversation's summary, anew (`replace`) or from where it stopped (`rolling`): the
 * summary then shows "being written" until the live update brings the text. A failed request offers Retry; a failed
 * update of the view after it repeats only the update; a change of mailbox aborts the request. The v1 reader and the
 * v2 pilot ask through this.
 */
export function createMailSummaryGenerate(props: {
  mailboxId: () => string;
  conversationId: () => string | null;
  summary: () => ConversationContentSummary | null;
  /** Shows the new summary state in the view; read when the request succeeds. */
  onSaved: () => (conversationId: string, summary: ConversationContentSummary) => Promise<void>;
}) {
  const locale = useLocale();
  const t = createMemo(() => mailConversationUiMessages.resolve([locale()]).t);
  const summaryText = createMemo(() => mailSummaryMessages.resolve([locale()]).t);
  const request = createMemo(
    on(props.mailboxId, () => {
      let active = true;
      const retryToasts = createRetryToasts();
      /** The summary was asked for, only the view is stale, so Retry repeats the refresh, not the request. */
      const reportRefreshFailure = (error: Error, refresh: () => Promise<void>): void =>
        retryToasts(error.message, {
          title: t().summaryRefreshFailed,
          retryLabel: t().retry,
          retry: async () => {
            const next = await captureMailWorkspaceRefreshError(refresh);
            if (next && active) reportRefreshFailure(next, refresh);
          },
        });
      const current = mutations.create<void, SummaryGenerate, { request: SummaryGenerate }>({
        onBefore: (generate) => ({ request: generate }),
        mutation: async ({ mailboxId, conversationId, expectedSummaryRevision, mode }, { abortSignal }) => {
          if (!active) throw new DOMException("Mailbox changed", "AbortError");
          const onSaved = props.onSaved();
          const response = await apiClient.mailboxes[":mailboxId"].conversations[":conversationId"].summary.generate.$post(
            { param: { mailboxId, conversationId }, json: { expectedSummaryRevision, mode } },
            { init: { signal: abortSignal } },
          );
          if (!response.ok) throw new Error(await readApiError(response, summaryText().generateFailed));
          const state = await response.json();
          abortSignal.throwIfAborted();
          const refresh = () => onSaved(conversationId, state);
          const refreshError = await captureMailWorkspaceRefreshError(refresh);
          if (refreshError && active) reportRefreshFailure(refreshError, refresh);
        },
        onError: (error, context) =>
          retryToasts(error.message, { retryLabel: t().retry, retry: () => context && current.mutate(context.request) }),
      });
      onCleanup(() => {
        active = false;
        current.abort();
      });
      return current;
    }),
  );
  const generate = (mode: MailSummaryGenerateMode) => {
    const conversationId = props.conversationId();
    const current = props.summary();
    const instance = request();
    if (!conversationId || !current || instance.loading()) return;
    void instance.mutate({ mailboxId: props.mailboxId(), conversationId, expectedSummaryRevision: current.summaryRevision, mode });
  };
  return { generate, generating: () => request().loading() };
}
