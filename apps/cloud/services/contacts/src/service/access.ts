import { busyOnLockConflict, sql } from "@k2b/cloud";
import { type AccessMember, hasRole, toAccessMember } from "@k2b/cloud/contracts";
import {
  type AccessEntry,
  type AccessSubject,
  accessAtRest,
  actorCredentialScopeCeiling,
  deleteAccess,
  ensureManagerRemains,
  getEffectivePermissions,
  hasPermission,
  lockAccessMutationAuthority,
  type PermissionLevel,
  type Principal,
  paginateItems,
  type RequestActor,
  type RequestCaller,
  resolveDisplayNames,
  updateAccess,
} from "@k2b/cloud/server";
import { accounts, audit } from "@k2b/cloud/services";
import { type ServiceAccountFactsRow, serviceAccountFacts, serviceAccountFactsSql } from "@k2b/cloud/services/service-accounts";
import { err, fail, ok, type PageParams, type Paginated, type Result } from "@k2b/stdlib";
import type { SQL, TransactionSQL } from "bun";
import type { ContactPermissions } from "../permissions";
import { bookRef, giveAccess, type LockedBook, lockBook } from "./access-entries";
import { publishContactChange } from "./live";
import { conflictError, contactsMessages, notFoundError } from "./messages";
import { isUuid } from "./shared";

type BookAccessCaller = {
  accessSubject: AccessSubject;
  /** Whether the caller may change the access of this book now, asked in the transaction that holds the book. */
  authority: ContactPermissions["canManageBook"];
};

/** The person whose rights apply. Null for an account with rights of its own, also when it belongs to a person. */
export const personIdOf = (subject: AccessSubject): string | null => (subject.type === "user" ? subject.userId : null);

type DbBookAccess = Partial<ServiceAccountFactsRow> & {
  access_id: string;
  user_id: string | null;
  group_id: string | null;
  service_account_id: string | null;
  authenticated_only: boolean;
  permission: PermissionLevel;
  created_at: Date;
  at_rest: boolean;
};

/** Whether this sign-in may read address books at all. Which ones it reads, the entries of access decide. */
export const mayReadBooks = (actor: RequestActor): Result<void> =>
  hasPermission(credentialPermission(actor), "read") ? ok() : fail(err.forbidden("Access denied"));

/** Whether an error says that the address book was deleted while this request waited for it. */
const isMissingBook = (error: unknown): boolean => {
  const { code, errno, constraint, constraint_name } = (error ?? {}) as {
    code?: string;
    errno?: string;
    constraint?: string;
    constraint_name?: string;
  };
  return (code === "23503" || errno === "23503") && (constraint ?? constraint_name ?? "").endsWith("_book_id_fkey");
};

/**
 * Runs a change that locks a book or needs it to stay. Several of them can block each other, and one can wait while the
 * book is deleted: it then answers that somebody else is at it or that the book is gone, and saves nothing.
 */
export const inBookTransaction = async <T>(change: (tx: TransactionSQL) => Promise<Result<T>>): Promise<Result<T>> => {
  try {
    return await busyOnLockConflict(() => sql.begin(change));
  } catch (error) {
    if (isMissingBook(error)) return fail(err.notFound("Book"));
    throw error;
  }
};

type AccessListOptions = {
  /** Leaves out the service accounts of the book itself, which the section "Service accounts" shows. */
  withoutOwnAccounts?: boolean;
};

