import type { Message } from "@k2b/nessi";
import { getApp } from "../_internal/registry";
import type { AppRegistryEntry } from "../contracts/registry";
import { sql } from "../runtime/clients";
import { toPgUuidArray } from "../services/postgres";
import { resolveAppIdentityPresentation } from "../shared/app-presentation";
import { personOfAnswerSql } from "./chat-asker";
import { projectAiChoices } from "./choices";
import { type AiOriginViewer, loadAiMessageOrigins } from "./message-origin";
import { projectAiNextMessages } from "./next-message-store";
import type { AiTurnBlock, AiWireEvent } from "./protocol";
import { publicAiToolInput, publicAiToolResult } from "./public-tool-input";
import type { AiStoredMessageOrigin } from "./queue-contracts";
import { capabilityResultView } from "./result-view";
import { splitAiSourceContext } from "./source-context";
import { aiConversations } from "./store";
import type { AiConversation, AiStoredMessage } from "./types";

/** Provider thinking remains in canonical history, never in public step details. */
export const publicAiMessageContent = (message: Message): Message =>
  message.role === "assistant"
    ? { ...message, content: message.content.map((block) => (block.type === "thinking" ? { type: "thinking", thinking: "" } : block)) }
    : message;

/** Keep the step's identity, but no text or provider-specific thinking metadata. */
export const publicAiTurnBlock = (block: AiTurnBlock): AiTurnBlock =>
  block.kind === "thinking" ? { id: block.id, kind: "thinking", text: "" } : block;

/** Applies to new events and retained events from an earlier executor version. */
export const publicAiWireEvent = (event: AiWireEvent): AiWireEvent => {
  switch (event.type) {
    case "turn_started":
      return event.blocks ? { ...event, blocks: event.blocks.map(publicAiTurnBlock) } : event;
    case "block_set":
      return { ...event, block: publicAiTurnBlock(event.block) };
    case "block_delta":
      return event.blockKind === "thinking" ? { ...event, delta: "" } : event;
    case "message_saved":
      return { ...event, message: { ...event.message, message: publicAiMessageContent(event.message.message) } };
    case "turn_finished":
      return event.messages
        ? { ...event, messages: event.messages.map((message) => ({ ...message, message: publicAiMessageContent(message.message) })) }
        : event;
    default:
      return event;
  }
};

const blockHasChoice = (block: unknown): boolean =>
  block !== null &&
  typeof block === "object" &&
  (Reflect.get(block, "kind") === "Choice" ||
    Reflect.get(block, "kind") === "Form" ||
    (Reflect.get(block, "kind") === "Section" && (Reflect.get(block, "children") as unknown[] | undefined)?.some(blockHasChoice) === true));

/** Issued Choices and Forms share the conversation's minimal input history. */
export const viewHasChoice = (view: unknown): boolean => {
  const blocks = view !== null && typeof view === "object" ? Reflect.get(view, "blocks") : undefined;
  return Array.isArray(blocks) && blocks.some(blockHasChoice);
};

/**
 * Only messages with a choice, or a person's answer to one, need the choice history. Every other message, such as a
 * live delta or a page without choices, reads no SQL for it (DATA-13).
 */
export const messagesNeedChoiceContext = (messages: readonly AiStoredMessage[], liveBlocks: readonly AiTurnBlock[] = []): boolean =>
  messages.some((message) =>
    message.message.role === "user"
      ? Boolean(message.meta?.choice || message.meta?.form)
      : message.message.role === "tool_result" && viewHasChoice(Reflect.get(Object(message.message.result), "view")),
  ) ||
  liveBlocks.some(
    (block) => block.kind === "tool" && (viewHasChoice(block.view) || viewHasChoice(Reflect.get(Object(block.result), "view"))),
  );

/** The user message without the source data Send appended to its text, and that data; without data it stays unchanged. */
const withoutSourceContext = (message: Extract<Message, { role: "user" }>): { message: Message; context: string | null } => {
  const textOf = (part: (typeof message.content)[number]) => (typeof part === "string" ? part : part.type === "text" ? part.text : null);
  const index = message.content.findIndex((part) => textOf(part) !== null);
  const text = index < 0 ? null : textOf(message.content[index]!);
  if (text === null) return { message, context: null };
  const split = splitAiSourceContext(text);
  if (split.context === null) return { message, context: null };
  const content = message.content.map((part, at) => (at === index ? { type: "text" as const, text: split.text } : part));
  return { message: { ...message, content }, context: split.context };
};

const ratedWithWords = ({ feedback }: AiStoredMessage): boolean =>
  Boolean(feedback && (feedback.comment !== null || feedback.reasons.length));

