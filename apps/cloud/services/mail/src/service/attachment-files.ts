import { createHash } from "node:crypto";
import { sql } from "@k2b/cloud";
import type { FileProviderEntry, FileProviderEntryPreview, FileProviderListData } from "@k2b/cloud/contracts";
import { toPgTextArray } from "@k2b/cloud/services";
import { toPgUuidArray } from "@k2b/cloud/services/postgres";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { z } from "zod";
import { attachmentPreviewKind, IMAGE_PREVIEW_CONTENT_TYPES, MIN_LIST_IMAGE_BYTES } from "../attachment-preview-policy";
import { mailCapabilityMessages } from "../capability-messages";
import { MAX_DRAFT_ATTACHMENT_BYTES } from "../contracts";
import { getAccessByMailbox, getMailboxAccess, isCurrentActorActive, type MailboxAccess, messageVisibleTo } from "./access";
import { capByCredentialScopes, type MailRequestContext, personalPrincipal } from "./auth";
import { readableMailboxes } from "./focus";

type SqlFragment = Bun.SQL.Query<unknown>;
type AssignedAccess = Extract<MailboxAccess, { scope: "assigned" }>;

/**
 * The Mail file source over `mail.attachment_files` (see `attachment-file-index.ts`): the files of all mailboxes, and
 * mailboxes › years › months › senders › files. Folder IDs are paths of the mailbox's public ID, year, month and sender;
 * files are attachment IDs, which `attachment.content.read` opens with the same access rule.
 */
const MAILBOX = "[0-9A-Za-z]{6}";
// The hyphen keeps it apart from every mailbox's public ID.
const ALL_FILES = "all-files";
// A sender's address is header text of up to 320 characters; encoded, it can outgrow the contract's 2,048-character IDs.
// Short ones stay readable in the ID, longer ones go by their SHA-256, which the files query compares within the month.
const SENDER_IN_ID = 512;
const FOLDER = new RegExp(`^(${MAILBOX})(?:/((?!0000)\\d{4})(?:/(0[1-9]|1[0-2])(?:/(-|e:[^/]{1,${SENDER_IN_ID}}|h:[0-9a-f]{64}))?)?)?$`);
const UNKNOWN_SENDER = "-";

type Folder =
  | { level: "mailbox"; mailbox: string }
  | { level: "year"; mailbox: string; year: number }
  | { level: "month"; mailbox: string; year: number; month: number }
  | { level: "sender"; mailbox: string; year: number; month: number; sender: { email: string } | { hash: string } };

const parseFolder = (id: string): Folder | null => {
  const match = FOLDER.exec(id);
  if (!match) return null;
  const [, mailbox = "", year, month, sender] = match;
  if (!year) return { level: "mailbox", mailbox };
  if (!month) return { level: "year", mailbox, year: Number(year) };
  if (!sender) return { level: "month", mailbox, year: Number(year), month: Number(month) };
  const at = { level: "sender" as const, mailbox, year: Number(year), month: Number(month) };
  if (sender === UNKNOWN_SENDER) return { ...at, sender: { email: "" } };
  if (sender.startsWith("h:")) return { ...at, sender: { hash: sender.slice(2) } };
  try {
    return { ...at, sender: { email: decodeURIComponent(sender.slice(2)) } };
  } catch {
    return null;
  }
};

const pad = (value: number) => String(value).padStart(2, "0");
const yearId = (mailbox: string, year: number) => `${mailbox}/${String(year).padStart(4, "0")}`;
const monthId = (mailbox: string, year: number, month: number) => `${yearId(mailbox, year)}/${pad(month)}`;
const senderKey = (sender: string) => {
  if (!sender) return UNKNOWN_SENDER;
  const encoded = encodeURIComponent(sender);
  return encoded.length <= SENDER_IN_ID ? `e:${encoded}` : `h:${createHash("sha256").update(sender, "utf8").digest("hex")}`;
};
const senderId = (mailbox: string, year: number, month: number, sender: string) => `${monthId(mailbox, year, month)}/${senderKey(sender)}`;

/**
 * Names within the contract: no control characters, path separators or bidi controls (the chooser's set), at most the
 * contract's 255 characters (UTF-16 code units) with the extension kept, never empty. The chooser cleans each name
 * again and also cuts it to 255 UTF-8 bytes.
 */
