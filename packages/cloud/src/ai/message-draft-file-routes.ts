import type { SQL } from "bun";
import { type Context, Hono } from "hono";
import { attachmentDisposition } from "../_internal/attachment-disposition";
import { sql } from "../runtime/clients";
import { type AuthContext, auth, err, fail, getLocale, ok, respond, v } from "../server";
import { isInPerson } from "../server/in-person";
import { ImageMetadataError } from "../services/image-metadata";
import { aiChatMessages } from "./chat/messages";
import { aiUploadFileName, normalizeAiUploadMediaType } from "./file-media-type";
import { AI_FILES_MAX_FILE_BYTES_DEFAULT, normalizeAiFilePath } from "./files-store";
import { AiDraftUploadIdSchema } from "./http";
import { AiDraftFileTaken, addDraftFile, deleteDraftFile, listDraftFiles, readDraftFile } from "./message-draft-files";
import { messageDraftMessages } from "./message-draft-messages";
import { chatId, chatParams, messageDraftRefusal, refuse } from "./message-draft-routes";
import { AiMessageDraftError, draftPerson, lockDraftPerson } from "./message-drafts";

const fileParams = chatParams.extend({ fileId: AiDraftUploadIdSchema });

/** The chat and the person whose draft it is. The right to the chat comes first: before it, nobody learns about a file. */
const owner = async (c: Context<AuthContext>, shortId: string) => {
  const authority = auth.getAuthority(c);
  if (!isInPerson(authority)) throw new AiMessageDraftError("only_in_person");
  const conversationId = await chatId(shortId);
  return { authority, conversationId, userId: await draftPerson(authority, conversationId, sql) };
};
/** A chat that was archived since the request began exists for nobody any more. */
const lockChat = async (tx: SQL, conversationId: string) => {
  const [chat] = await tx`SELECT id FROM ai.conversations WHERE id = ${conversationId}::uuid AND archived_at IS NULL FOR UPDATE`;
  if (!chat) throw new AiMessageDraftError("not_found");
};
const fileMissing = (c: Context<AuthContext>) => refuse(c, 404, "draft_file_missing", messageDraftMessages(getLocale(c)).fileMissing);

/**
 * The files that a person attached to the text in the input of a chat, before the message is sent. Only this person gets
 * them, and only when they act themselves: the same rule as for the text. Mounted beside `aiMessageDraftRoutes`.
 */
export const aiMessageDraftFileRoutes = new Hono<AuthContext>()
  .onError((error, c) => {
    const refused = messageDraftRefusal(c, error);
    if (refused) return refused;
    throw error;
  })
  .use("/:conversationId/draft/files/*", async (c, next) => {
    c.header("Cache-Control", "private, no-store");
    await next();
  })
  .get("/:conversationId/draft/files", v("param", chatParams), async (c) =>
    respond(c, ok({ files: await listDraftFiles(await owner(c, c.req.valid("param").conversationId)) })),
  )
  .put("/:conversationId/draft/files/:fileId", v("param", fileParams), async (c) => {
    const { conversationId: shortId, fileId } = c.req.valid("param");
    const { authority, conversationId } = await owner(c, shortId);
    const file = (await c.req.formData().catch(() => null))?.get("file");
    if (!(file instanceof File)) return respond(c, fail(err.badInput("Missing 'file' field")));
    if (file.size > AI_FILES_MAX_FILE_BYTES_DEFAULT)
      return respond(
        c,
        fail(err.badInput(messageDraftMessages(getLocale(c)).fileTooLarge({ megabytes: AI_FILES_MAX_FILE_BYTES_DEFAULT / (1024 * 1024) }))),
      );
    const path = normalizeAiFilePath(`/${aiUploadFileName(file)}`);
    if (!path) return respond(c, fail(err.badInput("Invalid file name")));
    const upload = { id: fileId, name: path.slice(1), mediaType: normalizeAiUploadMediaType(path, file.type), bytes: await file.bytes() };
    try {
      const stored = await sql.begin(async (tx) => {
        await lockChat(tx, conversationId);
        // Once more under the lock: the right or the person may have gone while the file was on its way.
        return addDraftFile(tx, { conversationId, userId: await lockDraftPerson(authority, conversationId, tx) }, upload);
      });
      return respond(c, ok({ file: stored }));
    } catch (error) {
      if (error instanceof ImageMetadataError)
        return respond(c, { ok: false, error: aiChatMessages(getLocale(c)).malformedImage, status: 422, code: error.code });
      if (error instanceof AiDraftFileTaken) return respond(c, fail(err.badInput(error.message)));
      throw error;
    }
  })
  .get("/:conversationId/draft/files/:fileId/content", v("param", fileParams), async (c) => {
    const { conversationId, fileId } = c.req.valid("param");
    const file = await readDraftFile(await owner(c, conversationId), fileId);
    if (!file) return fileMissing(c);
    return c.body(file.bytes as unknown as ArrayBuffer, 200, {
      "Content-Type": file.mediaType || "application/octet-stream",
      "Content-Disposition": attachmentDisposition(file.name),
      "Content-Length": String(file.bytes.byteLength),
      "Cache-Control": "private, no-store",
    });
  })
  .delete("/:conversationId/draft/files/:fileId", v("param", fileParams), async (c) => {
    const { conversationId: shortId, fileId } = c.req.valid("param");
    const { authority, conversationId } = await owner(c, shortId);
    const result = await sql.begin(async (tx) => {
      await lockChat(tx, conversationId);
      return deleteDraftFile(tx, { conversationId, userId: await draftPerson(authority, conversationId, tx) }, fileId);
    });
    if (result === "not_found") return fileMissing(c);
    if (result === "in_use") return refuse(c, 409, "draft_file_in_use", messageDraftMessages(getLocale(c)).fileInUse);
    return respond(c, ok({ deleted: true }));
  });
