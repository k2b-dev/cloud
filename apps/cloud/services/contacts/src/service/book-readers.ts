import { createHash } from "node:crypto";
import { sql } from "@k2b/cloud";
import type { AccessMember } from "@k2b/cloud/contracts";
import { type AccessSubject, getEffectivePermissions, type PermissionLevel, type Principal } from "@k2b/cloud/server";
import { toPgTextArray, toPgUuidArray } from "@k2b/cloud/services";
import { type AccountBinding, CONTACT_BOOK_RESOURCE_TYPE, CONTACTS_APP_ID, isBoundElsewhere, listBookAccessMembers } from "./access";

const keyOf = (principal: Principal): string => Object.entries(principal).sort().join();

/** What an entry gives for one contact. Whoever manages a book does no more with a contact than whoever edits it. */
const reach = (level: PermissionLevel): 0 | 1 | 2 => (level === "none" ? 0 : level === "read" ? 1 : 2);

const strongest = (levels: readonly PermissionLevel[]): PermissionLevel =>
  levels.reduce<PermissionLevel>((best, level) => (reach(level) > reach(best) ? level : best), "none");

/** The order in a question, which names three: whoever stands for the most people comes first. */
const TYPE_ORDER: Record<AccessMember["principal"]["type"], number> = {
  public: 0,
  authenticated: 1,
  group: 2,
  user: 3,
  service_account: 4,
};

/**
 * Who reaches a contact in one book and not, or with other rights, in another one.
 *
 * `differs` compares the entries of the books and is careful: it is also true if in the end everybody keeps the same
 * rights in another way. The lists hold only those whose rights really change, by the names that members of a book see.
 */
export type BookReaderChange = {
  differs: boolean;
  gained: AccessMember[];
  lost: AccessMember[];
  /** Keep access, with more or fewer rights. */
  changed: AccessMember[];
  /** Access changes for a key without an entry in its book. The members of a book do not see it, so the lists leave it out. */
  unnamed: boolean;
  /** Everyone with whom the other book is shared, so also those who keep access that another entry gave them before. */
  afterwards: AccessMember[];
  /** Another value as soon as anything about the comparison changes. */
  revision: string;
};

/** The level that a book gives each of these groups, by itself, through a group above it, or because all may read it. */
const groupLevels = async (bookId: string, groupIds: readonly string[]): Promise<Map<string, PermissionLevel>> => {
  if (groupIds.length === 0) return new Map();
  const rows = await sql<{ group_id: string; level: PermissionLevel }[]>`
    WITH RECURSIVE above(group_id, above_id) AS (
      SELECT id, id FROM unnest(${toPgUuidArray([...groupIds])}::uuid[]) AS groups(id)
      UNION
      SELECT above.group_id, gg.parent_group_id
      FROM above JOIN auth.group_groups_v2 gg ON gg.child_group_id = above.above_id
    )
    SELECT above.group_id, max(a.permission) AS level
    FROM contacts.book_access ba
    JOIN auth.access a ON a.id = ba.access_id
    JOIN above ON a.group_id = above.above_id
      OR (a.group_id IS NULL AND a.user_id IS NULL AND a.service_account_id IS NULL)
    WHERE ba.book_id = ${bookId}::uuid
    GROUP BY above.group_id`;
  return new Map(rows.map((row) => [row.group_id, row.level]));
};

/**
 * The active accounts that belong to one of the books, with an entry or without one. A key whose entry somebody removed
 * still reads its own book if that is public, and no other book.
 */
const accountsOf = async (bookIds: readonly string[]): Promise<AccessMember[]> => {
  const rows = await sql<{ id: string }[]>`
    SELECT id FROM auth.service_accounts
    WHERE app_id = ${CONTACTS_APP_ID} AND resource_type = ${CONTACT_BOOK_RESOURCE_TYPE}
      AND resource_id = ANY(${toPgTextArray([...bookIds])}::text[]) AND status = 'active'`;
  return rows.map(({ id }) => ({ principal: { type: "service_account", serviceAccountId: id }, permission: "none" }));
};

/** What each service account among the members is bound to. */
const bindingsOf = async (members: readonly AccessMember[]): Promise<Map<string, AccountBinding>> => {
  const ids = members.flatMap(({ principal }) => (principal.type === "service_account" ? [principal.serviceAccountId] : []));
  if (ids.length === 0) return new Map();
  const rows = await sql<(AccountBinding & { id: string })[]>`
    SELECT id, app_id AS "appId", resource_type AS "resourceType", resource_id AS "resourceId"
    FROM auth.service_accounts WHERE id = ANY(${toPgUuidArray(ids)}::uuid[])`;
  return new Map(rows.map(({ id, ...binding }) => [id, binding]));
};

