import { sql } from "@k2b/cloud";
import { capabilityIdempotencyConflict } from "@k2b/cloud/contracts";
import { type RequestCaller, resolveHistoryActors } from "@k2b/cloud/server";
import { historyActorLabel } from "@k2b/cloud/shared";
import { err, fail, ok, type PageParams, type Paginated, paginate, type Result } from "@k2b/stdlib";
import { contactEventState, publishContactUpdated } from "../app-events";
import { newShortId, withShortId, withShortIdRetry } from "../lib/short-id";
import { publishContactChange } from "./live";
import { claimReceipt, type Receipt } from "./receipts";
import { isUuid, type SqlExecutor } from "./shared";
import type { ContactNote, CreateContactNoteInput, UpdateContactNoteInput } from "./types";

type DbContactNote = {
  id: string;
  contact_id: string;
  author_user_id: string | null;
  author_display_name: string;
  author_service_account_id: string | null;
  author_avatar_hash: string | null;
  content: string;
  created_at: Date;
  updated_at: Date;
};

const MAX_CONTENT_LENGTH = 10_000;
export const NOTE_MUTATION_WINDOW_MS = 10 * 60 * 1000;

const canMutateNote = (row: Pick<DbContactNote, "author_user_id" | "created_at">, viewerUserId?: string | null): boolean =>
  Boolean(viewerUserId && row.author_user_id === viewerUserId && Date.now() - row.created_at.getTime() <= NOTE_MUTATION_WINDOW_MS);

/** The person behind a note, and the service account that wrote it for this person. */
export type NoteAuthor = { userId: string; displayName: string; serviceAccountId: string | null };

/** Notes belong to people. Null for an account with rights of its own, which writes none. */
export const authorOf = ({ account, person }: Pick<RequestCaller, "account" | "person">): NoteAuthor | null =>
  person && {
    userId: person.id,
    displayName: person.displayName || person.uid,
    serviceAccountId: account.kind === "service_account" ? account.id : null,
  };

type NoteReader = { viewerUserId?: string | null; locale?: string };

/**
 * Notes for one reader. The person keeps the name from when they wrote the note. A service account that wrote it for them
 * is named beside them in the reader's language, also once it is deleted. Call it outside a transaction.
 */
const mapNotes = async (rows: readonly DbContactNote[], { viewerUserId, locale }: NoteReader): Promise<ContactNote[]> => {
  const accounts = await resolveHistoryActors(
    rows.map((row) => (row.author_service_account_id ? { account: { kind: "service_account", id: row.author_service_account_id } } : {})),
    { locale },
  );
  return rows.map((row, index) => {
    const canMutate = canMutateNote(row, viewerUserId);
    const account = accounts[index]?.account ?? null;
    const person = { id: row.author_user_id ?? "", name: row.author_display_name };
    return {
      id: row.id,
      contactId: row.contact_id,
      authorUserId: row.author_user_id,
      authorDisplayName: account ? historyActorLabel({ person, account }, locale) : row.author_display_name,
      authorAvatarHash: row.author_avatar_hash,
      content: row.content,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      canEdit: canMutate,
      canDelete: canMutate,
    };
  });
};
const mapNote = async (row: DbContactNote, reader: NoteReader): Promise<ContactNote> => (await mapNotes([row], reader))[0]!;

const verifyContactInBook = async (config: { bookId: string; contactId: string; db?: SqlExecutor }): Promise<boolean> => {
  if (!isUuid(config.bookId) || !isUuid(config.contactId)) return false;
  const db = config.db ?? sql;
  const [row] = await db<{ id: string }[]>`
    SELECT id FROM contacts.contacts
    WHERE id = ${config.contactId}::uuid
      AND book_id = ${config.bookId}::uuid
  `;
  return !!row;
};

const noteColumns = () => sql`n.id, n.contact_id, n.author_user_id, n.author_display_name, n.author_service_account_id,
  (SELECT avatar_hash FROM auth.users WHERE id = n.author_user_id) AS author_avatar_hash, n.content, n.created_at, n.updated_at`;

export const get = async (config: NoteReader & { id: string; bookId: string }): Promise<ContactNote | null> => {
  if (!isUuid(config.id)) return null;
  const [row] = await sql<DbContactNote[]>`
    SELECT ${noteColumns()}
    FROM contacts.contact_notes n
    JOIN contacts.contacts c ON c.id = n.contact_id
    WHERE n.id = ${config.id}::uuid AND c.book_id = ${config.bookId}::uuid
  `;
  return row ? mapNote(row, config) : null;
};

/**
 * Lists notes for one contact in chronological order (newest first).
 * Caller must already have read access to the contact's book.
 */
export const list = async (config: NoteReader & { bookId: string; contactId: string }): Promise<ContactNote[]> => {
  if (!(await verifyContactInBook(config))) return [];

  const rows = await sql<DbContactNote[]>`
    SELECT ${noteColumns()}
    FROM contacts.contact_notes n
    WHERE n.contact_id = ${config.contactId}::uuid
    ORDER BY n.created_at DESC
  `;
  return mapNotes(rows, config);
};

