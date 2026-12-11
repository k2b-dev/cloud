import { sql } from "@k2b/cloud";
import { type PermissionSet, resolvePermissionSet } from "@k2b/cloud/server";
import type { BookCaller } from "./service";
import { credentialPermission, fixedBookPermission } from "./service/access";
import { isUuid } from "./service/shared";

type BookEntry = BookCaller & { bookId: string };

export function resolveBookPermissions(input: BookEntry & { targetBookId: string | null }): Promise<PermissionSet<"book" | "target">>;
export function resolveBookPermissions(input: BookEntry & { members: true }): Promise<PermissionSet<"book" | "members">>;
export function resolveBookPermissions(input: BookEntry): Promise<PermissionSet<"book">>;
/** Resolve once at entry; each key names one book and retains its exact binding and credential ceiling. */
export function resolveBookPermissions(input: BookEntry & { targetBookId?: string | null; members?: true }) {
  const grants = (id: string | null, members = false) => {
    if (!id || !isUuid(id) || fixedBookPermission(input.actor, id) === "none") return sql`SELECT NULL::uuid WHERE false`;
    return sql`SELECT ba.access_id FROM contacts.book_access ba JOIN auth.access a ON a.id = ba.access_id
      WHERE ba.book_id = ${id}::uuid
        AND (${!members} OR a.user_id IS NOT NULL OR a.group_id IS NOT NULL OR a.service_account_id IS NOT NULL OR a.authenticated_only)`;
  };
  const subject = { accessSubject: input.accessSubject, ceiling: credentialPermission(input.actor) };
  const book = grants(input.bookId);
  if ("targetBookId" in input) return resolvePermissionSet(subject, { book, target: grants(input.targetBookId ?? null) });
  if (input.members) return resolvePermissionSet(subject, { book, members: grants(input.bookId, true) });
  return resolvePermissionSet(subject, { book });
}