/** The entries of a book without names. Pass the transaction that holds the book to read them for a change. */
const readBookAccess = async (bookId: string, db: SQL = sql, options: AccessListOptions = {}) => {
  const rows = await db<DbBookAccess[]>`
    SELECT
      a.id AS access_id,
      a.user_id,
      a.group_id,
      a.service_account_id,
      a.authenticated_only,
      a.permission,
      a.created_at,
      ${accessAtRest()} AS at_rest,
      ${serviceAccountFactsSql()}
    FROM contacts.book_access ba
    JOIN contacts.books b ON b.id = ba.book_id
    JOIN auth.access a ON ba.access_id = a.id
    LEFT JOIN auth.service_accounts sa ON sa.id = a.service_account_id
    WHERE ba.book_id = ${bookId}::uuid
      AND (${!options.withoutOwnAccounts} OR (sa.owned_by_type = ${bookRef("").type} AND sa.owned_by_id = b.short_id) IS NOT TRUE)
    ORDER BY
      CASE
        WHEN a.user_id IS NULL AND a.group_id IS NULL AND a.service_account_id IS NULL AND a.authenticated_only = false THEN 4
        WHEN a.authenticated_only THEN 3
        WHEN a.group_id IS NOT NULL THEN 2
        WHEN a.service_account_id IS NOT NULL THEN 2
        ELSE 1
      END,
      a.created_at
  `;
  return rows.map((row) => ({
    entry: {
      id: row.access_id,
      principal: row.user_id
        ? { type: "user" as const, userId: row.user_id }
        : row.group_id
          ? { type: "group" as const, groupId: row.group_id }
          : row.service_account_id
            ? { type: "service_account" as const, serviceAccountId: row.service_account_id }
            : row.authenticated_only
              ? { type: "authenticated" as const }
              : { type: "public" as const },
      permission: row.permission,
      ...(row.at_rest ? { atRest: true as const } : {}),
      createdAt: row.created_at.toISOString(),
    } satisfies AccessEntry,
    account: row,
  }));
};

/**
 * Lists all access entries for a contact book with resolved display names.
 */
const listBookAccess = async (
  bookId: string,
  permission: PermissionLevel = "none",
  options?: AccessListOptions,
): Promise<AccessEntry[]> => {
  if (!isUuid(bookId)) return [];
  const rows = await readBookAccess(bookId, sql, options);
  return resolveDisplayNames(
    rows.map((row) => row.entry),
    { permission },
  );
};

/**
 * Paginates and filters access entries for one contact book.
 */
export const listBookAccessPaginated = async (config: {
  bookId: string;
  permission?: PermissionLevel;
  withoutOwnAccounts?: boolean;
  pagination?: PageParams;
  filter?: {
    query?: string;
    principalType?: AccessEntry["principal"]["type"];
  };
}): Promise<Paginated<AccessEntry>> => {
  const items = await listBookAccess(config.bookId, config.permission, config);
  const query = config.filter?.query?.trim().toLowerCase();
  const principalType = config.filter?.principalType;

  const filtered = items.filter((entry) => {
    if (principalType && entry.principal.type !== principalType) return false;
    if (!query) return true;

    const displayName = (entry.displayName ?? "").toLowerCase();
    if (displayName.includes(query)) return true;

    if (entry.principal.type === "user") {
      return entry.principal.userId.toLowerCase().includes(query);
    }
    if (entry.principal.type === "group") {
      return entry.principal.groupId.toLowerCase().includes(query);
    }
    if (entry.principal.type === "service_account") {
      return entry.principal.serviceAccountId.toLowerCase().includes(query);
    }
    if (entry.principal.type === "authenticated") {
      return "all signed-in users authenticated".includes(query);
    }

    return "public".includes(query);
  });

  return paginateItems(filtered, config.pagination);
};

/**
 * Gives somebody access to one book. The entry of a person's service account that counts for nothing now is taken up
 * again; anybody else who already has an entry answers with a conflict.
 */
