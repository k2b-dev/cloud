import { type ObjectServiceAccountLevel, type ObjectServiceAccountsDeclaration, takeOverServiceAccounts } from "@k2b/cloud";
import type { CapabilityDefinitions } from "@k2b/cloud/contracts";
import { createPermissionContext, deleteAccess, ok, updateAccess } from "@k2b/cloud/server";
import { toPgTextArray } from "@k2b/cloud/services";
import type { TransactionSQL } from "bun";
import { contactBook } from "../permissions";
import { giveAccess, type LockedBook } from "./access-entries";
import { publishContactChange } from "./live";

/** An account can have more than one entry from before, so whoever changes or ends its access handles all of them. */
const accountEntries = async (tx: TransactionSQL, shortId: string, serviceAccountId: string) => {
  const [book] = await tx<LockedBook[]>`SELECT id, short_id AS "shortId" FROM contacts.books WHERE short_id = ${shortId}`;
  if (!book) throw new Error("The address book of this service account is missing");
  const entries = await tx<{ id: string }[]>`
    SELECT a.id FROM contacts.book_access ba JOIN auth.access a ON a.id = ba.access_id
    WHERE ba.book_id = ${book.id}::uuid AND a.service_account_id = ${serviceAccountId}::uuid ORDER BY a.id`;
  return { book, entries };
};
const removeEntries = async (tx: TransactionSQL, entries: { id: string }[]) => {
  for (const entry of entries) {
    const removed = await deleteAccess(entry, tx);
    if (!removed.ok) return removed;
  }
  return ok();
};

/** The service accounts of an address book. Their access stands beside that of people, so one list says who may do what. */
export const bookServiceAccounts: ObjectServiceAccountsDeclaration = {
  levels: ["read", "write", "admin"],
  authorize: async (tx, { id }, { authority }) => {
    const [book] = await tx<LockedBook[]>`SELECT id, short_id AS "shortId" FROM contacts.books WHERE short_id = ${id} FOR UPDATE`;
    if (!book) return ok(null);
    return ok({ id: book.shortId, level: await createPermissionContext(authority, { db: tx }).level(contactBook, book.id) });
  },
  grants: {
    read: (tx, { id }, serviceAccountIds) =>
      tx<{ serviceAccountId: string; level: ObjectServiceAccountLevel }[]>`
        SELECT DISTINCT ON (a.service_account_id) a.service_account_id AS "serviceAccountId", a.permission AS level
        FROM contacts.books b JOIN contacts.book_access ba ON ba.book_id = b.id JOIN auth.access a ON a.id = ba.access_id
        WHERE b.short_id = ${id} AND a.service_account_id IN ${tx(serviceAccountIds)} AND a.permission <> 'none'
        ORDER BY a.service_account_id, CASE a.permission WHEN 'admin' THEN 0 WHEN 'write' THEN 1 ELSE 2 END`,
    write: async (tx, { id, ref }, { serviceAccountId, level }) => {
      const {
        book,
        entries: [entry, ...further],
      } = await accountEntries(tx, id, serviceAccountId);
      const removed = await removeEntries(tx, further);
      if (!removed.ok) return removed;
      const written = entry
        ? await updateAccess({ id: entry.id, permission: level, object: ref }, tx)
        : await giveAccess(tx, book, { type: "service_account", serviceAccountId }, level, null);
      if (written.ok) await publishContactChange(tx, { type: "access.changed", bookId: book.id });
      return written;
    },
    remove: async (tx, { id }, serviceAccountId) => {
      const { book, entries } = await accountEntries(tx, id, serviceAccountId);
      const removed = await removeEntries(tx, entries);
      if (removed.ok) await publishContactChange(tx, { type: "access.changed", bookId: book.id });
      return removed;
    },
  },
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** An internal ID in capitals is the same ID. In a public ID they make another one. */
const asInTable = (id: string) => (UUID.test(id) ? id.toLowerCase() : id);

/** Turns the accounts of the API keys that Contacts made itself into accounts of their address book. They carry its internal ID. */
export const takeOverBookAccounts = (capabilities: CapabilityDefinitions): Promise<void> =>
  takeOverServiceAccounts(capabilities, "book", {
    type: "contact_book",
    objects: async (tx, ids) => {
      const known = toPgTextArray(ids.map(asInTable));
      const books = await tx<LockedBook[]>`
        SELECT id, short_id AS "shortId" FROM contacts.books WHERE id::text = ANY(${known}::text[]) OR short_id = ANY(${known}::text[])
        ORDER BY id FOR SHARE`;
      const today = new Map(books.flatMap((book) => [[book.id, book.shortId] as const, [book.shortId, book.shortId] as const]));
      return ids.map((before) => ({ before, id: today.get(asInTable(before)) ?? null }));
    },
  });
