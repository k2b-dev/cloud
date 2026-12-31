import { basename } from "node:path";
import type { AiConversation, AiDraftContentPart, AiFileStat, AiTurnContentPart } from "@k2b/cloud/ai";
import {
  AI_IMAGE_INPUT_MAX_BYTES,
  AI_TURN_ATTACHMENT_MAX_ITEMS,
  AI_TURN_IMAGE_MAX_TOTAL_BYTES,
  AiLocalClientSchema,
  AiLocalContextSchema,
  guessAiMediaType,
  isAiImageMediaType,
} from "@k2b/cloud/ai/browser";
import { type CloudCliContext, printStructured } from "@k2b/cloud/cli";
import { AiModelRequestSchema } from "@k2b/cloud/shared";
import { z } from "zod";
import type { CapabilityDecision, CodeApproval } from "../chat-code/runtime/capabilities";
import { type LocalFileReview, openReviewedFile, reviewedUpload, reviewLocalFile } from "./local-file";
import { classifyLocalPath } from "./local-paths";
import { AI_API, jsonRequest, printValue, readApi } from "./shared";
import { type AssistantClientTools, type AssistantTurnOutput, type AssistantTurnStreamResult, streamAssistantTurn } from "./stream";

export type ConversationDetail = {
  conversation: AiConversation;
  activeTurn: { turnId: string; status: string } | null;
};

type TurnSubmission = { turn: { id: string; status: string; modelId: string | null } };

export const conversationPath = (conversationId: string, suffix = ""): string =>
  `/conversations/${encodeURIComponent(conversationId)}${suffix}`;

export const readConversationDetail = (ctx: CloudCliContext, conversationId: string, signal?: AbortSignal): Promise<ConversationDetail> =>
  readApi<ConversationDetail>(ctx, conversationPath(conversationId), signal ? { signal } : undefined);

export const validateLocalAttachments = async (paths: readonly string[]): Promise<void> => {
  if (paths.length > AI_TURN_ATTACHMENT_MAX_ITEMS) {
    throw new Error(`At most ${AI_TURN_ATTACHMENT_MAX_ITEMS} attachments can be sent with one message.`);
  }
  let imageBytes = 0;
  for (const path of paths) {
    if (classifyLocalPath(path, { workspace: process.cwd() }).access === "blocked") {
      throw new Error(`Not attached: ${path} is cld's configuration.`);
    }
    const file = Bun.file(path);
    if (!(await file.exists())) throw new Error(`Attachment not found: ${path}`);
    const mediaType = file.type || guessAiMediaType(path);
    if (!isAiImageMediaType(mediaType)) continue;
    if (file.size > AI_IMAGE_INPUT_MAX_BYTES) {
      throw new Error(`Image attachment exceeds the ${AI_IMAGE_INPUT_MAX_BYTES / (1024 * 1024)} MB limit: ${path}`);
    }
    imageBytes += file.size;
  }
  if (imageBytes > AI_TURN_IMAGE_MAX_TOTAL_BYTES) {
    throw new Error(`Image attachments exceed the ${AI_TURN_IMAGE_MAX_TOTAL_BYTES / (1024 * 1024)} MB total limit.`);
  }
};

export const resolveConversation = async (
  ctx: CloudCliContext,
  input: { conversationId?: string; title?: string },
): Promise<AiConversation> => {
  if (input.conversationId) return (await readConversationDetail(ctx, input.conversationId)).conversation;
  const title = input.title ? input.title.trim() : undefined;
  if (title !== undefined && (title.length === 0 || title.length > 120)) {
    throw new Error("Chat titles must have 1 to 120 characters.");
  }
  return readApi<AiConversation>(ctx, "/conversations", jsonRequest("POST", title ? { title } : {}));
};

export const uploadAttachment = async (
  ctx: CloudCliContext,
  conversationId: string,
  localPath: string,
  directory?: string,
  signal?: AbortSignal,
  /** The file the path named when the person attached it; without one, the file it names now. */
  review?: LocalFileReview,
): Promise<Extract<AiTurnContentPart, { type: "attachment" }> & { version: number }> => {
  const checked = review ?? (await reviewLocalFile(localPath));
  if (!checked.identity || checked.identity.directory) throw new Error(`Attachment not found: ${localPath}`);
  const { file, info } = await openReviewedFile(localPath, checked);
  try {
    if (!info.isFile()) throw new Error(`Attachment not found: ${localPath}`);
    const mediaType = Bun.file(localPath).type || guessAiMediaType(localPath);
    const upload = await reviewedUpload(file, basename(localPath), mediaType, signal);
    return await uploadAttachmentFile(ctx, conversationId, upload, directory, signal);
  } finally {
    await file.close();
  }
};

