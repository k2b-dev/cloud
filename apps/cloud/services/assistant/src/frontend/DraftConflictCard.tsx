import type { AiConversationDraft } from "@k2b/cloud/ai";
import { aiComposerDraft } from "@k2b/cloud/ai/ui";
import { Button, NoticeCard, useLocale } from "@k2b/ui";
import { Show } from "solid-js";
import { audioMessages } from "./audio-messages";

/** What the stored draft holds, in words: its quotes, its text and the names of its files and items. */
const draftWords = (draft: AiConversationDraft): string => {
  const { text, quotes, attachments } = aiComposerDraft(draft.content);
  return [...quotes.map((quote) => `“${quote.text}”`), text.trim(), attachments.map((attachment) => attachment.name).join(", ")]
    .filter(Boolean)
    .join("\n\n");
};

/**
 * Two devices, tabs or panels wrote different texts for the same chat. The field below still holds this page's text; the
 * card shows the stored one, and the person decides. Nothing is saved before that.
 */
export function DraftConflictCard(props: {
  saved: AiConversationDraft | null;
  onKeepLocal: (saved: AiConversationDraft) => void | Promise<void>;
  onUseSaved: (saved: AiConversationDraft) => void;
}) {
  const locale = useLocale();
  const t = () => audioMessages.resolve([locale()]).t;
  return (
    <NoticeCard role="status" tone="warning" title={t().conflict} detail={t().conflictDetail}>
      <Show when={props.saved}>
        {(saved) => (
          <>
            <Show when={draftWords(saved())} fallback={<p class="text-dimmed">{t().savedDraftEmpty}</p>}>
              {(words) => (
                <div class="space-y-1">
                  <p class="text-dimmed">{t().savedDraft}</p>
                  <p class="max-h-40 overflow-auto whitespace-pre-wrap break-words">{words()}</p>
                </div>
              )}
            </Show>
            <div class="flex flex-wrap gap-2 pt-1">
              <Button size="sm" variant="secondary" onClick={() => props.onKeepLocal(saved())}>
                {t().keepLocal}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => props.onUseSaved(saved())}>
                {t().useSaved}
              </Button>
            </div>
          </>
        )}
      </Show>
    </NoticeCard>
  );
}
