import { mutation } from "@k2b/stdlib/solid";
import { Button, dialogCore, PanelDialog, panelDialogOptions, TextInput } from "@k2b/ui";
import { createSignal, Show } from "solid-js";
import type { AiStoredMessage, AiUserContentPart } from "../types";
import type { AiRetryDraft, AiRetrySend } from "./message-actions";
import { aiMessageDialogMessages } from "./message-dialog-messages";
import { userContentWithEditedVisibleText, userVisibleTextFromMessage } from "./message-utils";
import { aiChatMessages } from "./messages";

/** "Edit and send again" for a person's message: loaded with the first press, so no chat's first frame carries it. */
export const openModifyRetryDialog = (entry: AiStoredMessage, send: AiRetrySend, locale: string, resumed?: AiRetryDraft) => {
  const t = aiChatMessages(locale);
  const d = aiMessageDialogMessages(locale);
  const closed: Promise<unknown> = dialogCore.open<void>((close) => {
    // The edited words go without the message's quotes, which the server keeps as it checked them.
    const [draft, setDraft] = createSignal(resumed?.text ?? userVisibleTextFromMessage(entry.message, entry.meta?.quotes));
    const content = () => userContentWithEditedVisibleText(entry.message, draft());
    const retryMutation = mutation.create<void, AiUserContentPart[]>({
      mutation: async (nextContent) =>
        send(
          { content: nextContent },
          {
            text: draft(),
            leave: async () => {
              close();
              await closed;
            },
          },
        ),
      onSuccess: () => close(),
    });
    const canRetry = () => content().length > 0 && !retryMutation.loading();
    const retry = () => {
      const nextContent = content();
      if (nextContent.length === 0 || retryMutation.loading()) return;
      void retryMutation.mutate(nextContent);
    };
    if (resumed?.send) queueMicrotask(retry);

    return (
      <PanelDialog>
        <PanelDialog.Header title={d.retryTitle} icon="ti ti-pencil" close={close} />
        <PanelDialog.Body>
          <TextInput
            label={d.retryPrompt}
            description={entry.meta?.quotes?.length ? d.retryPromptHintQuotes : d.retryPromptHint}
            multiline
            lines={8}
            value={draft}
            onValueChange={setDraft}
            onSubmit={retry}
          />
          <Show when={retryMutation.error()}>
            <p class="text-xs not-dark:text-red-600 dark:text-red-400" role="alert">
              {retryMutation.error()?.message || t.retryFailed}
            </p>
          </Show>
        </PanelDialog.Body>
        <PanelDialog.Footer>
          <div class="ml-auto flex items-center gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => close()}>
              {t.cancel}
            </Button>
            <Button type="button" variant="ai" size="sm" disabled={!canRetry()} onClick={retry}>
              <i class={`ti ${retryMutation.loading() ? "ti-loader-2 animate-spin" : "ti-refresh"}`} aria-hidden="true" />
              {retryMutation.loading() ? t.retrying : t.actionTryAgain}
            </Button>
          </div>
        </PanelDialog.Footer>
      </PanelDialog>
    );
  }, panelDialogOptions);
};
