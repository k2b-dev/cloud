import { sql } from "@k2b/cloud";
import { userFromActor } from "@k2b/cloud/server";
import { err, fail, ok } from "@k2b/stdlib";
import type { DirectoryCounts, DirectoryItem, DirectoryOptions } from "../directory";
import { capByCredential, readableBookScope } from "./access";
import * as books from "./books";
import { buildSearchPattern, mapManualSearchCondition } from "./contacts";
import { listKeysForContacts } from "./favorites";
import type { BookCaller } from "./index";
import { projectBooks, projectContacts, projectTags } from "./public-resources";
import { toPgUuidArray } from "./shared";
import * as tags from "./tags";
import type { Contact } from "./types";

// Match the expression indexes in migrate.ts. The public short ID is the final, unique tie breaker.
const name = () => sql`lower(coalesce(nullif(c.last_name,''),nullif(c.company_name,''),nullif(c.first_name,''),c.label,''))`;
const company = () =>
  sql`nullif(trim(c.company_name),'') IS NOT NULL AND nullif(trim(c.first_name),'') IS NULL AND nullif(trim(c.last_name),'') IS NULL`;
const presence = (filter: DirectoryOptions["email"], count: Bun.SQL.Query<unknown>, values: Bun.SQL.Query<unknown>) =>
  !filter || filter === "all"
    ? sql`true`
    : filter === "yes"
      ? sql`EXISTS(${values})`
      : sql`coalesce(${count},0)=0 AND (${count} IS NOT NULL OR NOT EXISTS(${values}))`;
const favorite = (userId: string) =>
  sql`EXISTS(SELECT 1 FROM contacts.contact_favorites f WHERE f.user_id=${userId} AND f.book_id=c.book_id::text AND f.contact_id=c.id)`;
const authorizedBooks = async (caller: BookCaller) => {
  const scope = readableBookScope(caller);
  if (!scope.ok) return scope;
  const user = userFromActor(caller.actor);
  if (!user) return fail(err.forbidden("Access denied"));
  const readable = await books.list({ subject: caller.accessSubject, ...scope.data });
  return ok({ readable, ids: toPgUuidArray(readable.map((b) => b.id)), userId: user.id });
};

export async function navigation(caller: BookCaller) {
  const access = await authorizedBooks(caller);
  if (!access.ok) return access;
  const { readable } = access.data;
  const [bookList, tagList] = await Promise.all([
    projectBooks(readable),
    tags.listForBooks({ bookIds: readable.map((b) => b.id) }).then(projectTags),
  ]);
  return ok({
    books: bookList.map(({ id, name, permission }) => ({ id, name, permission: capByCredential(caller.actor, permission) })),
    tags: tagList,
  });
}
export type Navigation = Extract<Awaited<ReturnType<typeof navigation>>, { ok: true }>["data"];

export async function counts(caller: BookCaller) {
  const access = await authorizedBooks(caller);
  if (!access.ok) return access;
  const { ids, userId } = access.data;
  const [bookRows, tagRows] = await Promise.all([
    sql<{ id: string; total: number; companies: number; favorites: number }[]>`
      WITH totals AS (
        SELECT c.book_id,count(*)::int AS total
        FROM contacts.contacts c WHERE c.book_id=ANY(${ids}::uuid[]) GROUP BY c.book_id
      ), companies AS (
        SELECT c.book_id,count(*)::int AS amount
        FROM contacts.contacts c WHERE c.book_id=ANY(${ids}::uuid[]) AND ${company()} GROUP BY c.book_id
      ), favorites AS (
        SELECT c.book_id,count(*)::int AS amount
        FROM contacts.contact_favorites f JOIN contacts.contacts c ON c.id=f.contact_id AND c.book_id::text=f.book_id
        WHERE f.user_id=${userId} AND c.book_id=ANY(${ids}::uuid[]) GROUP BY c.book_id
      )
      SELECT b.short_id AS id,t.total,coalesce(companies.amount,0) AS companies,coalesce(f.amount,0) AS favorites
      FROM totals t JOIN contacts.books b ON b.id=t.book_id LEFT JOIN favorites f ON f.book_id=t.book_id
      LEFT JOIN companies ON companies.book_id=t.book_id`,
    sql<{ id: string; total: number }[]>`SELECT t.short_id AS id,count(*)::int AS total FROM contacts.tags t
      JOIN contacts.contact_tag_assignments a ON a.tag_id=t.id JOIN contacts.contacts c ON c.id=a.contact_id AND c.book_id=t.book_id
      WHERE t.book_id=ANY(${ids}::uuid[]) GROUP BY t.short_id`,
  ]);
  const result: DirectoryCounts = { total: 0, companies: 0, favorites: 0, books: {}, tags: {} };
  for (const row of bookRows) {
    result.total += row.total;
    result.companies += row.companies;
    result.favorites += row.favorites;
    result.books[row.id] = row.total;
  }
  for (const row of tagRows) result.tags[row.id] = row.total;
  return ok(result);
}

export async function page(caller: BookCaller, options: DirectoryOptions) {
  const access = await authorizedBooks(caller);
  if (!access.ok) return access;
  const { ids, userId } = access.data;
  return ok(await readRows(ids, userId, options));
}

