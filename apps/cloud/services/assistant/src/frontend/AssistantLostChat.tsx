import type { AiComposerAttachment } from "@k2b/cloud/ai/ui";
import { i18n } from "@k2b/stdlib";
import { Button, CopyButton, NoticeCard, Placeholder, useLocale } from "@k2b/ui";
import { Show } from "solid-js";
import { audioMessages } from "./audio-messages";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      signIn: "Sign in",
      unsent: "You have not sent this",
      attached: ({ names }: { names: string }) => `Attached: ${names}`,
      discard: "Discard",
      discardAll: "Discard text and files",
    },
    de: {
      signIn: "Anmelden",
      unsent: "Das hast du noch nicht gesendet",
      attached: ({ names }: { names: string }) => `Angehängt: ${names}`,
      discard: "Verwerfen",
      discardAll: "Text und Dateien verwerfen",
    },
  },
});

/** The names of what the person attached and did not send. A file of the chat itself goes with the chat. */
export const unsentFileNames = (attachments: readonly AiComposerAttachment[]): string[] =>
  attachments.flatMap(({ kind, name }) => (kind === "stored-file" ? [] : [name]));

/**
 * Stands in the place of a chat that this person may no longer read, on the page and on the phone. Nothing of the chat is
 * here, only what they have not sent: the words in the field, the names of its files, and a recording that Core no longer
 * takes.
 */
export function AssistantLostChat(props: {
  /** Why, in one sentence. */
  reason: string;
  signedOut: boolean;
  /** Where the person goes from here. Whoever is signed out signs in instead. */
  leave: { label: string; onClick: () => void };
  text: string;
  files: readonly string[];
  /** Drops the text together with the files. */
  onDiscard: () => void;
  recording: { save: () => void; discard: () => void } | null;
}) {
  const locale = useLocale();
  const t = () => messages.resolve([locale()]).t;
  const audio = () => audioMessages.resolve([locale()]).t;
  const text = () => props.text.trim();
  return (
    <div class="flex h-full min-h-0 flex-1 flex-col items-center gap-4 overflow-auto p-[var(--ui-space-section)] [justify-content:safe_center]">
      <div role="alert">
        <Placeholder
          state="no-access"
          description={props.reason}
          inlineAction={props.signedOut ? { label: t().signIn, onClick: () => window.location.reload() } : props.leave}
        />
      </div>
      <Show when={props.recording}>
        {(recording) => (
          <NoticeCard
            class="w-full max-w-xl"
            tone="warning"
            title={audio().unsentRecording}
            actions={
              <>
                <Button size="sm" variant="secondary" onClick={() => recording().save()}>
                  {audio().saveRecording}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => recording().discard()}>
                  {audio().discardDictation}
                </Button>
              </>
            }
          />
        )}
      </Show>
      <Show when={text() || props.files.length > 0}>
        <NoticeCard
          class="w-full max-w-xl"
          title={t().unsent}
          actions={
            <>
              <Show when={text()}>
                <CopyButton size="sm" variant="secondary" text={text()} />
              </Show>
              <Button size="sm" variant="ghost" onClick={() => props.onDiscard()}>
                {text() && props.files.length > 0 ? t().discardAll : t().discard}
              </Button>
            </>
          }
        >
          <Show when={text()}>
            <p class="max-h-60 overflow-auto whitespace-pre-wrap break-words">{text()}</p>
          </Show>
          <Show when={props.files.length > 0}>
            <p class="break-words">{t().attached({ names: props.files.join(", ") })}</p>
          </Show>
        </NoticeCard>
      </Show>
    </div>
  );
}