/** The messages whose rating this person may read in full, because the answer ran for them. Asks only when a rating has words. */
const ownRatings = async (messages: readonly AiStoredMessage[], userId: string | null | undefined): Promise<ReadonlySet<string>> => {
  const rated = messages.filter(ratedWithWords).map((message) => message.id);
  if (!rated.length || !userId) return new Set();
  const own = await sql<{ id: string }[]>`SELECT message.id FROM ai.messages message
    JOIN ai.conversations chat ON chat.id = message.conversation_id
    WHERE message.id = ANY(${toPgUuidArray(rated)}::uuid[])
      AND ${personOfAnswerSql({ message: "message", chat: "chat" })} = ${userId}::uuid`;
  return new Set(own.map((message) => message.id));
};

/** Everybody who reads a chat sees the thumb. `ownRatings` names the messages of which this reader also gets the words. */
export const projectPublicAiStoredMessages = (
  messages: readonly AiStoredMessage[],
  conversationId: string,
  turnShortIds: ReadonlyMap<string, string>,
  choiceContext: readonly AiStoredMessage[] = messages,
  ownRatings: ReadonlySet<string> = new Set(),
): AiStoredMessage[] =>
  projectAiChoices(messages, choiceContext).map((message) => {
    const toolNames = new Map(
      message.message.role === "assistant"
        ? message.message.content.flatMap((block) => (block.type === "tool_call" ? [[block.id, block.name] as const] : []))
        : [],
    );
    const view =
      message.message.role === "tool_result" && !message.message.isError
        ? capabilityResultView(message.message.result, message.message.name)
        : null;
    const { writerOrigin, formAnswer: _kept, ...meta } = message.meta ?? {};
    // A message the person did not type shows its instruction; the data it brought stands apart (Send, `context`).
    const sourced =
      message.message.role === "user" && writerOrigin && writerOrigin.kind !== "person" ? withoutSourceContext(message.message) : null;
    return {
      ...message,
      message: sourced
        ? sourced.message
        : message.message.role === "assistant"
          ? publicAiMessageContent({
              ...message.message,
              content: message.message.content.map((block) =>
                block.type === "tool_call" ? { ...block, args: publicAiToolInput(block.name, block.args) } : block,
              ),
            })
          : message.message.role === "tool_result"
            ? { ...message.message, result: publicAiToolResult(message.message.name, message.message.result) }
            : message.message,
      meta:
        message.meta || view
          ? {
              ...meta,
              ...(message.meta?.toolInterimResults
                ? {
                    toolInterimResults: Object.fromEntries(
                      Object.entries(message.meta.toolInterimResults).map(([callId, result]) => [
                        callId,
                        publicAiToolResult(toolNames.get(callId) ?? "", result),
                      ]),
                    ),
                  }
                : {}),
              ...(view ? { resultView: view } : {}),
              ...(sourced?.context ? { sourceContext: sourced.context } : {}),
              ...(message.meta?.choice
                ? { choice: { ...message.meta.choice, turnId: turnShortIds.get(message.meta.choice.turnId) ?? message.meta.choice.turnId } }
                : {}),
              ...(message.meta?.form
                ? { form: { ...message.meta.form, turnId: turnShortIds.get(message.meta.form.turnId) ?? message.meta.form.turnId } }
                : {}),
            }
          : null,
      ...(message.feedback && !ownRatings.has(message.id) ? { feedback: { ...message.feedback, reasons: [], comment: null } } : {}),
      id: message.shortId,
      conversationId,
      loopId: message.loopId ? (turnShortIds.get(message.loopId) ?? null) : null,
    };
  });

/**
 * A turn stores its steps' presentation, app name included, as it was then. An app that renames itself must read the
 * same everywhere. Relayed Code approvals keep the review's turn locale so their name, title and question agree;
 * other steps use the reader's locale. Legacy Code approvals without a recorded locale keep their stored name.
 * The registry is an in-memory view, so this reads no SQL; an unknown app keeps its stored name.
 */
