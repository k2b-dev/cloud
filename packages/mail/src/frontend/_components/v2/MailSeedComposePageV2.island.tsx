import { useLocale } from "@k2b/ui";
import { Canvas, Empty, Loading, Pane, Workspace } from "@k2b/ui/v2";
import { type ComponentProps, createSignal, onMount, Show } from "solid-js";
import type { MailDraftSeed } from "../../../contracts";
import { openMailUserDraftStorage } from "../../../lib/mail-user-draft-storage";
import MailComposerPage from "../MailComposerPage";
import type MailDraftSeedComposerPage from "../MailDraftSeedComposerPage.island";
import { mailComposerMessages } from "../mail-composer-messages";
import { readMailDraftSeed } from "../mail-draft-seed-store";

/**
 * A new message that is not saved yet, in a window of its own, on UI v2: the composer fills the window (an editor has no
 * head of its own; the browser window names it). The message lives in this browser until it is saved, so the page reads
 * it once it runs; until then the composer's place loads, and a message that is gone says so with the way back.
 */
export default function MailSeedComposePageV2(props: ComponentProps<typeof MailDraftSeedComposerPage>) {
  const locale = useLocale();
  const t = () => mailComposerMessages.resolve([locale()]).t;
  const [seed, setSeed] = createSignal<MailDraftSeed | null>();

  onMount(() => {
    try {
      setSeed(
        props.currentActor.kind === "user"
          ? readMailDraftSeed(openMailUserDraftStorage(localStorage, props.currentActor.id), props.mailboxId, props.seedId)
          : null,
      );
    } catch {
      setSeed(null);
    }
  });

  return (
    <Workspace>
      <Pane label={t().newMessage}>
        <Show when={seed() !== undefined} fallback={<Loading rows={3} />}>
          <Show
            when={seed()}
            fallback={
              <Empty
                icon="mail-off"
                tone="warn"
                text={`${t().temporaryMessageUnavailable}. ${t().temporaryMessageDescription}`}
                action={{ label: t().backToMailbox, href: props.returnHref }}
              />
            }
          >
            {(value) => (
              <Canvas label={t().newMessage} height="fill">
                <MailComposerPage {...props} initialSeed={value()} />
              </Canvas>
            )}
          </Show>
        </Show>
      </Pane>
    </Workspace>
  );
}