export const grantBookAccess = async (config: {
  bookId: string;
  caller: BookAccessCaller;
  principal: Principal;
  permission: PermissionLevel;
  permissionLevel?: PermissionLevel;
  locale?: string;
}): Promise<Result<AccessEntry>> => {
  const { caller, principal, permission } = config;
  const t = contactsMessages(config.locale);
  if (!isUuid(config.bookId)) {
    return fail(notFoundError(t.bookNotFound));
  }

  const granted = await inBookTransaction(async (tx) => {
    if (!(await lockAccessMutationAuthority({ subject: caller.accessSubject, principal }, tx))) return fail(err.forbidden("Access denied"));
    const locked = await lockBookForAccessChange(tx, config.bookId, caller);
    if (!locked.ok) return locked;
    const book = locked.data;
    const existing = (await readBookAccess(book.id, tx)).filter(({ entry }) => samePrincipal(entry.principal, principal));
    const resting = existing.find(({ entry }) => entry.atRest)?.entry;
    if (existing.some(({ entry }) => !entry.atRest)) return fail(conflictError(t.principalAlreadyHasAccess));
    const result = await giveAccess(tx, book, principal, permission, resting);
    if (!result.ok) return result;
    await audit.record(
      {
        action: "contacts.access.grant",
        outcome: "allowed",
        actor: { userId: personIdOf(caller.accessSubject) },
        target: bookRef(book.shortId),
        metadata: { accessId: result.data.id, permission, ...(resting ? { renewed: true } : {}) },
      },
      tx,
    );
    await publishContactChange(tx, { type: "access.changed", bookId: book.id });
    return result;
  });
  if (!granted.ok) return granted;

  const entries = await listBookAccess(config.bookId, config.permissionLevel ?? "none");
  const entry = entries.find((candidate) => candidate.id === granted.data.id);
  if (!entry) {
    return fail(err.internal("Failed to retrieve created access entry"));
  }

  return ok(entry);
};

const principalId = (principal: Principal): string | null => {
  switch (principal.type) {
    case "user":
      return principal.userId.toLowerCase();
    case "group":
      return principal.groupId.toLowerCase();
    case "service_account":
      return principal.serviceAccountId.toLowerCase();
    case "authenticated":
    case "public":
      return null;
  }
};
const samePrincipal = (a: Principal, b: Principal): boolean => a.type === b.type && principalId(a) === principalId(b);

/** Reads manager candidates in the transaction holding the book lock. */
const readBookManagerEntries = async (bookId: string, db: SQL) =>
  (await readBookAccess(bookId, db)).map(({ entry: { id, principal, permission }, account }) => ({
    id,
    principal,
    permission,
    ...(isFactsRow(account) ? { serviceAccountFacts: serviceAccountFacts(account) } : {}),
  }));

/** Without a service account behind the entry the joined facts are all empty. */
const isFactsRow = (row: Partial<ServiceAccountFactsRow>): row is ServiceAccountFactsRow => Boolean(row.account_access);

/** A separate statement after the book lock sees grant changes committed while we waited. */
const lockBookForAccessChange = async (tx: SQL, bookId: string, caller: BookAccessCaller): Promise<Result<LockedBook>> => {
  const book = await lockBook(tx, bookId);
  if (!book) return fail(err.notFound("Book"));
  return (await caller.authority(book.id, tx)) ? ok(book) : fail(err.forbidden("Access denied"));
};

/**
 * Retain identity and book locks for grant validity and the last-manager invariant.
 */
export const removeBookAccess = async (
  config: BookAccessCaller & {
    bookId: string;
    accessId: string;
    locale?: string;
  },
): Promise<Result<void>> => {
  const { bookId, accessId, accessSubject, locale } = config;
  if (!isUuid(bookId) || !isUuid(accessId)) {
    return fail(err.notFound("Book or access entry"));
  }

  return inBookTransaction(async (tx) => {
    if (!(await lockAccessMutationAuthority({ subject: accessSubject, accessId }, tx))) return fail(err.forbidden("Access denied"));
    const locked = await lockBookForAccessChange(tx, bookId, config);
    if (!locked.ok) return locked;
    const before = await readBookManagerEntries(bookId, tx);
    if (!before.some((entry) => entry.id === accessId)) {
      return fail(err.notFound("Access entry for this book"));
    }
    if (before.length <= 1) {
      return fail(err.badInput("Cannot remove the last access entry"));
    }
    const after = before.filter((entry) => entry.id !== accessId);
    const guarded = ensureManagerRemains({ before, after, locale });
    if (!guarded.ok) return guarded;

    const result = await deleteAccess({ id: accessId }, tx);
    if (!result.ok) return result;

    await audit.record(
      {
        action: "contacts.access.revoke",
        outcome: "allowed",
        actor: { userId: personIdOf(accessSubject) },
        target: bookRef(locked.data.shortId),
        metadata: { accessId },
      },
      tx,
    );
    await publishContactChange(tx, { type: "access.changed", bookId });
    return ok();
  });
};

