import type { DateContext } from "@k2b/stdlib";
import { Placeholder, useLocale } from "@k2b/ui";
import { createEffect, createResource, Show } from "solid-js";
import { apiClient } from "../../api/client";
import type { MailDraft, SenderIdentity } from "../../contracts";
import { readApiError } from "./api-response";
import type { MailComposerHost } from "./MailComposer";
import { mailComposeWindowMessages } from "./mail-compose-window-messages";
import type { UnfinishedDraftUpload } from "./mail-composer-attachment-manager";
import { createDefaultMailComposerPanesLayout, readMailComposerPanesFromCookieHeader } from "./mail-composer-panes";
import type { MailComposerSignatures } from "./mail-composer-signature";
import { mailFailure } from "./mail-failure-text";

/** The draft is gone for this person: sent, discarded, deleted, or no longer theirs to see. */
class InlineDraftUnavailable extends Error {}

export type InlineDraftData = {
  draft: MailDraft;
  uploads: UnfinishedDraftUpload[];
  signatures: MailComposerSignatures;
  Composer: typeof import("./MailComposer").default;
};

/**
 * A draft inside its conversation. It loads what the compose page loads on the server (the draft, its unfinished
 * uploads, the signatures), then shows the same composer. Until then a placeholder holds the draft's place, so nothing
 * below it moves when the editor appears; a failed load stays here with Retry.
 */
export default function MailInlineDraft(props: {
  mailboxId: string;
  draftId: string;
  /** The draft as this click created it; it skips loading the draft once more. */
  initialDraft?: MailDraft;
  /** Everything below, already there; nothing loads then. */
  loaded?: InlineDraftData;
  host: MailComposerHost;
  currentUserId: string;
  currentUserEmail: string | null;
  identities: SenderIdentity[];
  dateConfig: DateContext;
  canAdmin: boolean;
  canCreateMessage?: boolean;
  mailboxRecipientSuggestions: boolean;
  calendarIntegrationAvailable: boolean;
  liveDictation: boolean;
  returnHref: string;
  /** Called instead of showing the error when the draft no longer exists or is no longer a draft. */
  onUnavailable?: () => void;
}) {
  const locale = useLocale();
  const t = () => mailComposeWindowMessages.resolve([locale()]).t;
  const load = async (draftId: string): Promise<InlineDraftData> => {
    if (props.loaded) return props.loaded;
    const param = { mailboxId: props.mailboxId };
    // The composer and its contracts load with the draft, not with the mailbox: most visits never write.
    const [composer, draftResponse, uploadsResponse, templatesResponse, defaultsResponse] = await Promise.all([
      import("./MailComposer"),
      props.initialDraft?.id === draftId
        ? null
        : apiClient.mailboxes[":mailboxId"].drafts[":draftId"].$get({ param: { ...param, draftId } }),
      apiClient.mailboxes[":mailboxId"].drafts[":draftId"]["attachment-uploads"].$get({ param: { ...param, draftId } }),
      apiClient.mailboxes[":mailboxId"]["compose-templates"].$get({ param }),
      apiClient.mailboxes[":mailboxId"]["compose-signature-defaults"].$get({ param }),
    ]);
    if (draftResponse && !draftResponse.ok) {
      const message = await readApiError(draftResponse, t().draftFailed);
      throw [403, 404, 410].includes(draftResponse.status) ? new InlineDraftUnavailable(message) : new Error(message);
    }
    const draft = draftResponse ? await draftResponse.json() : props.initialDraft!;
    if (draft.state !== "draft" && props.onUnavailable) throw new InlineDraftUnavailable(t().draftFailed);
    // Uploads and signatures make the draft complete, but a draft without them is still safe to edit.
    const uploads = uploadsResponse.ok ? await uploadsResponse.json() : [];
    const templates = templatesResponse.ok ? await templatesResponse.json() : [];
    const defaults = defaultsResponse.ok ? await defaultsResponse.json() : [];
    return {
      Composer: composer.default,
      draft,
      uploads: uploads.map(({ id, filename, byteLength, receivedBytes }) => ({ id, filename, byteLength, receivedBytes })),
      signatures: {
        templates: templates.filter((template) => template.kind === "signature").map(({ id, name }) => ({ id, name })),
        personalDefaults: defaults
          .filter((entry) => entry.userId !== null)
          .map(({ senderIdentityId, templateId }) => ({ senderIdentityId, templateId })),
      },
    };
  };
  // The server renders the placeholder; the browser loads the draft with the person's session, after hydration.
  const [data, { refetch }] = createResource(() => (typeof window === "undefined" ? false : props.draftId), load);
  createEffect(() => {
    if (data.error instanceof InlineDraftUnavailable) props.onUnavailable?.();
  });
  return (
    <Show
      when={data.state === "ready" ? data() : undefined}
      keyed
      fallback={
        <div class="mail-inline-draft mail-inline-draft-pending" data-mail-inline-draft-pending>
          <Placeholder
            state={data.error ? "error" : "loading"}
            variant="panel"
            title={data.error ? undefined : t().preparingDraft}
            description={data.error ? mailFailure(data.error instanceof Error ? data.error.message : undefined, t().draftFailed) : ""}
            inlineAction={data.error ? { label: t().retry, onClick: () => void refetch() } : undefined}
          />
        </div>
      }
    >
      {(loaded) => (
        <loaded.Composer
          host={props.host}
          mailboxId={props.mailboxId}
          mailboxRecipientSuggestions={props.mailboxRecipientSuggestions}
          currentActor={{ kind: "user", id: props.currentUserId }}
          identities={props.identities}
          signatures={loaded.signatures}
          initialDraft={loaded.draft}
          unfinishedUploads={loaded.uploads}
          // Drafts here render in the browser: the large composer opens with the arrangement the person chose last.
          initialPanes={
            typeof document === "undefined"
              ? createDefaultMailComposerPanesLayout()
              : readMailComposerPanesFromCookieHeader(document.cookie)
          }
          returnHref={props.returnHref}
          dateConfig={props.dateConfig}
          canShareAttachments={props.canAdmin}
          canManageMailbox={props.canAdmin}
          canCreateMessage={props.canCreateMessage}
          currentUserEmail={props.currentUserEmail}
          calendarIntegrationAvailable={props.calendarIntegrationAvailable}
          liveDictation={props.liveDictation}
        />
      )}
    </Show>
  );
}
