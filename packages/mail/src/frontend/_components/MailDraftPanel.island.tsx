import { Button, ButtonLink, LocaleProvider, NoticeCard, Placeholder, useLocale } from "@k2b/ui";
import type { ComponentProps } from "solid-js";
import { createSignal, Match, Show, Switch } from "solid-js";
import { apiClient } from "../../api/client";
import type { MailContactDirectory } from "../../contact-directory";
import { mailPageMessages } from "../pages-messages";
import { readApiError } from "./api-response";
import MailComposer, { type MailComposerHost } from "./MailComposer";
import { mailComposeWindowMessages } from "./mail-compose-window-messages";
import { MailContactDirectoryProvider } from "./mail-contact-directory-context";
import { type MailDelivery, showDeliveryToast } from "./mail-delivery-toast";

export type MailDraftPanelProps = Omit<ComponentProps<typeof MailComposer>, "host" | "initialSeed" | "popout"> & {
  contactDirectory: MailContactDirectory;
  editable: boolean;
};

/** Mail owns the complete editor and its normal review/send/undo path; its host owns no draft actions. */
export default function MailDraftPanel(props: MailDraftPanelProps) {
  const locale = useLocale();
  const t = () => mailPageMessages.resolve([locale()]).t;
  const windowText = () => mailComposeWindowMessages.resolve([locale()]).t;
  const [outcome, setOutcome] = createSignal<"closed" | "discarded" | "sent" | "moved" | null>(null);
  const [delivery, setDelivery] = createSignal<MailDelivery | null>(null);
  const [fullscreen, setFullscreen] = createSignal(false);
  const [reopenError, setReopenError] = createSignal<string | null>(null);
  const openDraft = (id: string) => {
    const href = `/app/mail/${encodeURIComponent(props.mailboxId)}/compose/${encodeURIComponent(id)}/panel`;
    // Undo restores this same draft: refresh its server state without adding a duplicate history entry or
    // starting a cross-document navigation animation. A recovery copy has a different identity and navigates.
    if (new URL(href, location.origin).href === location.href) location.reload();
    else location.assign(href);
  };
  const reopen = async (id: string) => {
    setReopenError(null);
    try {
      const response = await apiClient.mailboxes[":mailboxId"]["scheduled-sends"][":scheduledSendId"].cancel.$post({
        param: { mailboxId: props.mailboxId, scheduledSendId: id },
        json: { disposition: "draft" },
      });
      if (!response.ok) throw new Error(await readApiError(response, windowText().reopenFailed));
      openDraft((await response.json()).draftId);
    } catch (error) {
      setReopenError(error instanceof Error ? error.message : windowText().reopenFailed);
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
      showDeliveryToast(current, { locale: locale(), dateConfig: props.dateConfig, reopen: (id) => void reopen(id) });
    },
  };
  return (
    <LocaleProvider locale={locale()}>
      <MailContactDirectoryProvider value={props.contactDirectory}>
        <div class="mail-draft-panel">
          <Switch fallback={<MailComposer {...props} host={host} />}>
            <Match when={!props.editable || outcome()}>
              <Placeholder
                variant="panel"
                icon="ti ti-mail"
                title={
                  outcome() === "sent"
                    ? delivery()?.scheduledAt
                      ? windowText().scheduledTitle
                      : delivery()?.undoSeconds
                        ? windowText().sendingTitle
                        : windowText().sentTitle
                    : t().draft
                }
                action={
                  <ButtonLink variant="secondary" href={props.returnHref} target="_top">
                    {t().openCurrentDraft}
                  </ButtonLink>
                }
              />
            </Match>
          </Switch>
          <Show when={reopenError()}>
            {(error) => (
              <NoticeCard tone="danger" title={windowText().reopenFailedTitle} detail={error()}>
                <Button
                  variant="secondary"
                  onClick={() => {
                    const id = delivery()?.submissionId;
                    if (id) void reopen(id);
                  }}
                >
                  {windowText().retry}
                </Button>
              </NoticeCard>
            )}
          </Show>
        </div>
      </MailContactDirectoryProvider>
    </LocaleProvider>
  );
}
