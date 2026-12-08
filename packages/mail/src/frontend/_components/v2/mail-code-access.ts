import { openAccessDialog, type PendingAccessEntry } from "@k2b/cloud/access/v2";
import type { CodeProjectAccess } from "@k2b/cloud/ssr/code-project";
import { apiClient } from "../../../api/client";
import { readApiError } from "../api-response";
import { mailboxAccessLevels, mailboxAccessScope } from "../mailbox-access-levels";

/**
 * The operations a Code calls at a mailbox that View allows: every Query with a mailbox target except the send review of
 * a draft, which checks Edit, and the Actions whose service checks View (personal reminders, internal comments). "Give
 * access" proposes Edit for every other operation there; an Action that Code may never run unattended is refused by
 * policy before access is checked. `mail-code-access.test.ts` keeps the Queries equal to the manifest.
 */
export const MAILBOX_READS: readonly string[] = [
  "mail.message.catchup",
  "mail.message.event-preview",
  "mail.mailbox.identity.list",
  "mail.mailbox.member.list",
  "mail.folder.list",
  "mail.conversation.list",
  "mail.conversation.search",
  "mail.conversation.by_sender",
  "mail.conversation.related",
  "mail.message.list",
  "mail.draft.list",
  "mail.mailbox.tag.list",
  "mail.conversation.comment.list",
  "mail.conversation.activity.list",
  "mail.conversation.reminder.get",
  "mail.delivery.list",
  "mail.mailing-list.subscription.list",
  "mail.mailing-list.subscription.get",
  "mail.conversation.reminder.set",
  "mail.conversation.reminder.cancel",
  "mail.conversation.comment.create",
];

/** The mailbox-wide level "Give access" proposes for the Code account after `operation` was refused at a mailbox. */
export const mailboxLevelFor = (operation: string): "read" | "write" => (MAILBOX_READS.includes(operation) ? "read" : "write");

type Words = { failed: string };

/**
 * "Give access" on the mailbox's Code page: the shared access dialog of the refused mailbox, read as it opens, with the
 * Code account proposed at the level the refused operation needs. Only Save writes; resolves true when it did.
 */
export const mailboxProjectAccess = (input: {
  /** The name of a mailbox the person sees, by its public ID; the ID when the sidebar does not list it. */
  mailboxName: (id: string) => string;
  locale: () => string;
  words: () => Words;
}): CodeProjectAccess => ({
  types: ["mail.mailbox"],
  open: async ({ target, operation, account }) => {
    const mailboxId = target.id;
    const words = input.words();
    let wrote = false;
    const pending: PendingAccessEntry[] = [{ ...account, permission: mailboxLevelFor(operation) }];
    await openAccessDialog({
      target: { type: "mail.mailbox", id: mailboxId },
      resourceName: input.mailboxName(mailboxId),
      loadEntries: async () => {
        const response = await apiClient.mailboxes[":mailboxId"].access.$get({ param: { mailboxId } });
        if (!response.ok) throw new Error(await readApiError(response, words.failed));
        return response.json();
      },
      pendingEntries: pending,
      allowAuthenticated: false,
      allowedLevels: mailboxAccessLevels(input.locale()),
      grantAccess: async (principal, permission, _display, scope) => {
        const response = await apiClient.mailboxes[":mailboxId"].access.$post({
          param: { mailboxId },
          json: { principal, permission, scope: mailboxAccessScope(scope) },
        });
        if (!response.ok) throw new Error(await readApiError(response, words.failed));
        wrote = true;
        return response.json();
      },
      updateAccess: async (accessId, permission, scope) => {
        const response = await apiClient.mailboxes[":mailboxId"].access[":accessId"].$patch({
          param: { mailboxId, accessId },
          json: { permission, scope: mailboxAccessScope(scope) },
        });
        if (!response.ok) throw new Error(await readApiError(response, words.failed));
        wrote = true;
      },
      revokeAccess: async (accessId) => {
        const response = await apiClient.mailboxes[":mailboxId"].access[":accessId"].$delete({ param: { mailboxId, accessId } });
        if (!response.ok) throw new Error(await readApiError(response, words.failed));
        wrote = true;
      },
    });
    return wrote;
  },
});
