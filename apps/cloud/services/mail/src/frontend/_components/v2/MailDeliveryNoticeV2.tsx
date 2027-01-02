import { type DateContext, dates } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { type Action, Dialog, Notice, type NoticeProps } from "@k2b/ui/v2";
import { createMemo, Show } from "solid-js";
import type { DeliveryRecoveryRecipientMode } from "../../../contracts";
import { mailConversationUiMessages } from "../mail-conversation-ui-messages";
import {
  createMailDeliveryControl,
  deliveryExplanation,
  failedActionLabel,
  type MailMessageDelivery,
  mailDeliveryKind,
} from "../mail-delivery-control-state";
import { messageDeliveryPresentation } from "../mail-message-presentation";
import type { MailV2Text } from "./mail-v2-messages";

type NoticeView = Pick<NoticeProps, "tone" | "icon" | "title" | "meta"> & {
  text?: string;
  actions?: readonly [Action] | readonly [Action, Action];
  primary?: Action;
};

/**
 * The delivery of a message the person sent, where it needs them, as one notice in the message's band (v1's control
 * and its details dialog in one place): the seconds left to undo, a planned send and its time, a delayed send and why,
 * a send that failed, reached only some recipients or has an unclear outcome, or one sent without its copy in Sent.
 * The words say what happened; the deeds (undo, cancel back into the draft, open the draft, a recovery draft, check
 * again) are those of v1 (`createMailDeliveryControl`). Sending again to everyone asks first, since some may already
 * have it. A delivery that needs nothing (sent, or sending) shows nothing.
 */
export function MailDeliveryNoticeV2(props: {
  mailboxId: string;
  requestUrl: string;
  delivery: MailMessageDelivery;
  canWrite: boolean;
  dateConfig: DateContext;
  text: MailV2Text;
  onReconcile: () => Promise<void>;
  /** Opens the draft a deed brings in its conversation; without it the compose page opens. */
  onOpenDraft?: ((draftId: string, written?: boolean) => void) | undefined;
}) {
  const locale = useLocale();
  const t = createMemo(() => mailConversationUiMessages.resolve([locale()]).t);
  const control = createMailDeliveryControl(props);
  const when = (at: string) => dates.formatDateTime(at, props.dateConfig);

  const recover = async (mode: DeliveryRecoveryRecipientMode) => {
    if (mode === "all") {
      const partial = props.delivery.lastErrorCode === "SMTP_PARTIAL_ACCEPTANCE";
      const agreed = await Dialog.confirm({
        title: t().createDraftForEveryone,
        description: partial ? t().duplicatePartialWarning : t().duplicateUnknownWarning,
        confirm: t().createDraft,
      });
      if (!agreed) return;
    }
    control.recoveryDraft.mutate({ mode });
  };
  const cancelSend = (label: string): Action => ({
    label,
    disabled: control.cancel.loading(),
    onClick: () => void control.cancel.mutate({ submissionId: props.delivery.submissionId }),
  });

  const view = createMemo((): NoticeView => {
    const delivery = props.delivery;
    const explanation = deliveryExplanation(delivery, locale());
    const label = messageDeliveryPresentation(delivery, locale())?.label ?? t().deliveryNeedsAttention;
    const busy = control.recoveryDraft.loading();
    switch (mailDeliveryKind(delivery)) {
      case "undo":
        return {
          tone: "note",
          icon: "send",
          title: props.text.sendingIn({ seconds: control.remainingSeconds() ?? 0 }),
          primary: cancelSend(props.text.undo),
        };
      case "scheduled":
        return {
          tone: "note",
          icon: "calendar-time",
          title: t().scheduledFor({ value: when(delivery.scheduledAt) }),
          ...(props.canWrite ? { actions: [cancelSend(t().cancelSend)] as const } : {}),
        };
      case "retrying":
        return {
          tone: "warn",
          icon: "refresh",
          title: t().deliveryDelayed,
          meta: props.text.nextAttempt({ value: when(delivery.scheduledAt) }),
          text: explanation,
          ...(props.canWrite ? { actions: [cancelSend(t().cancelRetryEdit)] as const } : {}),
        };
      case "signIn":
        return {
          tone: "warn",
          icon: "lock",
          title: label,
          text: explanation,
          ...(props.canWrite ? { actions: [cancelSend(t().cancelRetryEdit)] as const } : {}),
        };
      case "failed":
        return {
          tone: "bad",
          title: label,
          text: explanation,
          ...(props.canWrite
            ? { primary: { label: failedActionLabel(delivery, locale()), onClick: () => control.openDraft(delivery.draftId) } }
            : {}),
        };
      case "partial": {
        const lists = [
          ...(delivery.acceptedRecipients.length > 0
            ? [props.text.recipientList({ label: t().acceptedByServer, recipients: delivery.acceptedRecipients.join(", ") })]
            : []),
          ...(delivery.rejectedRecipients.length > 0
            ? [props.text.recipientList({ label: t().notAccepted, recipients: delivery.rejectedRecipients.join(", ") })]
            : []),
        ];
        return {
          tone: "warn",
          title: label,
          text: [explanation, ...lists].join(" "),
          ...(props.canWrite
            ? {
                actions: [{ label: t().reviewEveryone, disabled: busy, onClick: () => void recover("all") }] as const,
                primary: { label: t().reviewRemaining, disabled: busy, onClick: () => void recover("remaining") },
              }
            : {}),
        };
      }
      case "unclear":
        return {
          tone: "warn",
          title: label,
          text: explanation,
          ...(props.canWrite
            ? { actions: [{ label: t().reviewResendDraft, disabled: busy, onClick: () => void recover("all") }] as const }
            : {}),
          primary: { label: t().checkAgain, onClick: () => void props.onReconcile().catch(() => undefined) },
        };
      case "sentCopy":
      case "attention":
        return { tone: "warn", title: label, text: explanation };
    }
  });

  // `Notice` takes either text buttons or one quiet deed before a primary one. The notice stays in place while its
  // words change (the seconds of the undo tick), so the focus on its button stays too.
  const quietBeforePrimary = () => {
    const actions = view().actions;
    return actions?.length === 1 ? ([actions[0]] as const) : undefined;
  };
  return (
    <Show when={control.visible()}>
      <Show
        when={view().primary}
        fallback={
          <Notice tone={view().tone} icon={view().icon} title={view().title} meta={view().meta} actions={view().actions}>
            {view().text}
          </Notice>
        }
      >
        {(primary) => (
          <Notice
            tone={view().tone}
            icon={view().icon}
            title={view().title}
            meta={view().meta}
            primary={primary()}
            actions={quietBeforePrimary()}
          >
            {view().text}
          </Notice>
        )}
      </Show>
    </Show>
  );
}
