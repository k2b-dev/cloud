import { useLocale } from "@k2b/ui";
import { Empty, Failed, Illustration, Loading, Pane, Workspace } from "@k2b/ui/v2";
import { createSignal, Match, onMount, Switch } from "solid-js";
import { apiClient } from "../../../api/client";
import type { MailDraft, MailDraftSeed } from "../../../contracts";
import { openMailUserDraftStorage } from "../../../lib/mail-user-draft-storage";
import { readApiError } from "../api-response";
import { openInMailbox } from "../mail-compose-route";
import { mailComposerMessages } from "../mail-composer-messages";
import { mailDraftJournalKey, readMailDraftJournal } from "../mail-draft-journal";
import { readMailDraftSeed, removeMailDraftSeed } from "../mail-draft-seed-store";
import { mailRetry } from "../mail-failure-text";
import { waitForMailPageTransition } from "../mail-page-transition";
import type { MailSeedComposeProps } from "../mail-seed-compose-props";

/**
 * `pageswap`'s outgoing view transition, where the browser has one, skipped. Skipping rejects its promises with an
 * AbortError, which WebKit reports as unhandled unless someone takes them: they are taken here, as the skip is meant.
 */
const skipPageTransition = (event: Event) => {
  if (!("viewTransition" in event)) return;
  const transition = event.viewTransition;
  if (!transition || typeof transition !== "object") return;
  for (const name of ["ready", "finished", "updateCallbackDone"] as const) {
    const promise = name in transition ? Reflect.get(transition, name) : undefined;
    if (promise instanceof Promise) promise.catch(() => undefined);
  }
  if ("skipTransition" in transition && typeof transition.skipTransition === "function") transition.skipTransition();
};

type SeedState = { kind: "reading" } | { kind: "saving" } | { kind: "gone" } | { kind: "failed"; message: string };

/**
 * An unsaved new message's own window on UI v2. The v2 has no page of its own for a message that is not saved:
 * as "In own window" does on v2 (`ownWindowOpensSeed`), the message is saved as a draft first, with what was typed
 * into it on this device, and its window opens over the mailbox, the same window as everywhere in Mail. The message
 * lives in this browser until it is saved, so the page does this once it runs; the seed's id keeps the save to one
 * draft when the page loads again. A message that is gone says so with the way back; a save that fails keeps the
 * message and offers to try again.
 */
export default function MailSeedComposePageV2(props: MailSeedComposeProps) {
  const locale = useLocale();
  const t = () => mailComposerMessages.resolve([locale()]).t;
  const [state, setState] = createSignal<SeedState>({ kind: "reading" });
  const failure = () => {
    const current = state();
    return current.kind === "failed" ? current.message : null;
  };
  let storage: ReturnType<typeof openMailUserDraftStorage> | undefined;
  let seed: MailDraftSeed | null = null;

  const save = async () => {
    if (!storage || !seed) return;
    setState({ kind: "saving" });
    const journalKey = mailDraftJournalKey(props.mailboxId, seed.id);
    try {
      const typed = readMailDraftJournal(storage, journalKey);
      const response = await apiClient.mailboxes[":mailboxId"]["draft-seeds"].materialize.$post({
        param: { mailboxId: props.mailboxId },
        json: { idempotencyKey: seed.id, origin: seed.origin, draft: typed?.content ?? seed.content },
      });
      if (!response.ok) return setState({ kind: "failed", message: await readApiError(response, t().draftCreateFailed) });
      const draft: MailDraft = await response.json();
      try {
        removeMailDraftSeed(storage, props.mailboxId, seed.id);
        storage.removeItem(journalKey);
      } catch {
        // The saved draft is what counts; a seed left behind expires on its own.
      }
      // A redirect, not a step a person takes: no page transition into the mailbox. One started while this page is
      // still coming into view would be aborted, and the browser reports that as an error.
      await waitForMailPageTransition();
      addEventListener("pageswap", skipPageTransition, { once: true });
      openInMailbox({ id: draft.id, mailboxId: props.mailboxId });
    } catch {
      setState({ kind: "failed", message: t().draftCreateFailed });
    }
  };

  // client-only: the seed lives in this browser's draft storage
  onMount(() => {
    try {
      if (props.currentActor.kind === "user") {
        storage = openMailUserDraftStorage(localStorage, props.currentActor.id);
        seed = readMailDraftSeed(storage, props.mailboxId, props.seedId);
      }
    } catch {
      seed = null;
    }
    if (!seed) return setState({ kind: "gone" });
    void save();
  });

  return (
    <Workspace>
      <Pane label={t().newMessage}>
        <Switch fallback={<Loading rows={3} />}>
          <Match when={state().kind === "gone"}>
            <Empty
              illustration={<Illustration name="missing" />}
              title={t().temporaryMessageUnavailable}
              text={t().temporaryMessageDescription}
              inlineAction={{ label: t().backToMailbox, href: props.returnHref }}
            />
          </Match>
          <Match when={failure()}>
            {(message) => (
              <Failed
                illustration={<Illustration name="error" />}
                title={t().draftCreateFailedTitle}
                {...mailRetry(locale(), message(), t().draftCreateFailed)}
                onRetry={() => void save()}
              />
            )}
          </Match>
        </Switch>
      </Pane>
    </Workspace>
  );
}
