import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { attachmentDisposition } from "../_internal/attachment-disposition";
import { sql } from "../runtime/clients";
import { type AuthContext, auth, err, fail, getLocale, ok, respond, v } from "../server";
import { isInPerson } from "../server/in-person";
import { REQUEST_IDLE_TIMEOUT_SECONDS, setRequestTimeout } from "../server/request-timeout";
import { resolveAssistantAudioModel } from "./assistant-models";
import { AI_AUDIO_MAX_BYTES } from "./audio-format";
import { enqueueAiDictation } from "./dictation-runtime";
import { AiDictationConflict, AiDictationListSchema, AiDictationStartSchema, aiDictations, aiRecordings } from "./dictations";
import { AiSaveConversationDraftInputSchema } from "./http";
import { messageDraftMessages } from "./message-draft-messages";
import { chatId, chatParams, messageDraftRefusal, readsDraftSeparately, refuse } from "./message-draft-routes";
import { AiMessageDraftError, draftPerson } from "./message-drafts";
import { personalAiModelPolicy } from "./personal-agent";
import { AI_SHORT_ID_PATTERN } from "./short-id";

const ShortId = z.string().regex(AI_SHORT_ID_PATTERN);
const dictationParams = chatParams.extend({ dictationId: ShortId });
const recordingParams = chatParams.extend({ recordingId: ShortId });

/** How long the answer to a page from before this update waits for the text at most, and how often it looks. */
const FORMER_PAGE_WAIT_SECONDS = 60;
const FORMER_PAGE_LOOKS_EVERY_MS = 1_000;

/** The chat and the person who spoke. The right to the chat comes first: before it, nobody learns about a recording. */
const asking = async (c: Context<AuthContext>, shortId: string) => {
  const authority = auth.getAuthority(c);
  if (!isInPerson(authority)) throw new AiMessageDraftError("only_in_person");
  const conversationId = await chatId(shortId);
  await draftPerson(authority, conversationId, sql);
  return { authority, conversationId };
};
const recordingMissing = (c: Context<AuthContext>) =>
  refuse(c, 404, "recording_missing", messageDraftMessages(getLocale(c)).recordingMissing);

/** What went wrong while a recording was written. */
const failed = (c: Context<AuthContext>, error: unknown, fallback: string) => {
  const refused = messageDraftRefusal(c, error);
  if (refused) return refused;
  if (error instanceof AiDictationConflict) return respond(c, fail(err.conflict(error.message)));
  return respond(c, fail(err.badInput(error instanceof Error ? error.message : fallback)));
};

/**
 * A page that is open since before this update hears about a finished text only on the live channel that programs also
 * hear, and no recording goes there any more. Its answer waits for the text instead. False: it takes longer, and the page
 * offers to ask again.
 */
const textIsThere = async (c: Context<AuthContext>, input: Awaited<ReturnType<typeof asking>>): Promise<boolean> => {
  if (!(await aiDictations.working(input))) return true;
  setRequestTimeout(c, FORMER_PAGE_WAIT_SECONDS + REQUEST_IDLE_TIMEOUT_SECONDS);
  try {
    for (let waited = 0; waited < FORMER_PAGE_WAIT_SECONDS * 1000; waited += FORMER_PAGE_LOOKS_EVERY_MS) {
      await Bun.sleep(FORMER_PAGE_LOOKS_EVERY_MS);
      if (c.req.raw.signal.aborted || !(await aiDictations.working(input))) return true;
    }
    return false;
  } finally {
    setRequestTimeout(c, REQUEST_IDLE_TIMEOUT_SECONDS);
  }
};

/**
 * What a person records in a chat: under `dictations` the way from the sound to the text in their input, and under
 * `recordings` the sounds that they can listen to afterwards. Only this person gets them, and only when they act themselves:
 * the same rule as for the text in the input. Mounted beside `aiMessageDraftRoutes`.
 */
