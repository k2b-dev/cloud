import { dates } from "@k2b/stdlib";
import { type Action, Empty, Notice, useLocale } from "@k2b/ui/v2";
import type { ComponentProps } from "solid-js";
import { createSignal, Match, onCleanup, Show, Switch } from "solid-js";
import { apiClient } from "../../api/client";
import type { MailContactDirectory } from "../../contact-directory";
import { mailPageMessages } from "../pages-messages";
import { readApiError } from "./api-response";
import type MailComposer from "./MailComposer";
import type { MailComposerHost } from "./MailComposer";
import { MailDraftPanelComposer } from "./MailDraftPanelComposer";
import { mailComposeWindowMessages } from "./mail-compose-window-messages";
import { MailContactDirectoryProvider } from "./mail-contact-directory-context";
import type { MailDelivery } from "./mail-delivery-toast";

export type MailDraftPanelProps = Omit<ComponentProps<typeof MailComposer>, "host" | "initialSeed" | "popout"> & {
  contactDirectory: MailContactDirectory;
  editable: boolean;
};

/**
 * Mail owns the complete editor and its normal review/send/undo path; its host owns no draft actions. The frame and
 * its states are UI v2; the composer inside is Mail's shared composer, as in the v2 mailbox's compose windows.
 *
 * After a send the panel's own state is the one confirmation, in place of Mail's delivery toast: the frame is a narrow
 * place where a toast would lie over the state and repeat its words. While the send can be undone the state counts
 * the seconds down and offers Undo (Change for a planned send); then it says the message is on its way.
 */
export default function MailDraftPanel(props: MailDraftPanelProps) {
  const locale = useLocale();
  const t = () => mailPageMessages.resolve([locale()]).t;
  const windowText = () => mailComposeWindowMessages.resolve([locale()]).t;
  const [outcome, setOutcome] = createSignal<"closed" | "discarded" | "sent" | "moved" | null>(null);
  const [delivery, setDelivery] = createSignal<MailDelivery | null>(null);
  const [remaining, setRemaining] = createSignal(0);
  const [fullscreen, setFullscreen] = createSignal(false);
  const [reopenError, setReopenError] = createSignal<string | null>(null);
  const [reopening, setReopening] = createSignal(false);
  let countdown: ReturnType<typeof setInterval> | undefined;
  onCleanup(() => clearInterval(countdown));
  const openDraft = (id: string) => {
    const href = `/app/mail/${encodeURIComponent(props.mailboxId)}/compose/${encodeURIComponent(id)}/panel`;
    // Undo restores this same draft: refresh its server state without adding a duplicate history entry or
    // starting a cross-document navigation animation. A recovery copy has a different identity and navigates.
    if (new URL(href, location.origin).href === location.href) location.reload();
    else location.assign(href);
  };
  const reopen = async (id: string) => {
    setReopenError(null);
    setReopening(true);
    try {
      const response = await apiClient.mailboxes[":mailboxId"]["scheduled-sends"][":scheduledSendId"].cancel.$post({
        param: { mailboxId: props.mailboxId, scheduledSendId: id },
        json: { disposition: "draft" },
      });
      if (!response.ok) throw new Error(await readApiError(response, windowText().reopenFailed));
      openDraft((await response.json()).draftId);
    } catch (error) {
      setReopenError(error instanceof Error ? error.message : windowText().reopenFailed);
    } finally {
      setReopening(false);
    }
  };
  const host: MailComposerHost = {
    leave: setOutcome,
    openDraft,
    fresh: false,
    fullscreen,
    toggleFullscreen: () => setFullscreen((value) => !value),
    register: () => {},
    messageSource: () => null,
    delivered: (current) => {
      setDelivery(current);
      clearInterval(countdown);
      setRemaining(current.scheduledAt || !current.submissionId ? 0 : current.undoSeconds);
      if (remaining() > 0)
        countdown = setInterval(() => {
          setRemaining((seconds) => Math.max(0, seconds - 1));
          if (remaining() === 0) clearInterval(countdown);
        }, 1000);
    },
  };
  /** The one sentence of the state: what happens to the message now, or that this draft is not edited here. */
  const sentence = () => {
    const current = delivery();
    if (outcome() !== "sent" || !current) return t().draft;
    if (current.scheduledAt) return windowText().scheduledFor({ value: dates.formatDateTime(current.scheduledAt, props.dateConfig) });
    return remaining() > 0 ? windowText().sendingIn({ seconds: remaining() }) : windowText().sent;
  };
  /** Undo while the send waits, Change for a planned send: both bring the draft back here. */
  const takeBack = (): Action | undefined => {
    const id = delivery()?.submissionId;
    if (outcome() !== "sent" || !id || reopenError()) return undefined;
    if (delivery()?.scheduledAt) return { label: windowText().change, busy: reopening(), onClick: () => void reopen(id) };
    return remaining() > 0 ? { label: windowText().undo, busy: reopening(), onClick: () => void reopen(id) } : undefined;
  };
  const currentDraft = (): Action => ({ label: t().openCurrentDraft, href: props.returnHref });
  return (
    <MailContactDirectoryProvider value={props.contactDirectory}>
      <Show when={reopenError()}>
        {(error) => (
          <Notice
            tone="bad"
            title={windowText().reopenFailedTitle}
            actions={[
              {
                label: windowText().retry,
                busy: reopening(),
                onClick: () => {
                  const id = delivery()?.submissionId;
                  if (id) void reopen(id);
                },
              },
            ]}
          >
            {error()}
          </Notice>
        )}
      </Show>
      <Switch fallback={<MailDraftPanelComposer {...props} host={host} />}>
        <Match when={!props.editable || outcome()}>
          <Empty
            fill
            icon={outcome() === "sent" ? "send" : "mail"}
            text={sentence()}
            action={takeBack() ?? currentDraft()}
            secondary={takeBack() ? currentDraft() : undefined}
          />
        </Match>
      </Switch>
    </MailContactDirectoryProvider>
  );
}