export const withCurrentAppNames = async (
  messages: readonly AiStoredMessage[],
  locale?: string,
  readApp: (appId: string) => Promise<Pick<AppRegistryEntry, "name" | "description" | "presentation"> | null> = getApp,
): Promise<AiStoredMessage[]> => {
  const appIds = new Set(
    messages.flatMap((message) =>
      Object.values(message.meta?.toolPresentations ?? {}).flatMap((presentation) =>
        presentation.kind === "capability" ? [presentation.appId] : [],
      ),
    ),
  );
  if (appIds.size === 0) return [...messages];
  const apps = new Map(
    (
      await Promise.all(
        [...appIds].map(async (appId) => {
          const app = await readApp(appId).catch(() => null);
          return app ? ([[appId, app]] as const) : [];
        }),
      )
    ).flat(),
  );
  if (apps.size === 0) return [...messages];
  return messages.map((message) => {
    const presentations = message.meta?.toolPresentations;
    if (!presentations) return message;
    const codeCalls = new Set(
      message.message.role === "assistant"
        ? message.message.content.flatMap((block) => (block.type === "tool_call" && block.name === "code_run" ? [block.id] : []))
        : [],
    );
    const current = Object.fromEntries(
      Object.entries(presentations).map(([callId, presentation]) => {
        const review = message.meta?.toolReviews?.[callId];
        const displayLocale = codeCalls.has(callId) ? (review && "locale" in review ? review.locale : null) : locale;
        const app = presentation.kind === "capability" ? apps.get(presentation.appId) : undefined;
        const appName =
          app && displayLocale !== null ? (displayLocale ? resolveAppIdentityPresentation(app, displayLocale).name : app.name) : undefined;
        return [callId, appName && appName !== presentation.appName ? { ...presentation, appName } : presentation];
      }),
    );
    return { ...message, meta: { ...message.meta, toolPresentations: current } };
  });
};

export const publicAiStoredMessages = async (
  messages: readonly AiStoredMessage[],
  conversation: Pick<AiConversation, "id" | "shortId">,
  viewerUserId: string | null | undefined,
  /** Who reads: names of origins, and of the apps of stored steps, follow this viewer and `locale`. */
  originViewer: AiOriginViewer & { locale: string },
  loadedChoiceContext?: readonly AiStoredMessage[],
): Promise<AiStoredMessage[]> => {
  const attributed = messages.flatMap((message) => {
    const origin: AiStoredMessageOrigin | undefined =
      message.meta?.writerOrigin ??
      (message.meta?.agentMessage
        ? { kind: "chat", id: message.meta.agentMessage.sourceChatId, turnId: message.meta.agentMessage.sourceTurnId }
        : undefined);
    return origin ? [{ ...message, meta: { ...message.meta, writerOrigin: origin } }] : [];
  });
  const withoutWriter = new Set(
    messages.flatMap((message) =>
      message.message.role === "user" && !message.meta?.writerOrigin && !message.meta?.agentMessage ? [message.id] : [],
    ),
  );
  const reader = originViewer.userId ?? viewerUserId;
  const [choiceContext, { origins, writer, turnShortIds, doneChats }, named, own] = await Promise.all([
    loadedChoiceContext ??
      (messagesNeedChoiceContext(messages)
        ? aiConversations.listChoiceMessages({
            conversationId: conversation.id,
            fromSeq: Math.min(...messages.map((message) => message.seq)),
          })
        : []),
    loadAiMessageOrigins(
      attributed.map((message) => message.meta!.writerOrigin!),
      { ...originViewer, userId: reader },
      {
        conversationId: conversation.id,
        turnIds: messages.flatMap((message) => [
          ...(message.loopId ? [message.loopId] : []),
          ...(message.meta?.choice ? [message.meta.choice.turnId] : []),
          ...(message.meta?.form ? [message.meta.form.turnId] : []),
        ]),
        withoutWriter: withoutWriter.size > 0,
        doneMessages: messages.flatMap((message) => {
          const done = message.meta?.chatDone;
          return done?.targetConversationId
            ? [{ id: message.id, conversationId: done.targetConversationId, turnId: done.turnId, messageSeq: done.messageSeq }]
            : [];
        }),
      },
    ),
    withCurrentAppNames(messages, originViewer.locale),
    ownRatings(messages, reader),
  ]);
  const byId = new Map(attributed.map((message, index) => [message.id, origins[index]!]));
  if (writer) for (const id of withoutWriter) byId.set(id, writer);
  const projected = named.map((message) => {
    const done = message.meta?.chatDone;
    if (!done && !byId.has(message.id)) return message;
    const target = done?.targetConversationId && doneChats.get(message.id);
    return {
      ...message,
      meta: {
        ...message.meta,
        ...(byId.has(message.id) ? { origin: byId.get(message.id)! } : {}),
        ...(done
          ? {
              chatDone: {
                chatId: done.chatId,
                turnId: done.turnId,
                status: done.status,
                messageSeq: target ? target.messageSeq : null,
                ...(target
                  ? {
                      name: target.name,
                      href: target.href + (target.messageSeq === null ? "" : `&message=${target.messageSeq}`),
                      ...(done.status === "completed" && target.summary ? { summary: target.summary } : {}),
                    }
                  : {}),
              },
            }
          : {}),
      },
    };
  });
  return projectAiNextMessages(
    projectPublicAiStoredMessages(projected, conversation.shortId, turnShortIds, choiceContext, own),
    conversation.id,
    viewerUserId,
  );
};
