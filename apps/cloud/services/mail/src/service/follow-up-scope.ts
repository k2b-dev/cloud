import { sql } from "@k2b/cloud";

export { FOLLOW_UP_VIEWS } from "../folder-display-rules";

type SqlFragment = Bun.SQL.Query<unknown>;

/** Resolve the configured role first, just as the folder list does. */
const foldersWithRoles = (where: SqlFragment, roles: readonly string[]): SqlFragment => sql`
  SELECT scope_folder.id
  FROM mail.folders scope_folder
  JOIN mail.remote_resources scope_resource ON scope_resource.id = scope_folder.remote_resource_id
  LEFT JOIN mail.folder_role_overrides scope_role
    ON scope_role.mailbox_id = scope_resource.mailbox_id
   AND scope_role.folder_id = scope_folder.id
  WHERE ${where}
    AND COALESCE(scope_role.role, scope_folder.role) IN (SELECT value FROM jsonb_array_elements_text(${roles}::jsonb))
`;

const hasFolderRole = (folderId: SqlFragment, roles: readonly string[]): SqlFragment =>
  sql`EXISTS (${foldersWithRoles(sql`scope_folder.id = ${folderId}`, roles)})`;

const TRASH_OR_JUNK = ["trash", "junk"];

/** Whether a folder is the mailbox's Trash or Junk. */
export const isTrashOrJunkFolder = (folderId: SqlFragment): SqlFragment => hasFolderRole(folderId, TRASH_OR_JUNK);

/** Whether a folder holds mail not yet sent (Drafts) or not wanted (Junk). */
export const isDraftsOrJunkFolder = (folderId: SqlFragment): SqlFragment => hasFolderRole(folderId, ["drafts", "junk"]);

/** Whether a folder is the mailbox's Sent folder. */
export const isSentFolder = (folderId: SqlFragment): SqlFragment => hasFolderRole(folderId, ["sent"]);

/** Whether a folder is the mailbox's Inbox. */
export const isInboxFolder = (folderId: SqlFragment): SqlFragment => hasFolderRole(folderId, ["inbox"]);

/** Whether a folder is the provider's All Mail collection. */
export const isAllMailFolder = (folderId: SqlFragment): SqlFragment => hasFolderRole(folderId, ["all"]);

/**
 * Whether one message, joined with one of its live placements or with none (`placement` is null),
 * puts its conversation in the follow-up views: the copy is filed outside Trash and Junk, or the
 * message has no copy yet and `hasOpenSubmission` says it is on its way out.
 */
export const isFollowUpMessage = (placement: SqlFragment, hasOpenSubmission: SqlFragment, mailboxId?: string): SqlFragment => {
  // A mailbox-wide count can hash its excluded folders once. Other readers can span several mailboxes.
  const allowed = mailboxId
    ? sql`${placement}.folder_id NOT IN (${foldersWithRoles(sql`scope_resource.mailbox_id = ${mailboxId}::uuid`, TRASH_OR_JUNK)})`
    : sql`NOT ${isTrashOrJunkFolder(sql`${placement}.folder_id`)}`;
  return sql`(
    (${placement}.message_id IS NOT NULL AND ${allowed})
    OR (${placement}.message_id IS NULL AND ${hasOpenSubmission})
  )`;
};

/**
 * Whether a conversation belongs in the follow-up views and their counts: one of its messages is
 * filed outside Trash and Junk, or is an outgoing message the provider holds no copy of yet. Spam
 * the provider files into Junk and mail someone deleted need no follow-up. The conversation keeps
 * its work state, so moving it back out of Trash or Junk shows it again where it was.
 */
export const isFollowUpConversation = (conversationId: SqlFragment): SqlFragment => sql`EXISTS (
  SELECT 1
  FROM mail.conversation_messages scope_link
  LEFT JOIN mail.message_placements scope_placement
    ON scope_placement.message_id = scope_link.message_id
   AND scope_placement.deleted_at IS NULL
  WHERE scope_link.conversation_id = ${conversationId}
    AND ${isFollowUpMessage(
      sql`scope_placement`,
      sql`EXISTS (
        SELECT 1
        FROM mail.outbox_submissions scope_outbox
        WHERE scope_outbox.message_id = scope_link.message_id
          AND scope_outbox.state <> 'cancelled'
      )`,
    )}
)`;

/**
 * Whether a conversation is open work: not done and not snoozed. The Focus view "All active" and every work list
 * that leaves out closed conversations use this one rule; `OPEN_WORK_EXPRESSION` in folder-display-rules is its search form.
 */
export const isOpenConversation = (conversation: SqlFragment): SqlFragment =>
  sql`(${conversation}.work_status <> 'done' AND (${conversation}.snoozed_until IS NULL OR ${conversation}.snoozed_until <= now()))`;