const PAGE_SIZE = 100;
export async function readRows(ids: string, userId: string, options: DirectoryOptions) {
  const pattern = buildSearchPattern(options.search);
  const match = pattern
    ? sql`EXISTS (SELECT 1 FROM (SELECT c.id) original
    LEFT JOIN contacts.contact_emails ce ON ce.contact_id=original.id
    LEFT JOIN contacts.contact_phones cp ON cp.contact_id=original.id
    LEFT JOIN contacts.contact_addresses ca ON ca.contact_id=original.id
    LEFT JOIN contacts.contact_bank_accounts cba ON cba.contact_id=original.id
    WHERE ${mapManualSearchCondition(pattern)})`
    : sql`true`;
  const sorted =
    options.sort === "company"
      ? sql`lower(coalesce(c.company_name,''))`
      : options.sort === "updated"
        ? // The UTC conversion makes the index expression independent of the session time zone.
          sql`-extract(epoch from c.updated_at AT TIME ZONE 'UTC')`
        : options.sort === "created"
          ? sql`-extract(epoch from c.created_at AT TIME ZONE 'UTC')`
          : name();
  const continuation = options.after
    ? sql`(${sorted}, c.short_id) > (SELECT ${sorted},c.short_id FROM contacts.contacts c
    WHERE c.short_id=${options.after} AND c.book_id=ANY(${ids}::uuid[]))`
    : sql`true`;
  // The global first N rows can only include a book's first N matches. Seek in
  // each readable book's index, then apply a legacy page offset once, after merging.
  const skip = options.after ? 0 : (Number(options.page ?? 1) - 1) * PAGE_SIZE;
  const rows = await sql<DirectoryItem[]>`
    WITH slice AS MATERIALIZED (
      SELECT candidate.* FROM unnest(${ids}::uuid[]) AS permitted(book_id)
      CROSS JOIN LATERAL (
        SELECT c.id, ${sorted} AS ordering,c.short_id
        FROM contacts.contacts c
        WHERE c.book_id=permitted.book_id
          AND ${continuation}
          AND ${options.companies ? company() : sql`true`}
          AND ${options.favorites ? favorite(userId) : sql`true`}
          AND ${
            options.tag
              ? sql`EXISTS(SELECT 1 FROM contacts.contact_tag_assignments a JOIN contacts.tags t ON a.tag_id=t.id
            WHERE t.short_id=${options.tag} AND t.book_id=c.book_id AND a.contact_id=c.id)`
              : sql`true`
          }
          AND ${presence(options.email, sql`c.email_count`, sql`SELECT 1 FROM contacts.contact_emails WHERE contact_id=c.id`)}
          AND ${presence(options.phone, sql`c.phone_count`, sql`SELECT 1 FROM contacts.contact_phones WHERE contact_id=c.id`)}
          AND ${match}
        ORDER BY ${sorted},c.short_id LIMIT ${skip + PAGE_SIZE + 1}
      ) candidate
      WHERE ${options.book ? sql`permitted.book_id=(SELECT id FROM contacts.books WHERE short_id=${options.book})` : sql`true`}
      ORDER BY candidate.ordering,candidate.short_id LIMIT ${PAGE_SIZE + 1} OFFSET ${skip}
    )
    SELECT c.short_id AS id, (SELECT b.short_id FROM contacts.books b WHERE b.id=c.book_id) AS "bookId",
      c.label, c.first_name AS "firstName",c.last_name AS "lastName",c.company_name AS "companyName",c.job_title AS "jobTitle",
      upper(left(${name()},1)) AS letter, ${favorite(userId)} AS favorite,
      EXISTS(SELECT 1 FROM contacts.photos p WHERE p.contact_id=c.id) AS "hasPhoto",
      extract(epoch from c.updated_at)::text AS version,
      (SELECT email FROM contacts.contact_emails WHERE contact_id=c.id ORDER BY position,id LIMIT 1) AS email,
      (SELECT phone FROM contacts.contact_phones WHERE contact_id=c.id ORDER BY position,id LIMIT 1) AS phone
    FROM slice JOIN contacts.contacts c ON c.id=slice.id ORDER BY slice.ordering,slice.short_id`;
  return { items: rows.slice(0, PAGE_SIZE), next: rows.length > PAGE_SIZE ? rows[PAGE_SIZE - 1]!.id : null };
}

export type DirectoryContact = Contact & { bankEndings: string[]; favorite: boolean };

/** Project an already authorized contact for the signed-in directory. Use internal IDs for the viewer's star. */
export async function directoryContact(contact: Contact, actor: BookCaller["actor"]): Promise<DirectoryContact> {
  const user = userFromActor(actor);
  const [[projected], stars] = await Promise.all([
    projectContacts([contact]),
    user ? listKeysForContacts({ userId: user.id, contacts: [contact] }) : [],
  ]);
  return {
    ...projected!,
    favorite: stars.length > 0,
    bankEndings: contact.bankAccounts.map((account) => account.iban.replace(/\s/g, "").slice(-4)),
    bankAccounts: [],
  };
}
