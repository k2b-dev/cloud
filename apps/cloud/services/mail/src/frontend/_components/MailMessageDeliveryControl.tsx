import { type DateContext, dates } from "@k2b/stdlib";
import { Button, prompts, useLocale } from "@k2b/ui";
import { createMemo, onCleanup, Show } from "solid-js";
import type { DeliveryRecoveryRecipientMode } from "../../contracts";
import { mailConversationUiMessages } from "./mail-conversation-ui-messages";
import {
  createMailDeliveryControl,
  deliveryExplanation,
  failedActionLabel,
  type MailMessageDelivery,
  waitsForSignIn,
} from "./mail-delivery-control-state";
import { messageDeliveryControlLabel } from "./mail-message-presentation";

export default function MailMessageDeliveryControl(props: {
  mailboxId: string;
  requestUrl: string;
  delivery: MailMessageDelivery;
  canWrite: boolean;
  dateConfig: DateContext;
  onReconcile: () => Promise<void>;
  /** Opens the returned draft in its conversation, at the message's place; without it the compose page opens. */
  onOpenDraft?: (draftId: string, written?: boolean) => void;
}) {
  const locale = useLocale();
  const t = createMemo(() => mailConversationUiMessages.resolve([locale()]).t);
  let scheduledDialogOpen = false;
  let closeScheduledDialog: (() => void) | null = null;
  const { remainingSeconds, visible, cancel, recoveryDraft, openDraft } = createMailDeliveryControl(props);

  const label = createMemo(() => {
    const action = messageDeliveryControlLabel(props.delivery, props.canWrite);
    const localizedAction =
      props.delivery.state === "undo_window"
        ? t().undoSend
        : props.delivery.state === "scheduled" && props.delivery.lastErrorCode
          ? waitsForSignIn(props.delivery)
            ? t().waitingForSignIn
            : props.delivery.lastErrorCode === "SMTP_TRANSIENT_REJECTION"
              ? t().tryingAgain
              : t().retryControl({ attempt: props.delivery.attempt, total: props.delivery.maxAttempts })
          : props.delivery.state === "scheduled"
            ? t().scheduled
            : props.delivery.lastErrorCode === "SMTP_PARTIAL_ACCEPTANCE"
              ? t().partiallySent
              : props.delivery.state === "unknown" || props.delivery.lastErrorCode === "AMBIGUOUS_SMTP_OUTCOME"
                ? t().deliveryUnclear
                : ["SENT_APPEND_FAILED", "SENT_COPY_LEASE_EXPIRED", "SENT_RECONCILIATION_FAILED"].includes(
                      props.delivery.lastErrorCode ?? "",
                    )
                  ? t().sentNotSaved
                  : props.delivery.state === "failed" || props.delivery.state === "reconciled_unsent"
                    ? t().couldNotSend
                    : t().deliveryNeedsAttention;
    const remaining = remainingSeconds();
    return action && props.delivery.state === "undo_window" && remaining !== null ? `${localizedAction} · ${remaining}s` : localizedAction;
  });

  const openDeliveryDetails = async () => {
    if (scheduledDialogOpen) return;
    scheduledDialogOpen = true;
    const submissionId = props.delivery.submissionId;
    const scheduledAt = props.delivery.scheduledAt;
    const dateConfig = props.dateConfig;
    const retrying = props.delivery.state === "scheduled" && Boolean(props.delivery.lastErrorCode);
    const scheduled = props.delivery.state === "scheduled" && !retrying;
    const failed = props.delivery.state === "failed" || props.delivery.state === "reconciled_unsent";
    const partial = props.delivery.lastErrorCode === "SMTP_PARTIAL_ACCEPTANCE";
    const unclear = props.delivery.state === "unknown" || props.delivery.lastErrorCode === "AMBIGUOUS_SMTP_OUTCOME";
    const sentCopyProblem = ["SENT_APPEND_FAILED", "SENT_COPY_LEASE_EXPIRED", "SENT_RECONCILIATION_FAILED"].includes(
      props.delivery.lastErrorCode ?? "",
    );
    try {
      await prompts.dialog<void>(
        (close) => {
          closeScheduledDialog = () => close();
          const cancelQueuedSend = async () => {
            if ((await cancel.mutate({ submissionId })) === "success") close();
          };

          const editDraft = () => {
            close();
            openDraft(props.delivery.draftId);
          };

          const prepareRecoveryDraft = async (mode: DeliveryRecoveryRecipientMode) => {
            if (mode === "all") {
              const confirmed = await prompts.confirm(partial ? t().duplicatePartialWarning : t().duplicateUnknownWarning, {
                title: t().createDraftForEveryone,
                confirmText: t().createDraft,
              });
              if (!confirmed) return;
            }
            close();
            recoveryDraft.mutate({ mode });
          };

          const checkAgain = async () => {
            await props.onReconcile();
            close();
          };

          return (
            <div class="flex flex-col gap-4">
              <Show when={props.delivery.state === "scheduled" && !waitsForSignIn(props.delivery)}>
                <div class="rounded-[var(--ui-radius-control)] bg-[var(--ui-surface-subtle)] px-3 py-2">
                  <p class="text-xs font-medium text-dimmed">{retrying ? t().nextDeliveryAttempt : t().scheduledDelivery}</p>
                  <p class="mt-1 text-sm font-semibold text-primary">{dates.formatDateTime(scheduledAt, dateConfig)}</p>
                  <p class="mt-1 text-xs text-dimmed">{t().timeZone({ value: dateConfig.timeZone ?? t().localTimeZone })}</p>
                </div>
              </Show>
              <p class="text-sm text-secondary">{scheduled ? t().cancelToDrafts : deliveryExplanation(props.delivery, locale())}</p>
              <Show when={partial && (props.delivery.acceptedRecipients.length > 0 || props.delivery.rejectedRecipients.length > 0)}>
                <div class="grid gap-3 rounded-[var(--ui-radius-control)] bg-[var(--ui-surface-subtle)] px-3 py-2 text-xs">
                  <Show when={props.delivery.acceptedRecipients.length > 0}>
                    <div>
                      <p class="font-semibold text-primary">{t().acceptedByServer}</p>
                      <p class="mt-1 break-words text-secondary">{props.delivery.acceptedRecipients.join(", ")}</p>
                    </div>
                  </Show>
                  <Show when={props.delivery.rejectedRecipients.length > 0}>
                    <div>
                      <p class="font-semibold text-primary">{t().notAccepted}</p>
                      <p class="mt-1 break-words text-secondary">{props.delivery.rejectedRecipients.join(", ")}</p>
                    </div>
                  </Show>
                </div>
              </Show>
              <Show when={props.delivery.lastErrorCode || props.delivery.lastErrorMessage}>
                <details class="text-xs text-dimmed">
                  <summary class="cursor-pointer select-none font-medium">{t().technicalDetails}</summary>
                  <div class="mt-2 break-words rounded-[var(--ui-radius-control)] bg-[var(--ui-surface-subtle)] px-3 py-2">
                    <Show when={props.delivery.lastErrorCode}>
                      <p>{props.delivery.lastErrorCode}</p>
                    </Show>
                    <Show when={props.delivery.lastErrorMessage}>
                      <p class="mt-1">{props.delivery.lastErrorMessage}</p>
                    </Show>
                  </div>
                </details>
              </Show>
              <div class="flex flex-wrap items-center justify-end gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  type="button"
                  disabled={cancel.loading() || recoveryDraft.loading()}
                  onClick={() => close()}
                >
                  {scheduled || retrying ? t().keepDelivery : t().close}
                </Button>
                <Show when={props.canWrite && (scheduled || retrying)}>
                  <Button variant="danger" size="sm" type="button" disabled={cancel.loading()} onClick={() => void cancelQueuedSend()}>
                    <i class={`ti ${cancel.loading() ? "ti-loader-2 animate-spin" : "ti-calendar-cancel"}`} aria-hidden="true" />
                    {retrying ? t().cancelRetryEdit : t().cancelSend}
                  </Button>
                </Show>
                <Show when={props.canWrite && failed}>
                  <Button variant="primary" size="sm" type="button" onClick={editDraft}>
                    <i class="ti ti-pencil" aria-hidden="true" />
                    {failedActionLabel(props.delivery, locale())}
                  </Button>
                </Show>
                <Show when={props.canWrite && partial}>
                  <Button
                    variant="secondary"
                    size="sm"
                    type="button"
                    disabled={recoveryDraft.loading()}
                    onClick={() => void prepareRecoveryDraft("all")}
                  >
                    {t().reviewEveryone}
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    type="button"
                    loading={recoveryDraft.loading()}
                    loadingLabel={t().preparingDraft}
                    onClick={() => void prepareRecoveryDraft("remaining")}
                  >
                    {t().reviewRemaining}
                  </Button>
                </Show>
                <Show when={unclear}>
                  <Button variant="secondary" size="sm" type="button" onClick={() => void checkAgain()}>
                    {t().checkAgain}
                  </Button>
                  <Show when={props.canWrite}>
                    <Button
                      variant="warning"
                      size="sm"
                      type="button"
                      disabled={recoveryDraft.loading()}
                      onClick={() => void prepareRecoveryDraft("all")}
                    >
                      {t().reviewResendDraft}
                    </Button>
                  </Show>
                </Show>
              </div>
            </div>
          );
        },
        {
          title: scheduled
            ? t().scheduledMessage
            : retrying
              ? t().deliveryDelayed
              : partial
                ? t().partiallySent
                : unclear
                  ? t().deliveryUnclear
                  : sentCopyProblem
                    ? t().sentNotSaved
                    : failed
                      ? t().couldNotSend
                      : t().deliveryNeedsAttention,
          icon: scheduled ? "ti ti-calendar-time" : failed ? "ti ti-alert-circle" : "ti ti-alert-triangle",
        },
      );
    } finally {
      scheduledDialogOpen = false;
      closeScheduledDialog = null;
    }
  };

  onCleanup(() => {
    closeScheduledDialog?.();
    closeScheduledDialog = null;
  });

  return (
    <Show when={visible() && label()}>
      {(actionLabel) => (
        <div class="flex flex-wrap items-center gap-2 px-3 pb-1">
          <Button
            type="button"
            variant={
              props.delivery.state === "undo_window" || (props.delivery.state === "scheduled" && Boolean(props.delivery.lastErrorCode))
                ? "warning"
                : props.delivery.state === "failed" || props.delivery.state === "reconciled_unsent"
                  ? "danger"
                  : "subtle"
            }
            size="xs"
            loading={cancel.loading()}
            data-mail-undo-send={props.delivery.state === "undo_window" ? "" : undefined}
            data-mail-scheduled-send={props.delivery.state === "scheduled" ? "" : undefined}
            aria-label={
              props.delivery.state === "undo_window" && remainingSeconds() !== null
                ? t().undoSeconds({ seconds: remainingSeconds()! })
                : t().viewDeliveryDetails
            }
            title={
              props.delivery.state === "undo_window"
                ? t().cancelRestoreDraft
                : props.delivery.state === "scheduled"
                  ? t().scheduledFor({ value: dates.formatDateTime(props.delivery.scheduledAt, props.dateConfig) })
                  : t().viewDeliveryDetails
            }
            onClick={() =>
              props.delivery.state !== "undo_window"
                ? void openDeliveryDetails()
                : void cancel.mutate({ submissionId: props.delivery.submissionId })
            }
          >
            <i
              class={`ti ${
                props.delivery.state === "undo_window"
                  ? "ti-arrow-back-up"
                  : props.delivery.state === "scheduled" && !props.delivery.lastErrorCode
                    ? "ti-clock"
                    : props.delivery.state === "scheduled"
                      ? waitsForSignIn(props.delivery)
                        ? "ti-lock"
                        : "ti-refresh"
                      : props.delivery.state === "failed" || props.delivery.state === "reconciled_unsent"
                        ? "ti-alert-circle"
                        : "ti-alert-triangle"
              }`}
              aria-hidden="true"
            />
            <span>{actionLabel()}</span>
          </Button>
        </div>
      )}
    </Show>
  );
}