/** The level of each member for one book, by principal. */
const levelsIn = async (
  bookId: string,
  entries: readonly AccessMember[],
  members: readonly AccessMember[],
  bindings: ReadonlyMap<string, AccountBinding>,
) => {
  const subjects = members.flatMap(({ principal }): AccessSubject[] =>
    principal.type === "user"
      ? [{ type: "user", userId: principal.userId }]
      : principal.type === "service_account"
        ? [{ type: "service_account", serviceAccountId: principal.serviceAccountId }]
        : [],
  );
  const [direct, groups] = await Promise.all([
    getEffectivePermissions({ accessIds: sql`SELECT access_id FROM contacts.book_access WHERE book_id = ${bookId}::uuid`, subjects }),
    groupLevels(
      bookId,
      members.flatMap(({ principal }) => (principal.type === "group" ? [principal.groupId] : [])),
    ),
  ]);
  const of = (...types: AccessMember["principal"]["type"][]) =>
    strongest(entries.filter(({ principal }) => types.includes(principal.type)).map(({ permission }) => permission));
  const levels = new Map(
    subjects.map((subject, position) => {
      const binding = subject.type === "service_account" ? bindings.get(subject.serviceAccountId) : undefined;
      return [keyOf(subject), binding && isBoundElsewhere(binding, bookId) ? "none" : (direct[position] ?? "none")];
    }),
  );
  for (const { principal } of members) {
    if (principal.type === "group") levels.set(keyOf(principal), groups.get(principal.groupId) ?? "none");
    if (principal.type === "authenticated") levels.set(keyOf(principal), of("public", "authenticated"));
    if (principal.type === "public") levels.set(keyOf(principal), of("public"));
  }
  return levels;
};

export const compareBookReaders = async (sourceBookId: string, targetBookId: string): Promise<BookReaderChange> => {
  const [source, target, accounts] = await Promise.all([
    listBookAccessMembers(sourceBookId),
    listBookAccessMembers(targetBookId),
    accountsOf([sourceBookId, targetBookId]),
  ]);
  const listed = new Set([...source, ...target].map(({ principal }) => keyOf(principal)));
  const members = [...new Map([...accounts, ...source, ...target].map((member) => [keyOf(member.principal), member])).values()].sort(
    (left, right) =>
      TYPE_ORDER[left.principal.type] - TYPE_ORDER[right.principal.type] ||
      keyOf(left.principal).localeCompare(keyOf(right.principal), "en"),
  );
  const bindings = await bindingsOf(members);
  const [before, after] = await Promise.all([
    levelsIn(sourceBookId, source, members, bindings),
    levelsIn(targetBookId, target, members, bindings),
  ]);
  const change = (member: AccessMember) => {
    const key = keyOf(member.principal);
    return { key, from: reach(before.get(key) ?? "none"), to: reach(after.get(key) ?? "none") };
  };
  const entries = (list: readonly AccessMember[]) =>
    list
      .filter(({ permission }) => permission !== "none")
      .map(({ principal, permission }) => `${keyOf(principal)}=${reach(permission)}`)
      .sort();
  const sharedWith = new Set(target.map(({ principal }) => keyOf(principal)));
  const state = { source: entries(source), target: entries(target), changes: members.map(change) };
  const named = (matches: (change: { from: number; to: number }) => boolean) =>
    members.filter((member, position) => listed.has(keyOf(member.principal)) && matches(state.changes[position]!));
  return {
    differs: state.source.join() !== state.target.join() || state.changes.some(({ from, to }) => from !== to),
    gained: named(({ from, to }) => from === 0 && to > 0),
    lost: named(({ from, to }) => from > 0 && to === 0),
    changed: named(({ from, to }) => from > 0 && to > 0 && from !== to),
    unnamed: state.changes.some(({ key, from, to }) => from !== to && !listed.has(key)),
    afterwards: members.filter((_, position) => sharedWith.has(state.changes[position]!.key) && state.changes[position]!.to > 0),
    revision: createHash("sha256").update(JSON.stringify(state)).digest("hex"),
  };
};
