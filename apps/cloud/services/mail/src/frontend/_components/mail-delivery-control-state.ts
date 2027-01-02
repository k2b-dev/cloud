import { swapPage } from "@k2b/ssr/nav";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { toast, useLocale } from "@k2b/ui";
import { createEffect, createMemo, createRoot, createSignal, onCleanup } from "solid-js";
import { apiClient } from "../../api/client";
import type { DeliveryRecoveryRecipientMode, MailDraft } from "../../contracts";
import type { MessageDetail } from "../../service/messages";
import { readApiError } from "./api-response";
import { mailDraftHref } from "./mail-compose-route";
import { mailComposeWindowMessages } from "./mail-compose-window-messages";
import { mailConversationUiMessages } from "./mail-conversation-ui-messages";
import { takeDeliveryBack, turnedSince } from "./mail-delivery-undo";
import { mailSendFailureReason, messageDeliveryControlLabel, undoSendSecondsRemaining } from "./mail-message-presentation";
import { buildMailListHref } from "./mail-navigation";

export type MailMessageDelivery = NonNullable<MessageDetail["delivery"]>;

/** The send waits for its mailbox to be signed in again; its next look has no meaningful time. */
export const waitsForSignIn = (delivery: MailMessageDelivery): boolean =>
  delivery.state === "scheduled" && delivery.lastErrorCode === "MAILBOX_AUTH_REQUIRED";

const SENT_COPY_CODES = ["SENT_APPEND_FAILED", "SENT_COPY_LEASE_EXPIRED", "SENT_RECONCILIATION_FAILED"];

/**
 * What a delivery that needs the person is, as both readers name it: the undo window, a planned send, a delayed one
 * (retrying, or waiting for the mailbox's sign-in), one that failed, one only some recipients got, one whose outcome is
 * unclear, one sent without its copy in Sent, or another that needs a look.
 */
export type MailDeliveryKind = "undo" | "scheduled" | "retrying" | "signIn" | "failed" | "partial" | "unclear" | "sentCopy" | "attention";

export const mailDeliveryKind = (delivery: MailMessageDelivery): MailDeliveryKind => {
  if (delivery.state === "undo_window") return "undo";
  if (delivery.state === "scheduled") return waitsForSignIn(delivery) ? "signIn" : delivery.lastErrorCode ? "retrying" : "scheduled";
  if (delivery.lastErrorCode === "SMTP_PARTIAL_ACCEPTANCE") return "partial";
  if (delivery.state === "unknown" || delivery.lastErrorCode === "AMBIGUOUS_SMTP_OUTCOME") return "unclear";
  if (SENT_COPY_CODES.includes(delivery.lastErrorCode ?? "")) return "sentCopy";
  if (delivery.state === "failed" || delivery.state === "reconciled_unsent") return "failed";
  return "attention";
};

/** What happened to the delivery and what it means, in a sentence or two. */
export const deliveryExplanation = (delivery: MailMessageDelivery, locale: string): string => {
  const t = mailConversationUiMessages.resolve([locale]).t;
  if (delivery.lastErrorCode === "SMTP_PARTIAL_ACCEPTANCE") {
    return t.partialExplanation;
  }
  if (delivery.state === "unknown" || delivery.lastErrorCode === "AMBIGUOUS_SMTP_OUTCOME") {
    return t.unknownExplanation;
  }
  if (waitsForSignIn(delivery)) return t.waitingForSignInExplanation;
  if (delivery.state === "scheduled" && delivery.lastErrorCode === "SMTP_TRANSIENT_REJECTION") return t.transientRejectionExplanation;
  if (delivery.state === "scheduled" && delivery.lastErrorCode) {
    return t.retryExplanation({ attempt: delivery.attempt, total: delivery.maxAttempts });
  }
  if (SENT_COPY_CODES.includes(delivery.lastErrorCode ?? "")) {
    return t.sentCopyExplanation;
  }
  if (["failed", "reconciled_unsent"].includes(delivery.state)) {
    return `${mailSendFailureReason(delivery.lastErrorCode, locale)} ${t.remainsDraft}`;
  }
  return t.deliveryNeedsAttention;
};

/** The deed that fixes a failed send: the recipients, the delivery options, the message, or a look and a new send. */
export const failedActionLabel = (delivery: MailMessageDelivery, locale: string): string => {
  const t = mailConversationUiMessages.resolve([locale]).t;
  const code = delivery.lastErrorCode ?? "";
  if (["SMTP_NO_RECIPIENTS_ACCEPTED", "EENVELOPE"].includes(code)) return t.reviewRecipients;
  if (code === "SMTP_DSN_UNSUPPORTED") return t.reviewDeliveryOptions;
  if (code.includes("SIZE")) return t.editMessage;
  return t.reviewResend;
};

/**
 * The deeds on a message's delivery, shared by v1's control and v2's notice: the seconds left to undo (the workspace is
 * reconciled once when they run out), cancelling a planned or retrying send back into its draft, and a recovery draft
 * for the recipients left or for everyone. Each opens the draft it brings: in its conversation with `onOpenDraft`, else
 * on the compose page. Somebody who has turned to writing since the press (`written`) is offered it instead.
 */
