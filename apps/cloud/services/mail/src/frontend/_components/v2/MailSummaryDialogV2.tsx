import { mutation } from "@k2b/stdlib/solid";
import { Button, Dialog, Field, Input, Notice, Text, useLocale } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { apiClient } from "../../../api/client";
import type { ConversationContentSummary } from "../../../service/conversation-summary";
import { readApiError } from "../api-response";
import { mailConversationUiMessages } from "../mail-conversation-ui-messages";

/**
 * The conversation whose summary is written, with its text and revision as they were when the dialog opened: plain values,
 * never the workspace's store, which a live refresh changes in place. A save meanwhile is then a conflict the server
 * refuses, which stands at the field.
 */
export type MailSummaryTarget = {
  mailboxId: string;
  conversationId: string;
  text: string | null;
  revision: number;
  remove?: boolean;
  fromHistory?: boolean;
};

/**
 * A person writes a conversation's summary; an empty text removes it. Only a save the server took closes the dialog: a
 * refusal (too long, changed meanwhile) or a lost connection stands at the field, and the text stays to change. While a
 * save runs the field is locked and the dialog waits, so what is stored is what it showed. The save goes to the
 * conversation the dialog opened for, also when another one has opened behind it.
 */
export function MailSummaryDialogV2(props: {
  target: MailSummaryTarget;
  onSaved: (target: MailSummaryTarget, summary: ConversationContentSummary) => void;
  onClose: () => void;
}) {
  const t = mailConversationUiMessages.resolve([useLocale()()]).t;
  const target = props.target;
  const exists = Boolean(target.text);
  const [text, setText] = createSignal(target.text ?? "");
  let field: HTMLElement | undefined;
  const saving = mutation.create<ConversationContentSummary, void>({
    mutation: async (_, { abortSignal }) => {
      if (target.fromHistory && !text().trim()) throw new Error(t.reviseHint);
      const response = await apiClient.mailboxes[":mailboxId"].conversations[":conversationId"].summary.$put(
        {
          param: { mailboxId: target.mailboxId, conversationId: target.conversationId },
          json: { expectedSummaryRevision: target.revision, summary: target.remove ? null : text() },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, t.updateSummaryFailed));
      return response.json();
    },
    onSuccess: (updated) => {
      props.onClose();
      props.onSaved(target, updated);
    },
    // the field was locked while saving, which drops its focus; it goes back to the text
    onError: () => requestAnimationFrame(() => field?.focus()),
  });
  return (
    <Dialog
      title={target.fromHistory ? t.reviseSummary : target.remove ? t.removeSummary : exists ? t.editSummary : t.createSummary}
      open
      onOpenChange={(open) => !open && !saving.loading() && props.onClose()}
      foot={
        <>
          <Button disabled={saving.loading()} onClick={() => props.onClose()}>
            {t.cancel}
          </Button>
          <Button
            variant="primary"
            disabled={target.fromHistory && !text().trim()}
            danger={Boolean(target.remove)}
            mutation={saving}
            failed={false}
            action={() => saving.mutate()}
          >
            {target.remove ? t.removeSummary : exists ? t.saveSummary : t.createSummary}
          </Button>
        </>
      }
    >
      <Show
        when={!target.remove}
        fallback={
          <>
            <Text>{t.removeSummaryHint}</Text>
            <Show when={saving.error()}>{(error) => <Notice tone="bad">{error().message}</Notice>}</Show>
          </>
        }
      >
        <Field label={t.summary} hint={target.fromHistory ? t.reviseHint : t.summaryDescription} error={saving.error()?.message}>
          <Input
            multiline
            rows={8}
            maxLength={50_000}
            value={text()}
            onInput={setText}
            disabled={saving.loading()}
            ref={(element) => {
              field = element;
            }}
          />
        </Field>
      </Show>
    </Dialog>
  );
}