export const aiRecordingRoutes = new Hono<AuthContext>()
  .onError((error, c) => {
    if (error instanceof AiMessageDraftError && error.reason === "only_in_person")
      return refuse(c, 403, "draft_only_in_person", messageDraftMessages(getLocale(c)).recordingOnlyInPerson);
    const refused = messageDraftRefusal(c, error);
    if (refused) return refused;
    throw error;
  })
  .post("/:conversationId/dictations", bodyLimit({ maxSize: AI_AUDIO_MAX_BYTES + 65_536 }), v("param", chatParams), async (c) => {
    const input = await asking(c, c.req.valid("param").conversationId);
    try {
      const form = await c.req.formData();
      const file = form.get("file");
      if (!(file instanceof File)) return respond(c, fail(err.badInput("Attach one audio recording.")));
      const options = AiDictationStartSchema.parse({ operationId: form.get("operationId"), language: form.get("language") ?? undefined });
      const dictation = await aiDictations.start({
        ...input,
        ...options,
        bytes: new Uint8Array(await file.arrayBuffer()),
        resolveModel: () => resolveAssistantAudioModel(c.get("accessSubject"), personalAiModelPolicy.allowedDataBoundaries),
      });
      await enqueueAiDictation(dictation.id).catch(() => undefined); // The DB sweep heals failed delivery.
      return respond(c, ok(dictation));
    } catch (error) {
      return failed(c, error, "Recording upload failed.");
    }
  })
  .post("/:conversationId/dictations/discard", v("param", chatParams), v("json", z.object({ operationId: z.uuid() })), async (c) => {
    const input = await asking(c, c.req.valid("param").conversationId);
    return respond(c, ok(await aiDictations.discardOperation({ ...input, operationId: c.req.valid("json").operationId })));
  })
  .get("/:conversationId/dictations", v("param", chatParams), v("query", AiDictationListSchema), async (c) => {
    c.header("Cache-Control", "private, no-store");
    const input = await asking(c, c.req.valid("param").conversationId);
    if (!readsDraftSeparately(c) && !(await textIsThere(c, input)))
      return respond(c, { ok: false, error: "The text of this recording is not ready yet.", status: 503, code: "dictation_not_ready" });
    return respond(c, ok(await aiDictations.list({ ...input, ...c.req.valid("query") })));
  })
  .get("/:conversationId/dictations/:dictationId", v("param", dictationParams), async (c) => {
    c.header("Cache-Control", "private, no-store");
    const { conversationId, dictationId } = c.req.valid("param");
    const result = await aiDictations.get({ ...(await asking(c, conversationId)), id: dictationId });
    return result ? respond(c, ok(result)) : recordingMissing(c);
  })
  .post(
    "/:conversationId/dictations/:dictationId/apply",
    v("param", dictationParams),
    v("json", AiSaveConversationDraftInputSchema),
    async (c) => {
      const { conversationId, dictationId } = c.req.valid("param");
      const input = await asking(c, conversationId);
      try {
        return respond(c, ok(await aiDictations.apply({ ...input, ...c.req.valid("json"), id: dictationId })));
      } catch (error) {
        return failed(c, error, "Dictation could not be inserted.");
      }
    },
  )
  .post(
    "/:conversationId/dictations/:dictationId/action",
    v("param", dictationParams),
    v("json", z.object({ action: z.enum(["discard", "retry"]) })),
    async (c) => {
      const { conversationId, dictationId } = c.req.valid("param");
      const input = { ...(await asking(c, conversationId)), id: dictationId };
      if (c.req.valid("json").action === "discard") await aiDictations.discard(input);
      else {
        await aiDictations.retry(input);
        await enqueueAiDictation(input.id).catch(() => undefined);
      }
      return respond(c, ok({ success: true }));
    },
  )
  .get("/:conversationId/recordings", v("param", chatParams), async (c) => {
    c.header("Cache-Control", "private, no-store");
    return respond(c, ok({ recordings: await aiRecordings.list(await asking(c, c.req.valid("param").conversationId)) }));
  })
  .get("/:conversationId/recordings/:recordingId/content", v("param", recordingParams), async (c) => {
    const { conversationId, recordingId } = c.req.valid("param");
    const recording = await aiRecordings.read({ ...(await asking(c, conversationId)), id: recordingId });
    if (!recording) return recordingMissing(c);
    return c.body(recording.bytes, 200, {
      "Content-Type": recording.mediaType,
      "Content-Disposition": attachmentDisposition(recording.name),
      "Content-Length": String(recording.bytes.byteLength),
      "Cache-Control": "private, no-store",
    });
  })
  .delete("/:conversationId/recordings/:recordingId", v("param", recordingParams), async (c) => {
    const { conversationId, recordingId } = c.req.valid("param");
    const removed = await aiRecordings.remove({ ...(await asking(c, conversationId)), id: recordingId });
    return removed ? respond(c, ok({ deleted: true })) : recordingMissing(c);
  });