export function createMailDeliveryControl(props: {
  readonly mailboxId: string;
  readonly requestUrl: string;
  readonly delivery: MailMessageDelivery;
  readonly canWrite: boolean;
  readonly onReconcile: () => Promise<void>;
  readonly onOpenDraft?: ((draftId: string, written?: boolean) => void) | undefined;
}) {
  const locale = useLocale();
  const t = createMemo(() => mailConversationUiMessages.resolve([locale()]).t);
  const [now, setNow] = createSignal(Date.now());
  let expiryTimer: number | undefined;
  let reconciledSubmissionId: string | null = null;

  type Brought = { draftId: string; written: boolean };
  /** The reply box of this conversation as it was at the press: by the answer another conversation can be open. */
  type Press = { state: MailMessageDelivery["state"]; box: typeof props.onOpenDraft };
  const press = (): Press => ({ state: props.delivery.state, box: props.onOpenDraft });
  /** This message is no longer on the screen, such as when the conversation refreshed before the answer came. */
  let left = false;
  const composeHref = (draftId: string) =>
    mailDraftHref(props.mailboxId, draftId, buildMailListHref(new URL(props.requestUrl, window.location.origin)));
  const openDraft = (draftId: string) => (props.onOpenDraft ? props.onOpenDraft(draftId) : swapPage(composeHref(draftId)));
  /** Without a reply box that offers it, the way to a draft the person did not wait for stands in the toast. */
  const wayTo = ({ draftId, written }: Brought, box: Press["box"]) =>
    (written || left) && !box ? { label: t().openDraft, href: composeHref(draftId) } : null;
  const receiveDraft = ({ draftId, written }: Brought, box: Press["box"]) => {
    if (box) box(draftId, written);
    else if (!written && !left) swapPage(composeHref(draftId));
    void props.onReconcile().catch(() => undefined);
  };

  const clearExpiryTimer = () => {
    if (expiryTimer !== undefined) window.clearTimeout(expiryTimer);
    expiryTimer = undefined;
  };
  const remainingSeconds = createMemo(() => undoSendSecondsRemaining(props.delivery.undoUntil, now()));
  const visible = createMemo(() => {
    if (!messageDeliveryControlLabel(props.delivery, props.canWrite)) return false;
    return props.delivery.state !== "undo_window" || remainingSeconds() !== 0;
  });

  const reconcileAfterExpiry = () => {
    if (reconciledSubmissionId === props.delivery.submissionId) return;
    reconciledSubmissionId = props.delivery.submissionId;
    void props.onReconcile().catch(() => undefined);
  };

  createEffect(() => {
    clearExpiryTimer();
    const submissionId = props.delivery.submissionId;
    const undoUntil = props.delivery.state === "undo_window" ? props.delivery.undoUntil : null;
    if (reconciledSubmissionId !== submissionId) reconciledSubmissionId = null;
    if (!undoUntil || typeof window === "undefined") return;
    const deadline = Date.parse(undoUntil);
    if (!Number.isFinite(deadline)) return;

    const tick = () => {
      const current = Date.now();
      setNow(current);
      const remainingMilliseconds = deadline - current;
      if (remainingMilliseconds <= 0) {
        clearExpiryTimer();
        reconcileAfterExpiry();
        return;
      }
      const nextSecond = remainingMilliseconds % 1000 || 1000;
      expiryTimer = window.setTimeout(tick, Math.min(remainingMilliseconds, nextSecond + 20));
    };
    tick();
  });

  // What was asked for goes on without this message: its answer still brings the draft, or says why not.
  const cancel = createRoot(() =>
    mutations.create<Brought, { submissionId: string }, Press>({
      onBefore: press,
      mutation: ({ submissionId }) =>
        takeDeliveryBack({
          mailboxId: props.mailboxId,
          submissionId,
          failed: t().undoSendFailed,
          unanswered: mailComposeWindowMessages.resolve([locale()]).t.reopenUnanswered,
        }),
      onSuccess: (result, context) => {
        // a planned send names what happened in its title; an undo says it in one short line
        const action = wayTo(result, context?.box);
        if (context?.state === "scheduled") toast.success(t().scheduledCancelledDraft, { title: t().sendCancelled, action });
        else toast.success(t().sendUndone, { action });
        receiveDraft(result, context?.box);
      },
      onError: (error) => toast.error(error.message),
    }),
  );

  const recoveryDraft = createRoot(() =>
    mutations.create<Brought, { mode: DeliveryRecoveryRecipientMode }, Press>({
      onBefore: press,
      mutation: async ({ mode }) => {
        const written = turnedSince();
        const response = await apiClient.mailboxes[":mailboxId"]["scheduled-sends"][":scheduledSendId"]["recovery-draft"].$post({
          param: { mailboxId: props.mailboxId, scheduledSendId: props.delivery.submissionId },
          json: { recipientMode: mode, includeAttachments: true, idempotencyKey: crypto.randomUUID() },
        });
        if (!response.ok) throw new Error(await readApiError(response, t().recoveryDraftFailed));
        const draft: MailDraft = await response.json();
        return { draftId: draft.id, written: written() };
      },
      onSuccess: (result, context) => {
        const action = wayTo(result, context?.box);
        if (action) toast.success(t().recoveryDraftWaits, { title: t().recoveryDraftReady, action });
        receiveDraft(result, context?.box);
      },
      onError: (error) => toast.error(error.message),
    }),
  );

  onCleanup(() => {
    clearExpiryTimer();
    left = true;
  });

  return { remainingSeconds, visible, cancel, recoveryDraft, openDraft };
}
