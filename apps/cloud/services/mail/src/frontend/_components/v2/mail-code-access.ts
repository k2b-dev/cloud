import { openAccessDialog, type PendingAccessEntry } from "@k2b/cloud/access/v2";
import type { CodeProjectAccess, CodeProjectAccessRequest } from "@k2b/cloud/ssr/code-project";
import { apiClient } from "../../../api/client";
import { readApiError } from "../api-response";
import { mailboxAccessLevels, mailboxAccessScope } from "../mailbox-access-levels";

/**
 * Actions at a mailbox whose service checks View, not Edit: personal reminders and internal comments. Changing or
 * deleting a comment also checks authorship, which a grant cannot give.
 */
export const MAILBOX_VIEW_ACTIONS: readonly string[] = [
  "mail.conversation.reminder.set",
  "mail.conversation.reminder.cancel",
  "mail.conversation.comment.update",
  "mail.conversation.comment.delete",
];

/** Queries at a mailbox that check Edit: the send review of a draft, as sending does (compose safety). */
export const MAILBOX_EDIT_QUERIES: readonly string[] = ["mail.draft.send.review"];

/**
 * The mailbox-wide level "Give access" proposes for the Code account after `operation` was refused at a mailbox: View
 * for a Query and Edit for an Action, by the kind Mail declared (`CodeProjectAccessRequest.kind`), apart from the
 * exceptions above. Creating a note can write the summary, so that operation proposes Edit. Edit when Core could not name the operation. An Action that Code may never run unattended is
 * refused by policy before access is checked. `mail-code-access.test.ts` checks that every exception names an
 * operation the manifest declares at a mailbox with that kind; which level a service checks, it cannot see.
 */
export const mailboxLevelFor = ({ operation, kind }: Pick<CodeProjectAccessRequest, "operation" | "kind">): "read" | "write" =>
  (kind === "query" && !MAILBOX_EDIT_QUERIES.includes(operation)) || (kind === "action" && MAILBOX_VIEW_ACTIONS.includes(operation))
    ? "read"
    : "write";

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
  open: async ({ target, operation, kind, account }) => {
    const mailboxId = target.id;
    const words = input.words();
    let wrote = false;
    const pending: PendingAccessEntry[] = [{ ...account, permission: mailboxLevelFor({ operation, kind }) }];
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
      ownAccounts: true,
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