export const uploadAttachmentFile = async (
  ctx: CloudCliContext,
  conversationId: string,
  file: File,
  directory?: string,
  signal?: AbortSignal,
): Promise<Extract<AiTurnContentPart, { type: "attachment" }> & { version: number }> => {
  const form = new FormData();
  form.set("file", file);
  if (directory !== undefined) form.set("directory", directory);
  const uploaded = await ctx.readJson<{ file: AiFileStat }>(
    await ctx.fetch(`${AI_API}${conversationPath(conversationId, "/files")}`, { method: "POST", body: form, signal }),
  );
  return {
    type: "attachment",
    path: uploaded.file.path,
    mediaType: uploaded.file.mediaType,
    size: uploaded.file.size,
    version: uploaded.file.version,
  };
};

const messageBodySchema = z.object({
  message: z.string().optional(),
  content: z
    .array(
      z.discriminatedUnion("type", [
        z.object({ type: z.literal("text"), text: z.string() }),
        z.object({ type: z.literal("attachment"), path: z.string(), mediaType: z.string(), size: z.number(), version: z.number() }),
        z.object({
          type: z.literal("resource"),
          ref: z.object({ type: z.literal("core.ai.skill"), id: z.string() }),
          title: z.string(),
        }),
      ]),
    )
    .optional(),
  model: AiModelRequestSchema.optional(),
  clientToolIds: z.array(z.string()).optional(),
  client: AiLocalClientSchema.optional(),
  localContext: AiLocalContextSchema.optional(),
});

/** Why a message cannot start a turn right now, although the chat would take it later. */
const CHAT_IS_BUSY = new Set(["turn_running", "queue_waiting", "queue_held"]);
const SEND_AGAIN_AFTER_MS = [500, 2_000];
/** The code of a refusal; the answer itself stays readable. */
const refusalCode = async (response: Response): Promise<string> => {
  if (response.status !== 409) return "";
  const body = await response
    .clone()
    .json()
    .catch(() => null);
  return typeof body?.code === "string" ? body.code : "";
};

/** The message joined the queue of its chat instead of starting a turn. */
export type QueuedMessage = { queued: true; id: string };
export const queuedNotice = (queued: { localTools: boolean }): string =>
  `This chat is busy. Your message waits in its queue and is sent when its turn comes.${
    queued.localTools ? " It then runs without the files and commands of this computer." : ""
  }`;

/**
 * Sends one message with its own content; the text that a person has in the input of this chat stays as it is. The key
 * makes a second attempt safe: after a lost answer it gives the first result, so the message is never there twice.
 */
const sendMessage = async (
  ctx: CloudCliContext,
  conversationId: string,
  raw: unknown,
): Promise<{ submitted: TurnSubmission } | { queued: QueuedMessage; localTools: boolean }> => {
  const input = messageBodySchema.parse(raw);
  const message = {
    key: crypto.randomUUID(),
    content: [
      ...(input.message?.trim() ? [{ type: "text" as const, text: input.message.trim() }] : []),
      ...(input.content ?? []).flatMap((part): AiDraftContentPart[] => {
        if (part.type === "resource") return [part];
        if (part.type === "text") return part.text.trim() ? [{ type: "text", text: part.text.trim() }] : [];
        return [{ type: "file", path: part.path, mediaType: part.mediaType, size: part.size, version: part.version }];
      }),
    ],
    model: input.model,
  };
  const post = async (body: unknown): Promise<Response> => {
    for (const delay of SEND_AGAIN_AFTER_MS) {
      const response = await ctx
        .fetch(`${AI_API}${conversationPath(conversationId, "/turns")}`, jsonRequest("POST", body))
        .catch((error: unknown) => {
          // `cld` is ending: nobody waits for another attempt.
          if (error instanceof DOMException && error.name === "AbortError") throw error;
          return null;
        });
      if (response && response.status < 500) return response;
      await response?.body?.cancel().catch(() => undefined);
      await Bun.sleep(delay);
    }
    return ctx.fetch(`${AI_API}${conversationPath(conversationId, "/turns")}`, jsonRequest("POST", body));
  };
  const response = await post({
    ...message,
    ...(input.client ? { client: input.client } : {}),
    ...(input.localContext ? { localContext: input.localContext } : {}),
    clientToolIds: [...new Set(input.clientToolIds ?? [])],
  });
  // The first attempt may have started a turn whose answer was lost: that answer comes back here, never a second message.
  const queued = CHAT_IS_BUSY.has(await refusalCode(response)) ? await post({ ...message, queue: true }) : null;
  // A program with an API key never gets into the queue. Why the chat did not take its message is in the first answer.
  const decisive = queued && (await refusalCode(queued)) !== "queue_person_only" ? queued : response;
  const answer = await ctx.readJson<TurnSubmission | QueuedMessage>(decisive);
  return "queued" in answer ? { queued: answer, localTools: Boolean(input.client) } : { submitted: answer };
};