/** Lists a bounded page of notes newest first. */
export const listPage = async (
  config: NoteReader & { bookId: string; contactId: string; pagination?: PageParams },
): Promise<Paginated<ContactNote>> => {
  const { page, perPage, offset } = paginate(config.pagination);
  if (!(await verifyContactInBook(config))) return { items: [], page, perPage, total: 0, hasNext: false };

  const [[countRow], rows] = await Promise.all([
    sql<{ count: number }[]>`
      SELECT COUNT(*)::int AS count FROM contacts.contact_notes WHERE contact_id = ${config.contactId}::uuid
    `,
    sql<DbContactNote[]>`
      SELECT ${noteColumns()}
      FROM contacts.contact_notes n
      WHERE n.contact_id = ${config.contactId}::uuid
      ORDER BY n.created_at DESC, n.id DESC
      LIMIT ${perPage}
      OFFSET ${offset}
    `,
  ]);
  const total = countRow?.count ?? 0;
  return { items: await mapNotes(rows, config), page, perPage, total, hasNext: page * perPage < total };
};

/**
 * Appends one note to a contact. Author identity is snapshotted so the note
 * stays readable if the user account is later removed.
 */
export const create = async (config: {
  bookId: string;
  contactId: string;
  author: NoteAuthor;
  locale?: string;
  data: CreateContactNoteInput;
}): Promise<Result<ContactNote>> => {
  const trimmed = config.data.content.trim();
  if (!trimmed) return fail(err.badInput("Note content is required"));
  if (trimmed.length > MAX_CONTENT_LENGTH) {
    return fail(err.badInput(`Note must be ${MAX_CONTENT_LENGTH} characters or fewer`));
  }
  if (!(await verifyContactInBook(config))) return fail(err.notFound("Contact"));

  const row = await withShortId("note", (shortId) =>
    sql.begin(async (tx) => {
      // Holds the contact. It can be gone by now, also together with its book.
      const before = await contactEventState(tx, config.contactId);
      if (!before) return null;
      const created = await insertNote(tx, config, { shortId, content: trimmed });
      await publishContactUpdated(tx, before);
      await publishContactChange(tx, { type: "notes.changed", bookId: config.bookId, contactId: config.contactId });
      return created;
    }),
  );
  if (!row) return fail(err.notFound("Contact"));
  return ok(await mapNote(row, { viewerUserId: config.author.userId, locale: config.locale }));
};

const insertNote = async (
  tx: SqlExecutor,
  { contactId, author }: { contactId: string; author: NoteAuthor },
  note: { id?: string; shortId: string; content: string },
): Promise<DbContactNote> => {
  const [created] = await tx<DbContactNote[]>`
    INSERT INTO contacts.contact_notes AS n (id, short_id, contact_id, author_user_id, author_display_name, author_service_account_id, content)
    VALUES (COALESCE(${note.id ?? null}::uuid, gen_random_uuid()), ${note.shortId}, ${contactId}::uuid, ${author.userId}::uuid,
      ${author.displayName}, ${author.serviceAccountId}::uuid, ${note.content})
    RETURNING ${noteColumns()}
  `;
  if (!created) throw new Error("Failed to create note");
  return created;
};

/** Creates one note exactly once with the claim and note in one transaction. */
export const createIdempotent = async (config: {
  bookId: string;
  contactId: string;
  author: NoteAuthor;
  locale?: string;
  data: CreateContactNoteInput;
  receipt: Receipt;
}): Promise<Result<{ note: ContactNote; replayed: boolean }>> => {
  const trimmed = config.data.content.trim();
  if (!trimmed) return fail(err.badInput("Note content is required"));
  if (trimmed.length > MAX_CONTENT_LENGTH) return fail(err.badInput(`Note must be ${MAX_CONTENT_LENGTH} characters or fewer`));

  const stored = await withShortIdRetry(["note"], () =>
    sql.begin(async (tx): Promise<Result<{ row: DbContactNote; replayed: boolean }>> => {
      const shortId = newShortId();
      if (!(await verifyContactInBook({ ...config, db: tx }))) return fail(err.notFound("Contact"));
      // Holds the contact before the receipt is kept. It can be gone by now, also together with its book.
      const before = await contactEventState(tx, config.contactId);
      if (!before) return fail(err.notFound("Contact"));
      const [allocated] = await tx<{ id: string }[]>`SELECT gen_random_uuid() AS id`;
      if (!allocated) return fail(err.internal("Failed to allocate note id"));

      const existing = await claimReceipt(tx, config.receipt, { contactId: config.contactId, label: allocated.id });
      if (existing) {
        if (existing.request_hash !== config.receipt.requestHash) {
          return fail(capabilityIdempotencyConflict("Idempotency-Key was already used with different input"));
        }
        if (!isUuid(existing.result_label) || existing.contact_id !== config.contactId) {
          return fail(err.internal("Stored idempotency result is invalid"));
        }
        const [row] = await tx<DbContactNote[]>`
          SELECT ${noteColumns()} FROM contacts.contact_notes n
          WHERE n.id = ${existing.result_label}::uuid AND n.contact_id = ${config.contactId}::uuid`;
        return row ? ok({ row, replayed: true }) : fail(err.conflict("The note created by this idempotency key no longer exists"));
      }

      const row = await insertNote(tx, config, { id: allocated.id, shortId, content: trimmed });
      await publishContactUpdated(tx, before);
      await publishContactChange(tx, { type: "notes.changed", bookId: config.bookId, contactId: config.contactId });
      return ok({ row, replayed: false });
    }),
  );
  if (!stored.ok) return stored;
  const note = await mapNote(stored.data.row, { viewerUserId: config.author.userId, locale: config.locale });
  return ok({ note, replayed: stored.data.replayed });
};