const UNSAFE_NAME_CHARACTERS = /[\u0000-\u001f\u007f-\u009f/\\\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
export const providerName = (value: string | null, fallback: string): string => {
  const cleaned = (value ?? "").replace(UNSAFE_NAME_CHARACTERS, "").trim();
  if (cleaned === "" || cleaned === "." || cleaned === "..") return fallback;
  if (cleaned.length <= 255) return cleaned;
  const dot = cleaned.lastIndexOf(".");
  const extension = dot > 0 && cleaned.length - dot <= 32 ? cleaned.slice(dot) : "";
  let stem = "";
  // Whole code points only, so a cut never leaves half a character.
  for (const character of cleaned.slice(0, cleaned.length - extension.length)) {
    if (stem.length + character.length + extension.length > 255) break;
    stem += character;
  }
  return `${stem.trimEnd()}${extension}`;
};

const mediaType = (value: string): string | undefined => {
  const type = value.trim();
  return /^[\x20-\x7e]{1,255}$/.test(type) ? type : undefined;
};

const contains = (column: SqlFragment, query: string | null) =>
  query === null ? sql`true` : sql`strpos(lower(${column}), lower(${query})) > 0`;

/**
 * The rows a folder reads, as `f`. A reader of the whole mailbox walks the folder index. An assigned-only reader
 * starts from their conversations (assignee index, conversation links, `attachment_files_message_idx`): the Mail list's
 * `messageVisibleTo` rule, driven from the small side, so a large shared mailbox costs their attachments, not its rows.
 */
const scopedFiles = (mailboxId: string, access: MailboxAccess) =>
  access.scope === "mailbox"
    ? { with: sql``, from: sql`mail.attachment_files f`, mailbox: sql`f.mailbox_id = ${mailboxId}::uuid` }
    : {
        with: sql`WITH assigned_files AS MATERIALIZED (SELECT f.* ${assignedFiles([mailboxId], access)})`,
        from: sql`assigned_files f`,
        mailbox: sql`true`,
      };

/** The attachments of the reader's own conversations in mailboxes where they may read only those. A message lies in one conversation. */
const assignedFiles = (mailboxIds: readonly string[], access: AssignedAccess) => sql`
  FROM mail.conversation_assignees assignee
  JOIN mail.conversation_messages link ON link.conversation_id = assignee.conversation_id
  JOIN mail.attachment_files f ON f.message_id = link.message_id
  WHERE assignee.principal_id = ${access.userId ?? access.serviceAccountId}::uuid
    AND f.mailbox_id = ANY(${toPgUuidArray([...mailboxIds])}::uuid[])
`;

/** The values of the enabled deny rules for one target, as an array that PostgreSQL reads once per statement. */
const denied = (target: SqlFragment, value = sql`policy.value`) => sql`(
  SELECT array_agg(${value}) FROM mail.security_policies policy
  WHERE policy.enabled AND policy.disposition = 'deny' AND policy.target = ${target}
)::text[]`;
/** Whether `domain` is the domain of a rule or lies below it: with a dot before both, it ends with the rule's. */
const deniedDomain = (domain: SqlFragment, target: SqlFragment) =>
  sql`'.' || ${domain} LIKE ANY(${denied(target, sql`'%.' || regexp_replace(policy.value, '([\\\\%_])', '\\\\\\1', 'g')`)})`;

/**
 * The reader opens no links or attachments of a message an enabled deny rule matches by sender address, sender domain
 * or link domain, unless Cloud sent it itself (`assessMessages` in `security.ts`); the source leaves those files out.
 * No rule for a target compares as NULL, which matches nothing.
 *
 * All newest files can come from one blocked sender, and a page checks them one by one. So the rules are read once, and
 * the role of a folder is a value of its own: as a plain join, PostgreSQL may read all folders again for every file.
 */
const linksDisabled = () => sql`
  COALESCE(
    f.sender_email = ANY(${denied(sql`'sender_address'`)})
      OR (strpos(f.sender_email, '@') > 0 AND ${deniedDomain(sql`split_part(f.sender_email, '@', -1)`, sql`'sender_domain'`)})
      OR EXISTS (SELECT 1 FROM unnest(f.link_domains) AS link(domain) WHERE ${deniedDomain(sql`link.domain`, sql`'link_domain'`)}),
    false
  )
  AND NOT EXISTS (SELECT 1 FROM mail.outbox_submissions submission WHERE submission.message_id = f.message_id)
  AND NOT EXISTS (
    SELECT 1 FROM mail.message_placements outgoing
    WHERE outgoing.message_id = f.message_id AND outgoing.deleted_at IS NULL AND (
      SELECT COALESCE(override.role, folder.role)
      FROM mail.folders folder
      JOIN mail.remote_resources resource ON resource.id = folder.remote_resource_id
      LEFT JOIN mail.folder_role_overrides override ON override.mailbox_id = resource.mailbox_id AND override.folder_id = folder.id
      WHERE folder.id = outgoing.folder_id
    ) IN ('sent', 'drafts')
  )
`;

/**
 * What the source shows of an indexed attachment, decided when it reads: not an image the body shows in place through
 * its Content-ID, whatever its disposition, as the Mail reader leaves it out of the attachment list (inline photos and
 * PDFs from Apple Mail that the body does not show stay); not a preview-format image (JPEG, PNG, GIF, WebP) under the
 * list's signature-logo threshold; nothing `attachment.content.read` refuses as too large; and only mail that still
 * lies in a folder, like the Mail list.
 */
const shown = () => sql`
  NOT (f.body_references AND lower(f.content_type) LIKE 'image/%')
  AND NOT (
    lower(btrim(split_part(f.content_type, ';', 1))) = ANY(${toPgTextArray([...IMAGE_PREVIEW_CONTENT_TYPES])}::text[])
    AND f.size_bytes < ${MIN_LIST_IMAGE_BYTES}
  )
  AND f.size_bytes <= ${MAX_DRAFT_ATTACHMENT_BYTES}
  AND NOT (${linksDisabled()})
  AND EXISTS (
    SELECT 1 FROM mail.message_placements placement
    WHERE placement.message_id = f.message_id AND placement.deleted_at IS NULL
  )
`;

const iso = (value: Date | string) => new Date(value).toISOString();

// `null` continues after the folder of all files, before the first mailbox.
const RootCursor = z
  .object({ key: z.string().max(400), id: z.string().regex(new RegExp(`^${MAILBOX}$`)) })
  .strict()
  .nullable();
const YearCursor = z.object({ year: z.number().int().min(1).max(9999) }).strict();
const MonthCursor = z.object({ month: z.number().int().min(1).max(12) }).strict();
const SenderCursor = z.object({ sender: z.string().max(1024) }).strict();
const FileCursor = z.object({ at: z.string().datetime({ offset: true }), id: z.uuid() }).strict();

const readCursor = <T extends z.ZodType>(schema: T, cursor: string | undefined): Result<z.output<T> | null> => {
  if (cursor === undefined) return ok(null);
  try {
    const parsed = schema.safeParse(JSON.parse(cursor));
    if (parsed.success) return ok(parsed.data);
  } catch {
    // An unreadable cursor is answered like any other one that does not fit.
  }
  return fail(err.badInput("Invalid cursor"));
};

export type AttachmentFileListInput = { parent?: string; query?: string; cursor?: string; limit: number; recent?: true };

/**
 * One page of the Mail file source. Every folder is one bounded query over the index after the access check, with at
 * most `limit` entries and a keyset cursor; years and months filter their few labels after it.
 */
export const listAttachmentFiles = async (
  context: MailRequestContext,
  input: AttachmentFileListInput,
  locale: string,
): Promise<Result<FileProviderListData>> => {
  const query = input.query?.trim() || null;
  const t = mailCapabilityMessages(locale);
  if (input.recent && input.parent !== undefined) return fail(err.badInput("Recent files have no folder; omit parent"));
  if (input.recent || input.parent === ALL_FILES) return listAllFiles(context, input, query, t);
  if (input.parent === undefined) return listRoot(context, input, query, t);
  const folder = parseFolder(input.parent);
  if (!folder) return fail(err.notFound("Folder"));
  const [mailbox] = await sql<{ id: string }[]>`
    SELECT id FROM mail.mailboxes WHERE short_id = ${folder.mailbox} AND deleted_at IS NULL
  `;
  if (!mailbox) return fail(err.notFound("Folder"));
  const access = await getMailboxAccess(context, mailbox.id);
  if (!access) return fail(err.notFound("Folder"));
  if (folder.level === "mailbox") return listYears(mailbox.id, folder.mailbox, access, input, query);
  if (folder.level === "year") return listMonths(mailbox.id, folder, access, input, query, t);
  if (folder.level === "month") return listSenders(mailbox.id, folder, access, input, query, t);
  return listFiles(mailbox.id, folder, access, input, query, t);
};

const page = (items: FileProviderEntry[], next: string | null): FileProviderListData => ({ writable: false, items, next });

/** The mailboxes the reader may see and has not hidden. */
const shownMailboxes = (context: MailRequestContext) => {
  const principal = personalPrincipal(context);
  const principalMatches =
    principal.kind === "user"
      ? sql`preference.user_id = ${principal.id}::uuid`
      : sql`preference.user_id IS NULL AND preference.service_account_id = ${principal.id}::uuid`;
  return sql<{ id: string; short_id: string; name: string }[]>`
    SELECT m.id, m.short_id, m.name
    FROM (${readableMailboxes(context)}) readable
    JOIN mail.mailboxes m ON m.id = readable.mailbox_id AND m.deleted_at IS NULL
    WHERE NOT EXISTS (
      SELECT 1 FROM mail.personal_mailbox_preferences preference
      WHERE preference.mailbox_id = m.id AND preference.hidden_at IS NOT NULL AND ${principalMatches}
    )
  `;
};

/** The folder of all files, then the reader's mailboxes, named by their address, in address order. */
const listRoot = async (
  context: MailRequestContext,
  input: AttachmentFileListInput,
  query: string | null,
  t: Messages,
): Promise<Result<FileProviderListData>> => {
  const cursor = readCursor(RootCursor, input.cursor);
  if (!cursor.ok) return cursor;
  if (capByCredentialScopes(context, "read") !== "read" || !(await isCurrentActorActive(context))) return ok(page([], null));
  const allFiles =
    input.cursor === undefined && (query === null || t.allFiles.toLowerCase().includes(query.toLowerCase()))
      ? [{ kind: "folder" as const, id: ALL_FILES, name: t.allFiles }]
      : [];
  const limit = input.limit - allFiles.length;
  const rows = await sql<{ short_id: string; label: string; key: string }[]>`
    SELECT m.short_id, labelled.label, labelled.key
    FROM (${shownMailboxes(context)}) m
    LEFT JOIN LATERAL (
      SELECT connection.email FROM mail.provider_connections connection
      WHERE connection.owner_mailbox_id = m.id AND connection.status <> 'revoked'
      ORDER BY connection.created_at, connection.id
      LIMIT 1
    ) address ON true
    CROSS JOIN LATERAL (
      SELECT COALESCE(address.email, m.name) AS label, lower(COALESCE(address.email, m.name)) AS key
    ) labelled
    WHERE ${contains(sql`labelled.label`, query)}
      AND (${cursor.data?.key ?? null}::text IS NULL OR (labelled.key, m.short_id) > (${cursor.data?.key ?? null}::text, ${cursor.data?.id ?? null}::text))
    ORDER BY labelled.key, m.short_id
    LIMIT ${limit + 1}
  `;
  const listed = rows.slice(0, limit);
  const last = listed.at(-1);
  return ok(
    page(
      [
        // Without a mailbox to read there are no files either.
        ...(rows.length > 0 || (allFiles.length > 0 && query !== null && (await shownMailboxes(context)).length > 0) ? allFiles : []),
        ...listed.map((row) => ({ kind: "folder" as const, id: row.short_id, name: providerName(row.label, row.short_id) })),
      ],
      rows.length > limit ? JSON.stringify(last ? { key: last.key, id: last.short_id } : null) : null,
    ),
  );
};

/** The files of all shown mailboxes, newest first: the folder of all files and the recent files. */
const listAllFiles = async (
  context: MailRequestContext,
  input: AttachmentFileListInput,
  query: string | null,
  t: Messages,
): Promise<Result<FileProviderListData>> => {
  const cursor = readCursor(FileCursor, input.cursor);
  if (!cursor.ok) return cursor;
  const mailboxes = await shownMailboxes(context);
  const readable = await getAccessByMailbox(
    context,
    mailboxes.map((mailbox) => mailbox.id),
  );
  if (readable.size === 0) return ok(page([], null));
  return ok(filesPage(await allFilesQuery(readable, { query, cursor: cursor.data, limit: input.limit }), input.limit, t));
};

const listYears = async (
  mailboxId: string,
  mailbox: string,
  access: MailboxAccess,
  input: AttachmentFileListInput,
  query: string | null,
): Promise<Result<FileProviderListData>> => {
  const cursor = readCursor(YearCursor, input.cursor);
  if (!cursor.ok) return cursor;
  const before = cursor.data ? `${String(cursor.data.year).padStart(4, "0")}-01-01` : "infinity";
  const rows = await monthsWithFiles(mailboxId, access, { from: "-infinity", before, step: "year", limit: input.limit });
  const listed = rows.slice(0, input.limit);
  const last = listed.at(-1);
  return ok(
    page(
      listed
        .filter((row) => query === null || String(row.year).includes(query))
        .map((row) => ({ kind: "folder" as const, id: yearId(mailbox, row.year), name: String(row.year) })),
      rows.length > input.limit && last ? JSON.stringify({ year: last.year }) : null,
    ),
  );
};

type MonthRange = { from: string; before: string; step: "year" | "month"; limit: number };

/**
 * The newest months below `before` that hold a file the reader may see, one per year or per month, at most
 * `limit + 1`. For the whole mailbox a loose index scan: each step is one descent of the folder index below the
 * previous hit, so years of attachments cost one step per year or month. For an assigned-only reader, the distinct
 * months of their own attachments.
 */
const monthsQuery = (mailboxId: string, access: MailboxAccess, range: MonthRange) => {
  if (access.scope !== "mailbox") {
    const scope = scopedFiles(mailboxId, access);
    const bucket = range.step === "year" ? sql`date_trunc('year', f.month)::date` : sql`f.month`;
    return sql<{ year: number; month: number }[]>`
      ${scope.with}
      SELECT extract(year FROM picked.month)::int AS year, extract(month FROM picked.month)::int AS month
      FROM (
        SELECT DISTINCT ${bucket} AS month
        FROM ${scope.from}
        WHERE f.month >= ${range.from}::date AND f.month < ${range.before}::date AND ${shown()}
      ) picked
      ORDER BY picked.month DESC
      LIMIT ${range.limit + 1}
    `;
  }
  const below = range.step === "year" ? sql`date_trunc('year', found.month)::date` : sql`found.month`;
  return sql<{ year: number; month: number }[]>`
    WITH RECURSIVE found AS (
      (
        SELECT f.month, 1 AS depth
        FROM mail.attachment_files f
        WHERE f.mailbox_id = ${mailboxId}::uuid AND f.month >= ${range.from}::date AND f.month < ${range.before}::date
          AND ${shown()}
        ORDER BY f.month DESC
        LIMIT 1
      )
      UNION ALL
      SELECT (
        SELECT f.month
        FROM mail.attachment_files f
        WHERE f.mailbox_id = ${mailboxId}::uuid AND f.month >= ${range.from}::date AND f.month < ${below}
          AND ${shown()}
        ORDER BY f.month DESC
        LIMIT 1
      ), found.depth + 1
      FROM found
      WHERE found.month IS NOT NULL AND found.depth <= ${range.limit}
    )
    SELECT extract(year FROM month)::int AS year, extract(month FROM month)::int AS month
    FROM found
    WHERE month IS NOT NULL
    ORDER BY found.month DESC
  `;
};

const monthsWithFiles = async (mailboxId: string, access: MailboxAccess, range: MonthRange) => await monthsQuery(mailboxId, access, range);

type Messages = ReturnType<typeof mailCapabilityMessages>;

const listMonths = async (
  mailboxId: string,
  folder: Extract<Folder, { level: "year" }>,
  access: MailboxAccess,
  input: AttachmentFileListInput,
  query: string | null,
  t: Messages,
): Promise<Result<FileProviderListData>> => {
  const cursor = readCursor(MonthCursor, input.cursor);
  if (!cursor.ok) return cursor;
  const year = String(folder.year).padStart(4, "0");
  const before = cursor.data ? `${year}-${pad(cursor.data.month)}-01` : `${String(folder.year + 1).padStart(4, "0")}-01-01`;
  const rows = await monthsWithFiles(mailboxId, access, { from: `${year}-01-01`, before, step: "month", limit: input.limit });
  const listed = rows.slice(0, input.limit);
  const last = listed.at(-1);
  return ok(
    page(
      listed
        .map((row) => ({
          kind: "folder" as const,
          id: monthId(folder.mailbox, folder.year, row.month),
          name: t.attachmentMonth({ month: row.month }),
        }))
        .filter((entry) => query === null || entry.name.toLowerCase().includes(query.toLowerCase())),
      rows.length > input.limit && last ? JSON.stringify({ month: last.month }) : null,
    ),
  );
};

/** A sender as people read it, `Name (address)` or the address: the name of their folder and the line of their files. */
const senderLabel = (row: { sender_email: string; sender_name: string | null }, t: Messages) =>
  providerName(
    row.sender_email === "" ? null : row.sender_name ? `${row.sender_name} (${row.sender_email})` : row.sender_email,
    t.unknownSender,
  );

const listSenders = async (
  mailboxId: string,
  folder: Extract<Folder, { level: "month" }>,
  access: MailboxAccess,
  input: AttachmentFileListInput,
  query: string | null,
  t: Messages,
): Promise<Result<FileProviderListData>> => {
  const cursor = readCursor(SenderCursor, input.cursor);
  if (!cursor.ok) return cursor;
  const after = cursor.data?.sender ?? null;
  const rows = await sendersQuery(mailboxId, access, { year: folder.year, month: folder.month, after, query, limit: input.limit });
  const listed = rows.slice(0, input.limit);
  const last = listed.at(-1);
  return ok(
    page(
      listed.map((row) => ({
        kind: "folder" as const,
        id: senderId(folder.mailbox, folder.year, folder.month, row.sender_email),
        name: senderLabel(row, t),
        updatedAt: iso(row.latest),
      })),
      rows.length > input.limit && last ? JSON.stringify({ sender: last.sender_email }) : null,
    ),
  );
};

const listFiles = async (
  mailboxId: string,
  folder: Extract<Folder, { level: "sender" }>,
  access: MailboxAccess,
  input: AttachmentFileListInput,
  query: string | null,
  t: Messages,
): Promise<Result<FileProviderListData>> => {
  const cursor = readCursor(FileCursor, input.cursor);
  if (!cursor.ok) return cursor;
  const rows = await filesQuery(mailboxId, access, {
    year: folder.year,
    month: folder.month,
    sender: folder.sender,
    query,
    cursor: cursor.data,
    limit: input.limit,
  });
  return ok(filesPage(rows, input.limit, t));
};

type FileRow = {
  attachment_id: string;
  short_id: string;
  message_short_id: string;
  mailbox_short_id: string;
  filename: string | null;
  size_bytes: string | number;
  content_type: string;
  internal_date: Date;
  sender_email: string;
  sender_name: string | null;
  position: string;
};

const fileColumns = () => sql`
  f.attachment_id, a.short_id, message.short_id AS message_short_id, mailbox.short_id AS mailbox_short_id,
  f.filename, f.size_bytes, f.content_type, f.internal_date, f.sender_email, f.sender_name,
  -- Microseconds, so the cursor never falls between two rows of one millisecond.
  to_char(f.internal_date AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS position
`;
const fileJoins = () => sql`
  JOIN mail.attachments a ON a.id = f.attachment_id
  JOIN mail.message_contents message ON message.id = f.message_id
  JOIN mail.mailboxes mailbox ON mailbox.id = f.mailbox_id
`;

/** A page of files with their sender and, where the thumbnail route answers with a picture, its address. */
const filesPage = (rows: readonly FileRow[], limit: number, t: Messages): FileProviderListData => {
  const listed = rows.slice(0, limit);
  const last = listed.at(-1);
  return page(
    listed.map((row): FileProviderEntry & FileProviderEntryPreview => {
      const type = mediaType(row.content_type);
      const size = Number(row.size_bytes);
      return {
        kind: "file",
        id: row.short_id,
        name: providerName(row.filename, t.unnamedAttachment),
        size,
        ...(type ? { mediaType: type } : {}),
        updatedAt: iso(row.internal_date),
        ...(attachmentPreviewKind(row.content_type, size) === "image"
          ? {
              thumbnailHref: `/api/mail/mailboxes/${row.mailbox_short_id}/messages/${row.message_short_id}/attachments/${row.short_id}/thumbnail`,
            }
          : {}),
        detail: senderLabel(row, t),
      };
    }),
    rows.length > limit && last ? JSON.stringify({ at: last.position, id: last.attachment_id }) : null,
  );
};

type SenderPage = { year: number; month: number; after: string | null; query: string | null; limit: number };

/** One month's senders in address order, with their newest display name: one group over that month's rows. */
const sendersQuery = (mailboxId: string, access: MailboxAccess, at: SenderPage) => {
  const scope = scopedFiles(mailboxId, access);
  return sql<{ sender_email: string; sender_name: string | null; latest: Date }[]>`
    ${scope.with}
    SELECT f.sender_email,
      (array_agg(f.sender_name ORDER BY f.internal_date DESC) FILTER (WHERE f.sender_name IS NOT NULL))[1] AS sender_name,
      max(f.internal_date) AS latest
    FROM ${scope.from}
    WHERE ${scope.mailbox}
      AND f.month = make_date(${at.year}::int, ${at.month}::int, 1)
      AND (${at.after}::text IS NULL OR f.sender_email > ${at.after}::text)
      AND (${at.query}::text IS NULL OR ${contains(sql`f.sender_email`, at.query)} OR ${contains(sql`COALESCE(f.sender_name, '')`, at.query)})
      AND ${shown()}
    GROUP BY f.sender_email
    ORDER BY f.sender_email
    LIMIT ${at.limit + 1}
  `;
};

type FilePage = {
  year: number;
  month: number;
  sender: { email: string } | { hash: string };
  query: string | null;
  cursor: { at: string; id: string } | null;
  limit: number;
};

/** One sender's files of a month, newest first, by keyset; a hashed sender is compared within the month. */
const filesQuery = (mailboxId: string, access: MailboxAccess, at: FilePage) => {
  const scope = scopedFiles(mailboxId, access);
  const sender =
    "hash" in at.sender
      ? sql`encode(sha256(convert_to(f.sender_email, 'UTF8')), 'hex') = ${at.sender.hash}`
      : sql`f.sender_email = ${at.sender.email}`;
  return sql<FileRow[]>`
    ${scope.with}
    SELECT ${fileColumns()}
    FROM ${scope.from}
    ${fileJoins()}
    WHERE ${scope.mailbox}
      AND f.month = make_date(${at.year}::int, ${at.month}::int, 1)
      AND ${sender}
      AND ${afterCursor(at)}
      AND ${listedFile(at)}
    ${newestFirst(at.limit)}
  `;
};

type FilePlace = { query: string | null; cursor: z.output<typeof FileCursor> | null; limit: number };
const afterCursor = (at: FilePlace) =>
  at.cursor ? sql`(f.internal_date, f.attachment_id) < (${at.cursor.at}::timestamptz, ${at.cursor.id}::uuid)` : sql`true`;
/** What a page shows of its rows: the name filter, what the reader may see, and what the source shows at all. */
const listedFile = (at: FilePlace, visible = sql`true`) =>
  sql`${contains(sql`COALESCE(f.filename, '')`, at.query)} AND ${visible} AND ${shown()}`;
const newestFirst = (limit: number) => sql`ORDER BY f.internal_date DESC, f.attachment_id DESC LIMIT ${limit + 1}`;
/**
 * The newest first, for a query around it that stops when its page is full. The limit cuts nothing off. PostgreSQL
 * cannot see its value while it plans, so it expects to read a few rows and takes an index in this order instead of
 * sorting them all; it also keeps the conditions of the outer query out of here.
 */
const newestFirstAsRead = () => sql`ORDER BY f.internal_date DESC, f.attachment_id DESC LIMIT (SELECT 9223372036854775807)`;

/** The files of whole mailboxes; PostgreSQL merges them in the order of `attachment_files_newest_idx`. */
const newestOf = (mailboxIds: readonly string[], after: SqlFragment) =>
  mailboxIds.map(
    (mailboxId) =>
      sql`(SELECT f.* FROM mail.attachment_files f WHERE f.mailbox_id = ${mailboxId}::uuid AND ${after} ${newestFirstAsRead()})`,
  );
const together = (arms: readonly SqlFragment[]) => sql`SELECT f.* FROM (${arms.reduce((all, arm) => sql`${all} UNION ALL ${arm}`)}) f`;

/**
 * `messageVisibleTo()` for one row `f`. The rule as such reads all of the reader's assignments at once; asked for a
 * single message, PostgreSQL looks up its conversation instead, so a check costs the same however many there are.
 */
const fileVisibleTo = (access: MailboxAccess) => sql`EXISTS (
  SELECT 1 FROM (SELECT f.message_id OFFSET 0) message(id) WHERE ${messageVisibleTo(access, sql`message.id`)}
)`;

/**
 * The page from `files`, checked one by one until it is full, because `shown()` asks for every file. The scalar `SELECT`
 * keeps it a check of one file: as a plain condition, PostgreSQL would first read the placements of all mail into a hash.
 */
const pageOf = (files: SqlFragment, at: FilePlace, visible?: SqlFragment) => sql`
  SELECT f.* FROM (${files}) f WHERE (SELECT ${listedFile(at, visible)}) ${newestFirst(at.limit)}
`;

/**
 * The newest files of several mailboxes, by keyset.
 *
 * With assigned conversations, a page has two ways to its files. `near` looks through the newest files of all these
 * mailboxes and leaves out what is not the reader's. This fills the page for a reader with many conversations. Only
 * where it does not, `far` reads the reader's conversations, all of them, and goes on where `near` ended, so no file is
 * checked twice. A look at a file costs about as much as reading a conversation. With one file for every two
 * conversations, `near` therefore adds at most about half to the time of a page that needs both.
 */
const allFilesQuery = (readable: ReadonlyMap<string, MailboxAccess>, at: FilePlace) => {
  const mailboxes = [...readable.keys()];
  const assigned = [...readable.values()].find((access) => access.scope === "assigned");
  const newest = () => together(newestOf(mailboxes, afterCursor(at)));
  if (!assigned)
    return sql<FileRow[]>`
      SELECT ${fileColumns()} FROM (${pageOf(sql`${newest()} ${newestFirstAsRead()}`, at)}) f ${fileJoins()} ${newestFirst(at.limit)}
    `;
  const whole = mailboxes.filter((mailboxId) => readable.get(mailboxId)?.scope === "mailbox");
  const restricted = mailboxes.filter((mailboxId) => !whole.includes(mailboxId));
  const visible = sql`(f.mailbox_id = ANY(${toPgUuidArray(whole)}::uuid[]) OR ${fileVisibleTo(assigned)})`;
  const afterNear = sql`(f.internal_date, f.attachment_id) < ((SELECT internal_date FROM near_end), (SELECT attachment_id FROM near_end))`;
  // Only the places are sorted. `OFFSET 0` lets PostgreSQL read a row when the page comes to it, not all of them before.
  const ownFiles = sql`(
    SELECT f.* FROM (SELECT * FROM own f ${newestFirstAsRead()}) place
    JOIN LATERAL (SELECT * FROM mail.attachment_files stored WHERE stored.attachment_id = place.attachment_id OFFSET 0) f
      ON f.internal_date = place.internal_date AND f.attachment_id = place.attachment_id
    ${newestFirstAsRead()}
  )`;
  return sql<FileRow[]>`
    WITH look AS MATERIALIZED (
      SELECT count(*) / 2 AS files FROM mail.conversation_assignees assignee
      WHERE assignee.principal_id = ${assigned.userId ?? assigned.serviceAccountId}::uuid
    ), near AS MATERIALIZED (
      ${pageOf(sql`${newest()} ORDER BY f.internal_date DESC, f.attachment_id DESC LIMIT (SELECT files + 1 FROM look)`, at, visible)}
    ), near_end AS MATERIALIZED (
      -- The last file \`near\` looked at, and nothing when its page is full or no file is left.
      SELECT f.internal_date, f.attachment_id FROM (${newest()}) f
      WHERE (SELECT count(*) FROM near) <= ${at.limit}
      ORDER BY f.internal_date DESC, f.attachment_id DESC LIMIT 1 OFFSET (SELECT files FROM look)
    ), own AS MATERIALIZED (
      SELECT f.internal_date, f.attachment_id ${assignedFiles(restricted, assigned)} AND EXISTS (SELECT 1 FROM near_end) AND ${afterNear}
    ), far AS MATERIALIZED (
      ${pageOf(sql`${together([...newestOf(whole, afterNear), ownFiles])} ${newestFirstAsRead()}`, at)}
    )
    SELECT ${fileColumns()} FROM (SELECT * FROM near UNION ALL SELECT * FROM far) f ${fileJoins()} ${newestFirst(at.limit)}
  `;
};

/** The folder queries, unexecuted, so tests can read their plans. */
export const attachmentFileQueries = { months: monthsQuery, senders: sendersQuery, files: filesQuery, all: allFilesQuery };
