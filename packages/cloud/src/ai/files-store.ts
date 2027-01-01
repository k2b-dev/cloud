import type { SQL } from "bun";
import { bindView } from "../blocks/bind";
import { blocksSummary } from "../blocks/text";
import { sql } from "../runtime/clients";
import { stripImageMetadata } from "../services/image-metadata";
import { AiFileVersionConflict, AiFileWriteError, aiFileContentVersion } from "./file-content-version";
import { isAiImage } from "./file-media-type";
import { checkGustavView, gustavViewHeading } from "./gustav-views";
import { AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT, AI_FILES_MAX_FILE_BYTES_DEFAULT } from "./limits";
import {
  CLOUD_AI_VIEW_MAX_BYTES,
  CLOUD_AI_VIEW_SUFFIX,
  type CloudAiViewSummary,
  checkCloudAiView,
  cloudAiViewSummary,
  isAiViewPath,
} from "./view-block";

export { guessAiMediaType } from "./file-media-type";

/** Per-file and per-conversation caps — read once per operation from settings by the caller layer if needed. */
export { AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT, AI_FILES_MAX_FILE_BYTES_DEFAULT };

export type AiFileStat = {
  path: string;
  size: number;
  mediaType: string;
  origin: "user" | "assistant";
  /** Present only for recordings made through prompt dictation. */
  dictationRecordedAt?: string;
  updatedAt: string;
  version: number;
};

type FileRow = {
  path: string;
  size: number;
  media_type: string;
  origin: "user" | "assistant";
  dictation_recorded_at?: Date | string | null;
  updated_at: Date | string;
  version: number | string;
};

type FileContentRow = FileRow & { bytes: Uint8Array };
export type AiFileContent = AiFileStat & { bytes: Uint8Array };

/** `LIKE` pattern for every path below a folder; the folder name itself matches literally. */
const pathsBelow = (folder: string): string => `${folder.endsWith("/") ? folder : `${folder}/`}`.replace(/[\\%_]/gu, "\\$&") + "%";

/** Working files of a conversation live below this folder; the assistant keeps intermediate steps there. */
export const AI_WORKING_FILES_FOLDER = "/temp/";
export const isAiWorkingFilePath = (path: string): boolean => path.startsWith(AI_WORKING_FILES_FOLDER);

const iso = (value: Date | string): string => (value instanceof Date ? value.toISOString() : new Date(value).toISOString());

const toStat = (row: FileRow): AiFileStat => ({
  path: row.path,
  size: Number(row.size),
  mediaType: row.media_type,
  origin: row.origin,
  ...(row.dictation_recorded_at ? { dictationRecordedAt: iso(row.dictation_recorded_at) } : {}),
  updatedAt: iso(row.updated_at),
  version: Number(row.version),
});
const toContent = (row: FileContentRow): AiFileContent => ({ ...toStat(row), bytes: row.bytes });