/**
 * Updates one note's content within the author's mutation window.
 */
export const update = async (config: {
  bookId: string;
  contactId: string;
  noteId: string;
  authorUserId: string;
  locale?: string;
  data: UpdateContactNoteInput;
}): Promise<Result<ContactNote>> => {
  const trimmed = config.data.content.trim();
  if (!trimmed) return fail(err.badInput("Note content is required"));
  if (trimmed.length > MAX_CONTENT_LENGTH) {
    return fail(err.badInput(`Note must be ${MAX_CONTENT_LENGTH} characters or fewer`));
  }
  if (!isUuid(config.noteId)) return fail(err.notFound("Note"));
  if (!(await verifyContactInBook(config))) return fail(err.notFound("Contact"));

  const [existing] = await sql<{ author_user_id: string | null; created_at: Date }[]>`
    SELECT author_user_id, created_at FROM contacts.contact_notes
    WHERE id = ${config.noteId}::uuid
      AND contact_id = ${config.contactId}::uuid
  `;
  if (!existing) return fail(err.notFound("Note"));
  if (existing.author_user_id !== config.authorUserId) {
    return fail(err.forbidden("Only the author may edit this note"));
  }
  if (!canMutateNote(existing, config.authorUserId)) {
    return fail(err.forbidden("Notes can only be edited within 10 minutes"));
  }

  const [row] = await sql.begin(async (tx) => {
    const before = await contactEventState(tx, config.contactId);
    const rows = await tx<DbContactNote[]>`
      UPDATE contacts.contact_notes n
      SET content = ${trimmed}, updated_at = now()
      WHERE n.id = ${config.noteId}::uuid
        AND n.author_user_id = ${config.authorUserId}::uuid
        AND n.created_at >= now() - interval '10 minutes'
      RETURNING ${noteColumns()}
    `;
    if (rows.length > 0) await publishContactUpdated(tx, before);
    if (rows.length > 0) await publishContactChange(tx, { type: "notes.changed", bookId: config.bookId, contactId: config.contactId });
    return rows;
  });
  if (!row) return fail(err.forbidden("Notes can only be edited within 10 minutes"));
  return ok(await mapNote(row, { viewerUserId: config.authorUserId, locale: config.locale }));
};

/**
 * Deletes one note within the author's mutation window.
 */
export const remove = async (config: {
  bookId: string;
  contactId: string;
  noteId: string;
  authorUserId: string;
}): Promise<Result<void>> => {
  if (!isUuid(config.noteId)) return fail(err.notFound("Note"));
  if (!(await verifyContactInBook(config))) return fail(err.notFound("Contact"));

  const [existing] = await sql<{ author_user_id: string | null; created_at: Date }[]>`
    SELECT author_user_id, created_at FROM contacts.contact_notes
    WHERE id = ${config.noteId}::uuid
      AND contact_id = ${config.contactId}::uuid
  `;
  if (!existing) return fail(err.notFound("Note"));
  if (existing.author_user_id !== config.authorUserId) return fail(err.forbidden("Only the author may delete this note"));
  if (!canMutateNote(existing, config.authorUserId)) return fail(err.forbidden("Notes can only be deleted within 10 minutes"));

  const deleted = await sql.begin(async (tx) => {
    const before = await contactEventState(tx, config.contactId);
    const [note] = await tx<{ id: string }[]>`
      DELETE FROM contacts.contact_notes
      WHERE id = ${config.noteId}::uuid
        AND author_user_id = ${config.authorUserId}::uuid
        AND created_at >= now() - interval '10 minutes'
      RETURNING id
    `;
    if (note) await publishContactUpdated(tx, before);
    if (note) await publishContactChange(tx, { type: "notes.changed", bookId: config.bookId, contactId: config.contactId });
    return note;
  });
  if (!deleted) return fail(err.forbidden("Notes can only be deleted within 10 minutes"));
  return ok(undefined);
};