export const submitAssistantTurn = async (input: {
  ctx: CloudCliContext;
  conversationId: string;
  path: string;
  body: unknown;
  watch: boolean;
  approveTools?: readonly string[];
  onCapabilityApproval?: (request: CodeApproval) => Promise<CapabilityDecision>;
  signal?: AbortSignal;
  output?: AssistantTurnOutput;
  clientTools?: AssistantClientTools;
  onToolBlock?: Parameters<typeof streamAssistantTurn>[0]["onToolBlock"];
  onThinkingDelta?: (delta: string) => void;
  waitingApprovals?: ReadonlySet<string>;
  onSubmitted?: (submitted: TurnSubmission) => void;
  drain?: Parameters<typeof streamAssistantTurn>[0]["drain"];
}): Promise<
  | { submitted: TurnSubmission; result?: AssistantTurnStreamResult; queued?: undefined }
  | { submitted?: undefined; result?: undefined; queued: QueuedMessage; localTools: boolean }
> => {
  const streamResponse = input.watch
    ? await input.ctx.fetch(`${AI_API}${conversationPath(input.conversationId, "/stream")}`, {
        headers: { Accept: "text/event-stream" },
        signal: input.signal,
      })
    : undefined;
  if (streamResponse && (!streamResponse.ok || !streamResponse.body)) await input.ctx.readJson(streamResponse);
  let submitted: TurnSubmission;
  try {
    // Once sent, the request completes, so a stop can abort the turn it started.
    input.signal?.throwIfAborted();
    if (input.path.endsWith("/turns")) {
      const sent = await sendMessage(input.ctx, input.conversationId, input.body);
      if ("queued" in sent) {
        await streamResponse?.body?.cancel().catch(() => undefined);
        return sent;
      }
      submitted = sent.submitted;
    } else submitted = await readApi<TurnSubmission>(input.ctx, input.path, jsonRequest("POST", input.body));
  } catch (error) {
    await streamResponse?.body?.cancel().catch(() => undefined);
    throw error;
  }
  input.onSubmitted?.(submitted);
  if (!input.watch) return { submitted };
  return {
    submitted,
    result: await streamAssistantTurn({
      ctx: input.ctx,
      conversationId: input.conversationId,
      turnId: submitted.turn.id,
      initialResponse: streamResponse,
      approveTools: input.approveTools,
      onCapabilityApproval: input.onCapabilityApproval,
      signal: input.signal,
      output: input.output,
      clientTools: input.clientTools,
      onToolBlock: input.onToolBlock,
      onThinkingDelta: input.onThinkingDelta,
      waitingApprovals: input.waitingApprovals,
      drain: input.drain,
    }),
  };
};

export const submitAndMaybeWatch = async (input: {
  ctx: CloudCliContext;
  conversationId: string;
  path: string;
  body: unknown;
  watch: boolean;
  approveTools?: readonly string[];
  onCapabilityApproval?: (request: CodeApproval) => Promise<CapabilityDecision>;
}): Promise<number> => {
  const { submitted, result } = await submitAssistantTurn(input);
  if (!submitted) throw new Error("Only a message can wait in the queue.");
  if (!result) {
    printValue(input.ctx, submitted, submitted.turn.id);
    return 0;
  }
  printStructured(input.ctx, result);
  if (result.status === "failed") throw new Error(result.error || "Assistant turn failed.");
  if (result.status === "needs_attention") {
    if (input.ctx.options.output === "text") {
      input.ctx.error(
        `Turn ${result.turnId} needs attention. Run \`cld assistant actions list ${input.conversationId} ${result.turnId}\`.`,
      );
    }
    return 2;
  }
  return result.status === "aborted" ? 130 : 0;
};
