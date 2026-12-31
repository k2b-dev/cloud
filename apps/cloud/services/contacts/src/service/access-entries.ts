import { sql } from "@k2b/cloud";
import { type AccessEntry, createAccess, deleteAccess, ok, type PermissionLevel, type Principal, renewAccess } from "@k2b/cloud/server";
import type { SQL } from "bun";

/** The address book as the rest of Cloud names it, with its public ID. Its service accounts carry this ID. */
export const bookRef = (shortId: string) => ({ type: "contacts.book", id: shortId });

/** An address book that a transaction holds. */
export type LockedBook = { id: string; shortId: string };

/** Holds the book until the transaction ends, against its deletion and every change of its access. */
export const lockBook = async (tx: SQL, id: string): Promise<LockedBook | null> => {
  const [book] = await tx<LockedBook[]>`SELECT id, short_id AS "shortId" FROM contacts.books WHERE id = ${id}::uuid FOR UPDATE`;
  return book ?? null;
};

/** Every entry that applies to a book. Nothing passes entries down to it. */
const resourceAccessOf = (bookId: string) => ({
  own: sql`SELECT access_id FROM contacts.book_access WHERE book_id = ${bookId}::uuid`,
  inherited: null,
});

/**
 * Every entry of a book comes from here. `resting` is the entry of a person's service account that does not count now: it
 * gets a new basis instead of a second entry beside it.
 */
export const giveAccess = async (
  tx: SQL,
  book: LockedBook,
  principal: Principal,
  permission: PermissionLevel,
  resting?: Pick<AccessEntry, "id">,
) => {
  const resourceAccess = resourceAccessOf(book.id);
  if (resting) {
    const renewed = await renewAccess({ id: resting.id, permission, resourceAccess }, tx);
    return renewed.ok ? ok({ id: resting.id }) : renewed;
  }
  const created = await createAccess({ principal, permission, resourceAccess, object: bookRef(book.shortId) }, tx);
  if (created.ok) await tx`INSERT INTO contacts.book_access (book_id, access_id) VALUES (${book.id}::uuid, ${created.data.id}::uuid)`;
  return created;
};

/** Removes every entry of a book that is deleted. An entry that rests on another one can be gone with it already. */
export const removeAllAccess = async (tx: SQL, bookId: string): Promise<void> => {
  const entries = await tx<{ id: string }[]>`SELECT access_id AS id FROM contacts.book_access WHERE book_id = ${bookId}::uuid`;
  for (const entry of entries) await deleteAccess(entry, tx);
};