const numberedAiFilePath = (path: string, number: number): string => {
  if (number === 1) return path;
  const slash = path.lastIndexOf("/");
  const directory = path.slice(0, slash + 1);
  const name = path.slice(slash + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${directory}${name.slice(0, dot)}-${number}${name.slice(dot)}` : `${directory}${name}-${number}`;
};

export const createUniqueAiFileInTransaction = async (
  tx: SQL,
  input: {
    conversationId: string;
    path: string;
    bytes: Uint8Array;
    mediaType?: string;
    origin: "user" | "assistant";
    dictationRecordedAt?: string;
    maxFileBytes?: number;
    maxConversationBytes?: number;
  },
): Promise<AiFileStat> => {
  const maxFile = input.maxFileBytes ?? AI_FILES_MAX_FILE_BYTES_DEFAULT;
  const maxConversation = input.maxConversationBytes ?? AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT;
  if (input.bytes.byteLength > maxFile) {
    throw new AiFileWriteError("STORAGE_FULL", `File exceeds the per-file limit of ${Math.floor(maxFile / (1024 * 1024))} MB.`);
  }

  const bytes = isAiImage(input.path, input.mediaType ?? "application/octet-stream") ? stripImageMetadata(input.bytes) : input.bytes;

  await tx`SELECT id FROM ai.conversations WHERE id = ${input.conversationId} FOR UPDATE`;
  await assertAiConversationStorage(tx, input.conversationId, bytes.byteLength, maxConversation);
  const [path] = await freeAiFilePaths(tx, input.conversationId, [input.path]);
  const [row] = await tx<FileRow[]>`
      INSERT INTO ai.files (conversation_id, path, bytes, media_type, size, origin, dictation_recorded_at, updated_at)
      VALUES (${input.conversationId}, ${path!}, ${bytes}, ${input.mediaType ?? "application/octet-stream"}, ${bytes.byteLength}, ${input.origin}, ${input.dictationRecordedAt ?? null}, now())
      RETURNING path, size, media_type, origin, dictation_recorded_at, updated_at, version
    `;
  return toStat(row!);
};

/**
 * A path for each wanted one that no file of the chat has, and none of the others here: the path itself, or with the next
 * free number. A path that a draft or a waiting message names is taken too, also after its file was deleted: otherwise
 * that message would go out with another file than the one that the person chose. The caller locked the chat, as every
 * writer does.
 */
export const freeAiFilePaths = async (tx: SQL, conversationId: string, wanted: readonly string[]): Promise<string[]> => {
  const rows = await tx<{ path: string }[]>`SELECT path FROM ai.files WHERE conversation_id = ${conversationId}
    UNION SELECT waiting.path FROM ai.queued_message_files waiting JOIN ai.queued_messages message ON message.id = waiting.message_id
      WHERE message.conversation_id = ${conversationId}
    UNION SELECT part->>'path' FROM ai.message_drafts draft, jsonb_array_elements(draft.content) part
      WHERE draft.conversation_id = ${conversationId} AND part->>'type' = 'file'`;
  const taken = new Set(rows.map((row) => row.path.normalize("NFC")));
  return wanted.map((path) => {
    let number = 1;
    while (taken.has(numberedAiFilePath(path, number).normalize("NFC"))) number++;
    const free = numberedAiFilePath(path, number);
    taken.add(free.normalize("NFC"));
    return free;
  });
};

/** How many bytes are missing for `bytes` more in this chat; nothing is missing at 0 or less. The caller locked the chat. */
export const missingAiConversationStorage = async (
  tx: SQL,
  conversationId: string,
  bytes: number,
  max = AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT,
): Promise<number> => (await aiConversationStoredBytes(tx, conversationId)) + bytes - max;

/** Throws when `bytes` more do not fit into the chat. The caller locked the chat. */
export const assertAiConversationStorage = async (
  tx: SQL,
  conversationId: string,
  bytes: number,
  max = AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT,
): Promise<void> => {
  if ((await missingAiConversationStorage(tx, conversationId, bytes, max)) > 0)
    throw new AiFileWriteError("STORAGE_FULL", `Conversation storage limit of ${Math.floor(max / (1024 * 1024))} MB exceeded.`);
};

const createUniqueAiFile = (input: Parameters<typeof createUniqueAiFileInTransaction>[1]) =>
  sql.begin((tx) => createUniqueAiFileInTransaction(tx, input));

/** What everybody who may read the chat sees of its storage: its files and its recordings. */
const aiConversationFileBytes = async (db: SQL, conversationId: string, excludingPath: string | null = null): Promise<number> => {
  const [row] = await db<{ total: number | string }[]>`
    SELECT (SELECT COALESCE(SUM(size), 0) FROM ai.files
      WHERE conversation_id = ${conversationId} AND (${excludingPath}::text IS NULL OR path <> ${excludingPath}))
      + (SELECT COALESCE(SUM(octet_length(source_bytes)), 0) FROM ai.dictations WHERE conversation_id = ${conversationId}) AS total
  `;
  return Number(row?.total ?? 0);
};

/**
 * What the storage limit of a chat counts: its files, its recordings, the files of drafts, and those that only a waiting
 * message has. Such a file counts once on its whole way from the draft into the chat. A waiting message also holds copies of
 * files in the chat; one of these counts by itself only once the file in the chat changed or is gone, and then once for all
 * messages. Every file mutation holds the conversation row lock before it asks.
 */
const aiConversationStoredBytes = async (db: SQL, conversationId: string, excludingPath: string | null = null): Promise<number> => {
  const [row] = await db<{ total: number | string }[]>`
    SELECT (SELECT COALESCE(SUM(size), 0) FROM ai.message_draft_files WHERE conversation_id = ${conversationId})
      + (SELECT COALESCE(SUM(size), 0) FROM (
          SELECT DISTINCT waiting.path, waiting.version, waiting.size FROM ai.queued_message_files waiting
          JOIN ai.queued_messages message ON message.id = waiting.message_id
          WHERE message.conversation_id = ${conversationId} AND NOT EXISTS (SELECT 1 FROM ai.files file
            WHERE file.conversation_id = message.conversation_id AND file.path = waiting.path AND file.version = waiting.version
              AND (${excludingPath}::text IS NULL OR file.path <> ${excludingPath}))
        ) alone) AS total
  `;
  return Number(row?.total ?? 0) + (await aiConversationFileBytes(db, conversationId, excludingPath));
};

/**
 * Normalize a VFS path: absolute, no `.`/`..` segments, no trailing slash, and
 * Unicode NFC so canonically equivalent names (macOS uploads decompose umlauts)
 * address one stored file.
 */
export const normalizeAiFilePath = (path: string): string | null => {
  if (!path.startsWith("/")) return null;
  const segments: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") return null;
    if (part.includes("\0")) return null;
    if (/[\r\n"<>]/u.test(part)) return null;
    segments.push(part.normalize("NFC"));
  }
  if (segments.length === 0) return null;
  return `/${segments.join("/")}`;
};

const escapeNonAscii = (value: string): string => value.replace(/[^\x20-\x7e]/gu, (char) => `\\u{${char.codePointAt(0)!.toString(16)}}`);

/**
 * Stored files are NFC after migration; rows keep another form only when a
 * normalized twin exists. Lookups take the exact stored path first, then the
 * single canonically equivalent row, and refuse to guess between several.
 */
export const pickStoredAiFilePath = (rows: { path: string }[], path: string): string => {
  if (rows.length === 0 || rows.some((row) => row.path === path)) return path;
  if (rows.length === 1) return rows[0]!.path;
  throw new Error(
    `Ambiguous file path ${escapeNonAscii(path)}: several stored files only differ in Unicode form (${rows
      .map((row) => escapeNonAscii(row.path))
      .join(", ")}). Rename or delete one of them first.`,
  );
};

const storedAiFilePath = async (db: SQL, conversationId: string, path: string): Promise<string> => {
  const rows = await db<{ path: string }[]>`
    SELECT path FROM ai.files
    WHERE conversation_id = ${conversationId} AND (path = ${path} OR normalize(path, NFC) = ${path.normalize("NFC")})
    ORDER BY path = ${path} DESC LIMIT 3
  `;
  return pickStoredAiFilePath(rows, path);
};

const storedAiTurnFilePath = async (db: SQL, turnId: string, path: string): Promise<string> => {
  const rows = await db<{ path: string }[]>`
    SELECT path FROM ai.turn_files
    WHERE turn_id = ${turnId}::uuid AND (path = ${path} OR normalize(path, NFC) = ${path.normalize("NFC")})
    ORDER BY path = ${path} DESC LIMIT 3
  `;
  return pickStoredAiFilePath(rows, path);
};

export const decodeAiFileContent = (content: string, encoding: "utf8" | "base64"): Uint8Array => {
  if (encoding === "utf8") return new TextEncoder().encode(content);
  if (content.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(content)) throw new Error("Invalid base64 file content.");
  const bytes = Buffer.from(content, "base64");
  if (bytes.toString("base64") !== content) throw new Error("Invalid base64 file content.");
  return new Uint8Array(bytes);
};

/**
 * Conversation-scoped file storage backing Assistant file tools. Every
 * operation goes straight to Postgres — no rehydration, horizontal-safe,
 * crash-safe. Reads support byte slices (bytea STORAGE EXTERNAL) so big
 * files never load fully.
 */
export const aiFileStore = {
  /** Stable output for one tool call; retries cannot overwrite an edited or foreign file. */
  async createToolArtifact(input: {
    conversationId: string;
    path: string;
    bytes: Uint8Array;
    producerCallKey: string;
    mediaType: string;
  }): Promise<AiFileStat> {
    const bytes = isAiImage(input.path, input.mediaType) ? stripImageMetadata(input.bytes) : input.bytes;
    if (bytes.byteLength > AI_FILES_MAX_FILE_BYTES_DEFAULT)
      throw new AiFileWriteError("STORAGE_FULL", "File exceeds the destination file limit; nothing was written.");
    if (!normalizeAiFilePath(input.path)) {
      throw new Error("Invalid tool artifact path or file size.");
    }
    return sql.begin(async (tx) => {
      await tx`SELECT id FROM ai.conversations WHERE id = ${input.conversationId} FOR UPDATE`;
      const path = await storedAiFilePath(tx, input.conversationId, input.path);
      const existing = await tx<(FileContentRow & { producer_call_key: string | null })[]>`
        SELECT path, bytes, size, media_type, origin, dictation_recorded_at, updated_at, version, producer_call_key
        FROM ai.files WHERE conversation_id = ${input.conversationId} AND path = ${path}
      `;
      const row = existing[0];
      if (row) {
        if (
          row.origin === "assistant" &&
          Number(row.version) === 1 &&
          row.producer_call_key === input.producerCallKey &&
          row.media_type === input.mediaType &&
          Buffer.from(row.bytes).equals(Buffer.from(bytes))
        )
          return toStat(row);
        throw new AiFileWriteError("CONFLICT", "Destination file already exists. Choose another path; nothing was written.");
      }
      const total = await aiConversationStoredBytes(tx, input.conversationId);
      if (total + bytes.byteLength > AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT) {
        throw new AiFileWriteError("STORAGE_FULL", "Conversation storage limit exceeded.");
      }
      const rows = await tx<FileRow[]>`
        INSERT INTO ai.files (conversation_id, path, bytes, media_type, size, origin, producer_call_key)
        VALUES (${input.conversationId}, ${path}, ${bytes}, ${input.mediaType}, ${bytes.byteLength}, 'assistant', ${input.producerCallKey})
        RETURNING path, size, media_type, origin, dictation_recorded_at, updated_at, version
      `;
      return toStat(rows[0]!);
    });
  },
  async createUserUpload(input: {
    conversationId: string;
    path: string;
    bytes: Uint8Array;
    mediaType?: string;
    maxFileBytes?: number;
    maxConversationBytes?: number;
  }): Promise<AiFileStat> {
    return createUniqueAiFile({ ...input, origin: "user" });
  },

  async createAssistantFile(input: {
    conversationId: string;
    path: string;
    bytes: Uint8Array;
    mediaType?: string;
    maxFileBytes?: number;
    maxConversationBytes?: number;
  }): Promise<AiFileStat> {
    return createUniqueAiFile({ ...input, origin: "assistant" });
  },

  async list(input: { conversationId: string; prefix?: string; after?: string; limit?: number }): Promise<AiFileStat[]> {
    if (input.limit !== undefined && (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 1000))
      throw new Error("Invalid file page limit");
    const prefix = input.prefix ?? "/";
    const pattern = pathsBelow(prefix);
    const rows = await sql<FileRow[]>`
      SELECT path, size, media_type, origin, dictation_recorded_at, updated_at, version
      FROM ai.files
      WHERE conversation_id = ${input.conversationId}
        AND (path LIKE ${pattern} OR path = ${prefix}) AND path > ${input.after ?? ""}
      ORDER BY CASE WHEN ${input.limit === undefined} THEN updated_at END DESC, path ASC LIMIT ${input.limit ?? null}
    `;
    return rows.map(toStat);
  },

  async stat(input: { conversationId: string; path: string }): Promise<AiFileStat | null> {
    const path = await storedAiFilePath(sql, input.conversationId, input.path);
    const rows = await sql<FileRow[]>`
      SELECT path, size, media_type, origin, dictation_recorded_at, updated_at, version
      FROM ai.files
      WHERE conversation_id = ${input.conversationId} AND path = ${path}
    `;
    return rows[0] ? toStat(rows[0]) : null;
  },

  async read(input: { conversationId: string; path: string; version?: number; maxBytes?: number }): Promise<AiFileContent | null> {
    const path = await storedAiFilePath(sql, input.conversationId, input.path);
    const rows = await sql<FileContentRow[]>`
      SELECT path, bytes, size, media_type, origin, dictation_recorded_at, updated_at, version
      FROM ai.files
      WHERE conversation_id = ${input.conversationId} AND path = ${path}
        AND (${input.version ?? null}::bigint IS NULL OR version = ${input.version ?? null}::bigint)
        AND (${input.maxBytes ?? null}::bigint IS NULL OR size <= ${input.maxBytes ?? null}::bigint)
    `;
    return rows[0] ? toContent(rows[0]) : null;
  },

  async readTurnFile(input: { turnId: string; path: string }): Promise<AiFileContent | null> {
    const path = await storedAiTurnFilePath(sql, input.turnId, input.path);
    const rows = await sql<FileContentRow[]>`
      SELECT path, bytes, size, media_type, origin, dictation_recorded_at, updated_at, version
      FROM ai.turn_files
      WHERE turn_id = ${input.turnId}::uuid AND path = ${path}
    `;
    return rows[0] ? toContent(rows[0]) : null;
  },

  /** Byte slice without loading the whole value (substring on EXTERNAL bytea reads only needed chunks). */
  async readSlice(input: { conversationId: string; path: string; offset: number; length: number }): Promise<Uint8Array | null> {
    const offset = Math.max(0, Math.floor(input.offset));
    const length = Math.max(0, Math.floor(input.length));
    const path = await storedAiFilePath(sql, input.conversationId, input.path);
    const rows = await sql<{ chunk: Uint8Array }[]>`
      SELECT substring(bytes FROM ${offset + 1} FOR ${length}) AS chunk
      FROM ai.files
      WHERE conversation_id = ${input.conversationId} AND path = ${path}
    `;
    if (!rows[0]) return null;
    return new Uint8Array(rows[0].chunk ?? []);
  },

  async readSliceWithStat(input: { conversationId: string; path: string; offset: number; length: number }): Promise<AiFileContent | null> {
    const offset = Math.max(0, Math.floor(input.offset));
    const length = Math.max(0, Math.floor(input.length));
    const path = await storedAiFilePath(sql, input.conversationId, input.path);
    const rows = await sql<FileContentRow[]>`
      SELECT path, substring(bytes FROM ${offset + 1} FOR ${length}) AS bytes, size, media_type, origin, dictation_recorded_at, updated_at, version
      FROM ai.files
      WHERE conversation_id = ${input.conversationId} AND path = ${path}
    `;
    return rows[0] ? toContent(rows[0]) : null;
  },

  async readTurnSliceWithStat(input: { turnId: string; path: string; offset: number; length: number }): Promise<AiFileContent | null> {
    const offset = Math.max(0, Math.floor(input.offset));
    const length = Math.max(0, Math.floor(input.length));
    const path = await storedAiTurnFilePath(sql, input.turnId, input.path);
    const rows = await sql<FileContentRow[]>`
      SELECT path, substring(bytes FROM ${offset + 1} FOR ${length}) AS bytes, size, media_type, origin, dictation_recorded_at, updated_at, version
      FROM ai.turn_files
      WHERE turn_id = ${input.turnId}::uuid AND path = ${path}
    `;
    return rows[0] ? toContent(rows[0]) : null;
  },

  async readAll(input: { conversationId: string; path: string }): Promise<Uint8Array | null> {
    const path = await storedAiFilePath(sql, input.conversationId, input.path);
    const rows = await sql<{ bytes: Uint8Array }[]>`
      SELECT bytes FROM ai.files
      WHERE conversation_id = ${input.conversationId} AND path = ${path}
    `;
    if (!rows[0]) return null;
    return new Uint8Array(rows[0].bytes ?? []);
  },

  /**
   * Upsert one file. Enforces the per-file and per-conversation caps —
   * here in the store so no command or tool can bypass them.
   */
  async write(input: {
    conversationId: string;
    path: string;
    bytes: Uint8Array;
    mediaType?: string;
    origin?: "user" | "assistant";
    allowUserOverwrite?: boolean;
    expectedVersion?: string | null;
    ownerUserId?: string;
    maxFileBytes?: number;
    maxConversationBytes?: number;
  }): Promise<AiFileStat> {
    const maxFile = input.maxFileBytes ?? AI_FILES_MAX_FILE_BYTES_DEFAULT;
    const maxConversation = input.maxConversationBytes ?? AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT;
    if (input.bytes.byteLength > maxFile) {
      throw new AiFileWriteError("STORAGE_FULL", `File exceeds the per-file limit of ${Math.floor(maxFile / (1024 * 1024))} MB.`);
    }

    const bytes = isAiImage(input.path, input.mediaType ?? "application/octet-stream") ? stripImageMetadata(input.bytes) : input.bytes;

    return sql.begin(async (tx) => {
      const [conversation] = await tx<
        { id: string; created_by_user_id: string; archived_at: Date | null }[]
      >`SELECT id,created_by_user_id,archived_at FROM ai.conversations WHERE id = ${input.conversationId} FOR UPDATE`;
      if (
        input.ownerUserId !== undefined &&
        (!conversation || conversation.created_by_user_id !== input.ownerUserId || conversation.archived_at)
      )
        throw new Error("Conversation access denied");
      const path = await storedAiFilePath(tx, input.conversationId, input.path);
      if (input.expectedVersion !== undefined) {
        const [existing] = await tx<
          FileContentRow[]
        >`SELECT path,size,media_type,origin,updated_at,version,bytes FROM ai.files WHERE conversation_id=${input.conversationId} AND path=${path}`;
        const version = existing
          ? aiFileContentVersion({ ...toContent(existing), id: `${input.conversationId}:${path}:${existing.version}` })
          : null;
        if (version !== input.expectedVersion) throw new AiFileVersionConflict();
      }
      const otherBytes = await aiConversationStoredBytes(tx, input.conversationId, path);
      if (otherBytes + bytes.byteLength > maxConversation) {
        throw new AiFileWriteError(
          "STORAGE_FULL",
          `Conversation storage limit of ${Math.floor(maxConversation / (1024 * 1024))} MB exceeded.`,
        );
      }
      if (input.origin === "user") {
        if (input.allowUserOverwrite) {
          const written = await tx<{ id: string }[]>`
            UPDATE ai.files
            SET dictation_recorded_at = NULL, bytes = ${bytes}, media_type = ${input.mediaType ?? "application/octet-stream"}, size = ${bytes.byteLength}, updated_at = now(), version = version + 1
            WHERE conversation_id = ${input.conversationId} AND path = ${path} AND origin = 'user'
            RETURNING id
          `;
          if (!written[0]) throw new Error(`User-uploaded file does not exist: ${path}.`);
        } else {
          await tx`
            INSERT INTO ai.files (conversation_id, path, bytes, media_type, size, origin, updated_at)
            VALUES (${input.conversationId}, ${path}, ${bytes}, ${input.mediaType ?? "application/octet-stream"}, ${bytes.byteLength}, 'user', now())
          `;
        }
      } else {
        const written = await tx<{ id: string }[]>`
          INSERT INTO ai.files (conversation_id, path, bytes, media_type, size, origin, updated_at)
          VALUES (${input.conversationId}, ${path}, ${bytes}, ${input.mediaType ?? "application/octet-stream"}, ${bytes.byteLength}, 'assistant', now())
          ON CONFLICT (conversation_id, path) DO UPDATE SET
            bytes = EXCLUDED.bytes,
            media_type = EXCLUDED.media_type,
            size = EXCLUDED.size,
            updated_at = now(),
            version = ai.files.version + 1
          WHERE ai.files.origin = 'assistant'
          RETURNING id
        `;
        if (!written[0]) throw new Error(`Cannot overwrite user-uploaded file ${path}.`);
      }
      const [written] = await tx<
        FileRow[]
      >`SELECT path,size,media_type,origin,dictation_recorded_at,updated_at,version FROM ai.files WHERE conversation_id=${input.conversationId} AND path=${path}`;
      return toStat(written!);
    });
  },

  async append(input: {
    conversationId: string;
    path: string;
    bytes: Uint8Array;
    mediaType?: string;
    maxFileBytes?: number;
    maxConversationBytes?: number;
  }): Promise<void> {
    const maxFile = input.maxFileBytes ?? AI_FILES_MAX_FILE_BYTES_DEFAULT;
    const maxConversation = input.maxConversationBytes ?? AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT;
    await sql.begin(async (tx) => {
      await tx`SELECT id FROM ai.conversations WHERE id = ${input.conversationId} FOR UPDATE`;
      const path = await storedAiFilePath(tx, input.conversationId, input.path);
      const current = await tx<{ size: number }[]>`
        SELECT size FROM ai.files
        WHERE conversation_id = ${input.conversationId} AND path = ${path}
      `;
      const nextSize = Number(current[0]?.size ?? 0) + input.bytes.byteLength;
      if (nextSize > maxFile) {
        throw new AiFileWriteError("STORAGE_FULL", `File exceeds the per-file limit of ${Math.floor(maxFile / (1024 * 1024))} MB.`);
      }
      const total = await aiConversationStoredBytes(tx, input.conversationId);
      if (total + input.bytes.byteLength > maxConversation) {
        throw new AiFileWriteError(
          "STORAGE_FULL",
          `Conversation storage limit of ${Math.floor(maxConversation / (1024 * 1024))} MB exceeded.`,
        );
      }
      const appended = await tx<{ id: string }[]>`
        INSERT INTO ai.files (conversation_id, path, bytes, media_type, size, origin, updated_at)
        VALUES (${input.conversationId}, ${path}, ${input.bytes}, ${input.mediaType ?? "application/octet-stream"}, ${input.bytes.byteLength}, 'assistant', now())
        ON CONFLICT (conversation_id, path) DO UPDATE SET
          bytes = ai.files.bytes || EXCLUDED.bytes,
          size = ai.files.size + EXCLUDED.size,
          updated_at = now(),
          version = ai.files.version + 1
        WHERE ai.files.origin = 'assistant'
        RETURNING id
      `;
      if (!appended[0]) throw new Error(`Cannot append to user-uploaded file ${path}.`);
    });
  },

  async remove(input: { conversationId: string; path: string; recursive?: boolean }): Promise<number> {
    return sql.begin(async (tx) => {
      await tx`SELECT id FROM ai.conversations WHERE id = ${input.conversationId} FOR UPDATE`;
      const path = await storedAiFilePath(tx, input.conversationId, input.path);
      const pattern = input.recursive ? pathsBelow(path) : null;
      const rows = await tx<{ id: string }[]>`
        DELETE FROM ai.files
        WHERE conversation_id = ${input.conversationId} AND (path = ${path} OR path LIKE ${pattern})
        RETURNING id
      `;
      // A result is the file it delivered. Once that file is gone, another file at the same path is not that result.
      await tx`
        DELETE FROM ai.conversation_sources
        WHERE conversation_id = ${input.conversationId} AND kind = 'result' AND (source_key = ${path} OR source_key LIKE ${pattern})
      `;
      return rows.length;
    });
  },

  async rename(input: { conversationId: string; from: string; to: string }): Promise<"renamed" | "not_found" | "conflict"> {
    return sql.begin(async (tx) => {
      await tx`SELECT id FROM ai.conversations WHERE id = ${input.conversationId} FOR UPDATE`;
      const from = await storedAiFilePath(tx, input.conversationId, input.from);
      const source = await tx<{ id: string }[]>`
        SELECT id FROM ai.files WHERE conversation_id = ${input.conversationId} AND path = ${from}
      `;
      if (!source[0]) return "not_found" as const;
      const target = await tx<{ id: string }[]>`
        SELECT id FROM ai.files WHERE conversation_id = ${input.conversationId} AND normalize(path, NFC) = ${input.to.normalize("NFC")}
      `;
      if (target[0]) return "conflict" as const;
      await tx`UPDATE ai.files SET path = ${input.to}, updated_at = now(), version = version + 1 WHERE id = ${source[0].id}::uuid`;
      // A delivered result is the file, not its old name. A result row left at the new name belonged to a file that
      // is gone and must not attach to this one; the moved file's own delivery, if any, moves there.
      await tx`
        DELETE FROM ai.conversation_sources
        WHERE conversation_id = ${input.conversationId} AND kind = 'result' AND source_key = ${input.to}
      `;
      // A title that was only the old file name follows the new one; a title the assistant chose stays.
      await tx`
        UPDATE ai.conversation_sources
        SET source_key = ${input.to},
            title = CASE WHEN title = ${from.slice(from.lastIndexOf("/") + 1)} THEN ${input.to.slice(input.to.lastIndexOf("/") + 1)} ELSE title END
        WHERE conversation_id = ${input.conversationId} AND kind = 'result' AND source_key = ${from}
      `;
      return "renamed" as const;
    });
  },

  /** Copy every file into another conversation (fork). */
  async copyToConversation(input: { sourceConversationId: string; targetConversationId: string }): Promise<number> {
    return sql.begin(async (tx) => {
      // Lock in stable order to avoid deadlocks when two chats are forked concurrently.
      await tx`SELECT id FROM ai.conversations WHERE id IN (${input.sourceConversationId}, ${input.targetConversationId}) ORDER BY id FOR UPDATE`;
      const [incoming] = await tx<{ total: number | string }[]>`
        SELECT COALESCE(SUM(source.size), 0) AS total FROM ai.files source
        WHERE source.conversation_id = ${input.sourceConversationId} AND NOT EXISTS (
          SELECT 1 FROM ai.files target WHERE target.conversation_id = ${input.targetConversationId} AND target.path = source.path
        )
      `;
      if (
        (await aiConversationStoredBytes(tx, input.targetConversationId)) + Number(incoming?.total ?? 0) >
        AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT
      ) {
        throw new AiFileWriteError("STORAGE_FULL", "Conversation storage limit exceeded.");
      }
      const rows = await tx<{ id: string }[]>`
        INSERT INTO ai.files (conversation_id, path, bytes, media_type, size, origin, dictation_recorded_at)
        SELECT ${input.targetConversationId}, path, bytes, media_type, size, origin, dictation_recorded_at
        FROM ai.files WHERE conversation_id = ${input.sourceConversationId}
        ON CONFLICT (conversation_id, path) DO NOTHING RETURNING id
      `;
      return rows.length;
    });
  },

  async totalBytes(conversationId: string): Promise<number> {
    return aiConversationFileBytes(sql, conversationId);
  },
};

export type AiConversationWorkingGroup = {
  /** The first folder below `/temp/`; null for files directly in `/temp/`. */
  folder: string | null;
  count: number;
  bytes: number;
  updatedAt: string;
  /** Number of files per media type. */
  mediaTypes: Record<string, number>;
};

export type AiConversationFileOverview = {
  /** Uploads and other files outside `/temp/`, newest first. */
  files: AiFileStat[];
  fileCount: number;
  /** Working files below `/temp/`, one group per first subfolder, most recently changed first. */
  groups: AiConversationWorkingGroup[];
  groupCount: number;
  /** Working files directly in `/temp/`, outside any group folder, newest first. */
  looseWorkingFiles: AiFileStat[];
  workingCount: number;
  workingBytes: number;
  /** Storage the conversation uses against its limit, dictation recordings included. */
  usedBytes: number;
  maxBytes: number;
};

/**
 * A bounded view of a conversation's files for interfaces: files outside the working folder by name, working files
 * as groups with counts. Load the files of a group with `listAiConversationFiles` and its folder as prefix.
 * Authorized services may expose this after resolving the conversation owner.
 */
export const loadAiConversationFileOverview = async (
  conversationId: string,
  limits: { files: number; groups: number; looseWorkingFiles: number } = { files: 500, groups: 200, looseWorkingFiles: 100 },
): Promise<AiConversationFileOverview> => {
  const working = pathsBelow(AI_WORKING_FILES_FOLDER);
  const [files, [counts], groups, looseWorkingFiles, usedBytes] = await Promise.all([
    sql<FileRow[]>`
      SELECT path, size, media_type, origin, dictation_recorded_at, updated_at, version
      FROM ai.files
      WHERE conversation_id = ${conversationId} AND path NOT LIKE ${working}
      ORDER BY updated_at DESC, path ASC
      LIMIT ${limits.files}
    `,
    sql<{ files: number | string; working: number | string; working_bytes: number | string }[]>`
      SELECT count(*) FILTER (WHERE path NOT LIKE ${working}) AS files,
             count(*) FILTER (WHERE path LIKE ${working}) AS working,
             COALESCE(sum(size) FILTER (WHERE path LIKE ${working}), 0) AS working_bytes
      FROM ai.files
      WHERE conversation_id = ${conversationId}
    `,
    sql<
      {
        folder: string | null;
        count: number | string;
        bytes: number | string;
        updated_at: Date | string;
        media_types: Record<string, number | string>;
        group_count: number | string;
      }[]
    >`
      WITH working AS (
        SELECT CASE WHEN path ~ '^/temp/[^/]+/' THEN split_part(path, '/', 3) END AS folder, media_type, size, updated_at
        FROM ai.files
        WHERE conversation_id = ${conversationId} AND path LIKE ${working}
      ),
      by_type AS (
        SELECT folder, media_type, count(*) AS files, sum(size) AS bytes, max(updated_at) AS updated_at
        FROM working
        GROUP BY folder, media_type
      )
      SELECT folder, sum(files) AS count, sum(bytes) AS bytes, max(updated_at) AS updated_at,
             jsonb_object_agg(media_type, files) AS media_types, count(*) OVER () AS group_count
      FROM by_type
      GROUP BY folder
      ORDER BY max(updated_at) DESC, folder ASC NULLS LAST
      LIMIT ${limits.groups}
    `,
    sql<FileRow[]>`
      SELECT path, size, media_type, origin, dictation_recorded_at, updated_at, version
      FROM ai.files
      WHERE conversation_id = ${conversationId} AND path LIKE ${working} AND path !~ '^/temp/[^/]+/'
      ORDER BY updated_at DESC, path ASC
      LIMIT ${limits.looseWorkingFiles}
    `,
    aiConversationFileBytes(sql, conversationId),
  ]);
  return {
    files: files.map(toStat),
    fileCount: Number(counts?.files ?? 0),
    groups: groups.map((group) => ({
      folder: group.folder,
      count: Number(group.count),
      bytes: Number(group.bytes),
      updatedAt: iso(group.updated_at),
      mediaTypes: Object.fromEntries(Object.entries(group.media_types).map(([type, count]) => [type, Number(count)])),
    })),
    groupCount: Number(groups[0]?.group_count ?? 0),
    looseWorkingFiles: looseWorkingFiles.map(toStat),
    workingCount: Number(counts?.working ?? 0),
    workingBytes: Number(counts?.working_bytes ?? 0),
    usedBytes,
    maxBytes: AI_FILES_MAX_CONVERSATION_BYTES_DEFAULT,
  };
};

/** Authorized services may expose this read after resolving the conversation owner. */
export const listAiConversationFiles = (
  conversationId: string,
  prefix?: string,
  page?: { after?: string; limit: number },
): Promise<AiFileStat[]> => aiFileStore.list({ conversationId, prefix, ...page });

/** Authorized metadata-only lookup before issuing a bounded file continuation. */
export async function statAiConversationFile(input: {
  conversationId: string;
  ownerUserId: string;
  path: string;
}): Promise<AiFileStat | null> {
  const { aiConversations } = await import("./store");
  const conversation = await aiConversations.getConversation({ conversationId: input.conversationId, ownerUserId: input.ownerUserId });
  if (!conversation || conversation.archivedAt) return null;
  return aiFileStore.stat(input);
}

/** Authorized byte-preserving read for app-owned artifact importers. */
export async function readAiConversationFile(input: {
  conversationId: string;
  ownerUserId: string;
  path: string;
  version?: number;
  /** Refuse oversized revisions in SQL before loading bytes. */
  maxBytes?: number;
}): Promise<AiFileContent | null> {
  const { aiConversations } = await import("./store");
  const conversation = await aiConversations.getConversation({ conversationId: input.conversationId, ownerUserId: input.ownerUserId });
  if (!conversation || conversation.archivedAt) return null;
  const file = await aiFileStore.read(input);
  return input.version === undefined || file?.version === input.version ? file : null;
}

/** Save one agent-produced file without overwriting an existing or user-edited file. */
export async function createAiConversationArtifact(input: {
  conversationId: string;
  ownerUserId: string;
  path: string;
  bytes: Uint8Array;
  mediaType: string;
  producerCallKey: string;
}): Promise<AiFileStat> {
  const { aiConversations } = await import("./store");
  const conversation = await aiConversations.getConversation({ conversationId: input.conversationId, ownerUserId: input.ownerUserId });
  if (!conversation || conversation.archivedAt) throw new Error("Conversation access denied");
  assertAiModelWritablePath(input.path);
  return aiFileStore.createToolArtifact(input);
}

/** Explicit, revision-checked file replacement for authorized transfer services. */
export async function writeAiConversationFile(input: {
  conversationId: string;
  ownerUserId: string;
  path: string;
  bytes: Uint8Array;
  mediaType: string;
  expectedVersion: string | null;
}): Promise<AiFileStat> {
  if (normalizeAiFilePath(input.path) !== input.path) throw new Error("Invalid file path");
  assertAiModelWritablePath(input.path);
  const current = await aiFileStore.stat(input);
  return aiFileStore.write({ ...input, origin: current?.origin ?? "assistant", allowUserOverwrite: current?.origin === "user" });
}

export function assertAiModelWritablePath(path: string): void {
  if (isAiViewPath(normalizeAiFilePath(path) ?? path))
    throw new Error("The /views folder holds views that code runs create with cloud.view; choose another path.");
}
export class AiViewInvalidError extends Error {
  constructor(readonly issues: string[]) {
    super(`View rejected: ${issues.join("; ")}`);
    this.name = "AiViewInvalidError";
  }
}

/**
 * Run-produced views use the same ownership, budget and retry rules as other chat artifacts. A view is the blocks an
 * app's result uses (`{ version: 1, blocks }`, checked by `checkGustavView`); an explorer keeps its own format until
 * the shared blocks hold one.
 */
export async function createAiConversationView(input: {
  conversationId: string;
  ownerUserId: string;
  turnId: string;
  runId: string;
  index: number;
  view: unknown;
}): Promise<{ path: string } & ({ title?: string; summary: string } | CloudAiViewSummary)> {
  const { aiConversations } = await import("./store");
  const conversation = await aiConversations.getConversation({ conversationId: input.conversationId, ownerUserId: input.ownerUserId });
  if (!conversation || conversation.archivedAt) throw new Error("Conversation access denied");
  const explorer = Reflect.get(Object(input.view), "view") === "explorer";
  const checked = explorer ? checkCloudAiView(input.view) : checkGustavView(input.view);
  if ("issues" in checked) throw new AiViewInvalidError(checked.issues);
  const bytes = new TextEncoder().encode(JSON.stringify(checked.view));
  if (bytes.byteLength > CLOUD_AI_VIEW_MAX_BYTES)
    throw new AiViewInvalidError([`view: At most ${CLOUD_AI_VIEW_MAX_BYTES} bytes are allowed.`]);
  const title = "version" in checked.view ? gustavViewHeading(checked.view).title : checked.view.title;
  const slug =
    (title ?? "")
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48)
      .replace(/-+$/g, "") || "view";
  const key = `${input.turnId}:${input.runId}:${input.index}`;
  const digest = new Bun.CryptoHasher("sha256").update(key).digest("hex").slice(0, 8);
  const path = `/views/${slug}-${digest}${CLOUD_AI_VIEW_SUFFIX}`;
  await aiFileStore.createToolArtifact({
    conversationId: input.conversationId,
    path,
    bytes,
    mediaType: "application/json",
    producerCallKey: `view:${key}`,
  });
  return "version" in checked.view
    ? { path, ...(title ? { title } : {}), summary: blocksSummary(bindView(checked.view, {}).blocks) }
    : { path, ...cloudAiViewSummary(checked.view) };
}
