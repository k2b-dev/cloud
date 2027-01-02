import { i18n } from "@k2b/stdlib";
import { Button, CopyButton, NoticeCard, Placeholder, useLocale } from "@k2b/ui";
import { Show } from "solid-js";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      openOwnAgent: "Open my agent",
      signIn: "Sign in",
      unsentRecording: "Your recording was not sent. Only you have it.",
      save: "Save recording",
      unsentText: "You have not sent this text",
      discard: "Discard",
    },
    de: {
      openOwnAgent: "Meinen Agenten öffnen",
      signIn: "Anmelden",
      unsentRecording: "Deine Aufnahme wurde nicht gesendet. Nur du hast sie.",
      save: "Aufnahme speichern",
      unsentText: "Diesen Text hast du noch nicht gesendet",
      discard: "Verwerfen",
    },
  },
});

/**
 * Stands in the place of a chat that this person may no longer read. Nothing of the chat is here, only what they have not
 * sent: the words in the field, and a recording that Core no longer takes.
 */
export function AssistantLostChat(props: {
  /** Why, in one sentence. */
  reason: string;
  signedOut: boolean;
  onOpenOwnAgent: () => void;
  text: string;
  onDiscardText: () => void;
  recording: { save: () => void; discard: () => void } | null;
}) {
  const locale = useLocale();
  const t = () => messages.resolve([locale()]).t;
  return (
    <div class="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 overflow-auto p-[var(--ui-space-section)]">
      <div role="alert">
        <Placeholder
          state="no-access"
          description={props.reason}
          inlineAction={
            props.signedOut
              ? { label: t().signIn, onClick: () => window.location.reload() }
              : { label: t().openOwnAgent, onClick: () => props.onOpenOwnAgent() }
          }
        />
      </div>
      <Show when={props.recording}>
        {(recording) => (
          <NoticeCard
            class="w-full max-w-xl"
            tone="warning"
            title={t().unsentRecording}
            actions={
              <>
                <Button size="sm" variant="secondary" onClick={() => recording().save()}>
                  {t().save}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => recording().discard()}>
                  {t().discard}
                </Button>
              </>
            }
          />
        )}
      </Show>
      <Show when={props.text.trim()}>
        {(text) => (
          <NoticeCard
            class="w-full max-w-xl"
            title={t().unsentText}
            actions={
              <>
                <CopyButton size="sm" variant="secondary" text={text()} />
                <Button size="sm" variant="ghost" onClick={() => props.onDiscardText()}>
                  {t().discard}
                </Button>
              </>
            }
          >
            <p class="max-h-60 overflow-auto whitespace-pre-wrap break-words">{text()}</p>
          </NoticeCard>
        )}
      </Show>
    </div>
  );
}