/**
 * Retain identity and book locks for grant validity and the last-manager invariant.
 */
export const updateBookAccessPermission = async (
  config: BookAccessCaller & {
    bookId: string;
    accessId: string;
    permission: PermissionLevel;
    locale?: string;
  },
): Promise<Result<void>> => {
  const { bookId, accessId, permission, accessSubject, locale } = config;
  if (!isUuid(bookId) || !isUuid(accessId)) {
    return fail(err.notFound("Book or access entry"));
  }

  return inBookTransaction(async (tx) => {
    if (!(await lockAccessMutationAuthority({ subject: accessSubject, accessId }, tx))) return fail(err.forbidden("Access denied"));
    const locked = await lockBookForAccessChange(tx, bookId, config);
    if (!locked.ok) return locked;
    const before = await readBookManagerEntries(bookId, tx);
    if (!before.some((entry) => entry.id === accessId)) {
      return fail(err.notFound("Access entry for this book"));
    }
    const after = before.map((entry) => (entry.id === accessId ? { ...entry, permission } : entry));
    const guarded = ensureManagerRemains({ before, after, locale });
    if (!guarded.ok) return guarded;

    const result = await updateAccess({ id: accessId, permission, object: bookRef(locked.data.shortId) }, tx);
    if (!result.ok) return result;

    await audit.record(
      {
        action: "contacts.access.update",
        outcome: "allowed",
        actor: { userId: personIdOf(accessSubject) },
        target: bookRef(locked.data.shortId),
        metadata: { accessId },
      },
      tx,
    );
    await publishContactChange(tx, { type: "access.changed", bookId });
    return ok();
  });
};

const PERMISSION_RANK: Record<PermissionLevel, number> = { none: 0, read: 1, write: 2, admin: 3 };

export const minPermission = (a: PermissionLevel, b: PermissionLevel): PermissionLevel =>
  PERMISSION_RANK[a] <= PERMISSION_RANK[b] ? a : b;

/** Who may use the administration of Contacts, which only the /admin group asks. */
export const isContactsAdministrator = ({ person }: Pick<RequestCaller, "person">): boolean => Boolean(person && hasRole(person, "admin"));

/** The authority of an administrator over the access of every book. The Cloud app on a phone never has it. */
export const administrationAuthority =
  ({ person, credential }: Pick<RequestCaller, "person" | "credential">, actor: RequestActor): BookAccessCaller["authority"] =>
  async (_bookId, db) =>
    person !== null &&
    credential?.kind !== "mobile" &&
    hasPermission(credentialPermission(actor), "admin") &&
    (await accounts.users.hasInstallationAdminInTransaction({ kind: "user", user: person }, db));

/** Credential scopes cap inherited grants as well as a service account’s own grants. */
export const capByCredential = (actor: RequestActor, permission: PermissionLevel): PermissionLevel =>
  minPermission(permission, actorCredentialScopeCeiling(actor, null));

export const credentialPermission = (actor: RequestActor): PermissionLevel => capByCredential(actor, "admin");

/** Who has access to a book, read-only: names and roles without grant IDs or dates. */
export const listBookAccessMembers = async (bookId: string): Promise<AccessMember[]> =>
  // An entry at rest gives no access now.
  (await listBookAccess(bookId)).filter((entry) => !entry.atRest).map(toAccessMember);

/** Trusted live fan-out: filter many viewers in one grant query, retaining the scope of each sign-in. */
export const getActorsBookPermissions = async (
  bookId: string,
  readers: readonly { actor: RequestActor; accessSubject: AccessSubject }[],
): Promise<PermissionLevel[]> => {
  if (readers.length === 0 || !isUuid(bookId)) return readers.map(() => "none");
  const granted = await getEffectivePermissions({
    accessIds: sql`SELECT access_id FROM contacts.book_access WHERE book_id = ${bookId}::uuid`,
    subjects: readers.map((reader) => reader.accessSubject),
  });
  return readers.map((reader, position) => capByCredential(reader.actor, granted[position] ?? "none"));
};
