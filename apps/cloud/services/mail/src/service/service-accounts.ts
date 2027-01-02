import type { ObjectServiceAccountLevel, ObjectServiceAccountsDeclaration } from "@k2b/cloud";
import { createAccess, createPermissionContext, deleteAccess, ok, updateAccess } from "@k2b/cloud/server";
import type { TransactionSQL } from "bun";
import { MAIL_APP_ID } from "../app-identity";
import { accessRows, deleteGrantLinks, getPrincipalGrant, insertGrantLink, mailboxRule } from "./access";

/** `authorize` has locked the mailbox under this public ID in the same transaction. */
const lockedMailbox = async (tx: TransactionSQL, shortId: string): Promise<string> => {
  const [mailbox] = await tx<{ id: string }[]>`SELECT id FROM mail.mailboxes WHERE short_id = ${shortId}`;
  if (!mailbox) throw new Error("The mailbox of this service account is missing");
  return mailbox.id;
};

/** The service accounts of a mailbox. Their access stands beside that of people, so one list says who may do what. */
export const mailboxServiceAccounts: ObjectServiceAccountsDeclaration = {
  levels: ["read", "write", "admin"],
  // Only "Manage" for the whole mailbox counts: `mailboxRule` gives nothing to somebody with assigned conversations only.
  authorize: async (tx, { id }, { authority }) => {
    const [mailbox] = await tx<{ id: string; short_id: string }[]>`
      SELECT id, short_id FROM mail.mailboxes WHERE short_id = ${id} AND deleted_at IS NULL FOR UPDATE`;
    if (!mailbox) return ok(null);
    const level = await createPermissionContext(authority, { app: MAIL_APP_ID, db: tx }).level(mailboxRule, mailbox.id);
    return ok({ id: mailbox.short_id, level });
  },
  grants: {
    read: async (tx, { id }, serviceAccountIds) =>
      tx<{ serviceAccountId: string; level: ObjectServiceAccountLevel }[]>`
        SELECT a.service_account_id AS "serviceAccountId", a.permission AS level
        FROM (${accessRows(await lockedMailbox(tx, id))}) grants
        JOIN auth.access a ON a.id = grants.access_id
        WHERE a.service_account_id IN ${tx(serviceAccountIds)} AND a.permission <> 'none'`,
    write: async (tx, { id, ref }, { serviceAccountId, level }) => {
      const mailboxId = await lockedMailbox(tx, id);
      const principal = { type: "service_account" as const, serviceAccountId };
      const entry = await getPrincipalGrant(mailboxId, principal, tx);
      if (!entry) {
        const created = await createAccess({ principal, permission: level, object: ref }, tx);
        if (!created.ok) return created;
        await insertGrantLink(tx, mailboxId, created.data.id, "mailbox");
        return ok();
      }
      const updated = await updateAccess({ id: entry.id, permission: level, object: ref }, tx);
      if (!updated.ok) return updated;
      // "Access" can limit the account to assigned conversations. That stays, except for "Manage", which covers the mailbox.
      if (level === "admin" && entry.scope === "assigned") {
        await deleteGrantLinks(tx, mailboxId, entry.id);
        await insertGrantLink(tx, mailboxId, entry.id, "mailbox");
      }
      return ok();
    },
    remove: async (tx, { id }, serviceAccountId) => {
      const entry = await getPrincipalGrant(await lockedMailbox(tx, id), { type: "service_account", serviceAccountId }, tx);
      return entry ? deleteAccess({ id: entry.id }, tx) : ok();
    },
  },
};
