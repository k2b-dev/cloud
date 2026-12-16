import { type ToastHandle, toast, useLocale } from "@k2b/ui";
import { Button, Dialog, Notice, Text } from "@k2b/ui/v2";
import { createEffect, createMemo, Match, onCleanup, Show, Switch } from "solid-js";
import type { MailDraft } from "../../../contracts";
import { createMailComposeIntent, type MailComposeIntentProps } from "../mail-compose-intent-state";
import { mailSenderIdentityStatusMessages, senderUnavailableDetail } from "../mail-sender-identity-status";

/**
 * "New message" on UI v2 when the mailbox page was asked for it (`?compose=1`: an email link, a Command, or New message
 * where the browser knew no sender): it opens the draft at once, in the mailbox under it, from its remembered or else
 * its default sender, with what the link brings (`createMailComposeIntent`, auto start). Nothing is chosen first; the
 * draft's "Von" is the one choice. Only what keeps the draft from opening shows, as one notice in a dialog: no
 * mailbox to write from, a link that is not valid, a Command that failed, senders that do not load, or no verified
 * sender (with the way to its settings). `open` shows the draft, `onClose` ends it and leaves the mailbox as it is.
 */
export function MailComposeDialogV2(props: MailComposeIntentProps & { open: (draft: MailDraft) => void; onClose: () => void }) {
  const intent = createMailComposeIntent(props, props.open);
  const t = intent.t;
  const locale = useLocale();
  const senderText = createMemo(() => mailSenderIdentityStatusMessages.resolve([locale()]).t);
  // the draft is on its way: a quiet progress toast, as New message in the mailbox
  createEffect(() => {
    if (!intent.autoStartPending()) return;
    const progress: ToastHandle = toast(t().preparingMessage, { progress: "indeterminate", duration: 0, iconClass: "ti ti-pencil" });
    onCleanup(() => progress.dismiss());
  });
  const problem = () =>
    props.mailboxes.length === 0 ||
    Boolean(intent.intentError()) ||
    Boolean(intent.commandError()) ||
    Boolean(intent.identityError()) ||
    intent.senderUnavailable();
  // A failed creation was already said (with its own Retry), and a cancelled choice of a Command needs nothing more: the
  // mailbox stays as it is, without the request's address.
  createEffect(() => {
    if (problem()) return;
    if (intent.draftCreation.error() || (intent.commandSettled() && !intent.commandDone())) props.onClose();
  });
  const missing = () => intent.senderUnavailable() && !intent.intentError() && !intent.commandError() && props.mailboxes.length > 0;
  const empty = () => intent.allIdentities().length === 0;
  return (
    <Dialog
      title={missing() ? (empty() ? senderText().missing : senderText().cannotSend) : t().newMessage}
      mark={missing() ? { icon: "alert-circle", color: "#dc2626" } : undefined}
      open={!intent.autoStartPending() && intent.settingsState() !== "open" && problem()}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      foot={
        <>
          <Button onClick={props.onClose}>{t().cancel}</Button>
          <Show when={missing() && intent.selectedMailbox()?.canManage}>
            <Button variant="primary" busy={intent.settingsState() === "loading"} onClick={() => void intent.openSenderSettings()}>
              {empty() ? senderText().setup : senderText().openSenderSettings}
            </Button>
          </Show>
        </>
      }
    >
      <Switch>
        <Match when={props.mailboxes.length === 0}>
          <Notice tone="warn" title={t().noWritableMailbox}>
            {t().noWritableMailboxDescription}
          </Notice>
        </Match>
        <Match when={intent.intentError()}>{(message) => <Notice tone="bad">{message()}</Notice>}</Match>
        <Match when={intent.commandError()}>
          {(error) => (
            <Notice
              tone="bad"
              actions={[
                {
                  label: t().retry,
                  disabled: intent.commandLoading(),
                  onClick: () =>
                    void intent
                      .retryCommand()?.()
                      .catch(() => {}),
                },
              ]}
            >
              {error()}
            </Notice>
          )}
        </Match>
        <Match when={intent.identityError()}>
          {(message) => (
            <Notice tone="bad" actions={[{ label: t().retry, onClick: () => void intent.identityResults.refresh() }]}>
              {message()}
            </Notice>
          )}
        </Match>
        {/* the mailbox has no verified sender: once one is set up and verified, the draft opens by itself */}
        <Match when={intent.senderUnavailable()}>
          <Text>
            {empty()
              ? senderText().missingFor({ name: intent.selectedMailbox()?.name ?? "" })
              : senderUnavailableDetail(intent.allIdentities(), locale())}
            {intent.selectedMailbox()?.canManage ? "" : ` ${senderText().askAdmin}`}
          </Text>
        </Match>
      </Switch>
    </Dialog>
  );
}
