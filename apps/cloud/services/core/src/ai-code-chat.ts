import { type AiChatAsker, type AiChatOrigin, type AiChatTurnTrigger, aiConversations, chatsOfAskerSql } from "@k2b/cloud/ai";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import { isAppSessionActor, requestCaller } from "@k2b/cloud/server";
import { nestedInvocationLeases } from "@k2b/cloud/services/identity";
import { err, fail, i18n, ok } from "@k2b/stdlib";
import type { SQL } from "bun";

/** Shared destination identity; resource references never grant authority. */
export const codeChatDestination = (context: CapabilityExecutionContext) =>
  context.target?.type === "core.ai.chat" ? context.target.id : "";
export const personalCodeRun = (context: CapabilityExecutionContext) => {
  const delegation = context.actor.delegation;
  const account = context.authority && requestCaller(context.authority).account;
  return account?.kind === "person" &&
    context.user?.id === account.id &&
    context.accessSubject.type === "user" &&
    context.accessSubject.userId === account.id &&
    delegation?.credentialKind === "mandate" &&
    delegation.workloadType === "code.version" &&
    delegation.workloadId &&
    delegation.workloadRun &&
    ["core", "runner"].includes(delegation.callingAppId)
    ? { userId: account.id, versionId: delegation.workloadId, runId: delegation.workloadRun }
    : null;
};
/** A chat's own turn never writes into the same chat; it answers there directly. */
export const sendsToItself = (origin: AiChatOrigin, chatShortId: string) => origin.kind === "chat" && origin.id === chatShortId;
type FindChat = {
  /** The answer holds until the transaction ends. */
  lock?: boolean;
  /** Only a chat of an agent that belongs to this person. See `chatForCode()`. */
  ownAgentOnly?: boolean;
};
/** Whoever writes into the chat needs `use`. */
export const ownedActiveChat = async (asker: AiChatAsker, chatId: string, db: SQL, options: FindChat = {}) => {
  const { ownAgentOnly } = options;
  const find = async (lock: boolean) => {
    const [chat] = await db<{ id: string; short_id: string; title: string }[]>`
      SELECT chat.id,chat.short_id,chat.title FROM ai.conversations chat
      WHERE chat.short_id=${chatId} AND ${chatsOfAskerSql(asker, { atLeast: "use", alias: "chat", ownAgentOnly })} AND chat.archived_at IS NULL
      ${lock ? db`FOR UPDATE` : db``}`;
    return chat ?? null;
  };
  // A statement that waits for the lock still decides on the rights from before. So another one asks after it. Both ask,
  // because nobody may wait for a chat that is not theirs.
  if (options.lock && !(await find(true))) return null;
  return find(false);
};

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      shared_agent:
        "Code writes only into chats of agents that belong to you alone. This chat belongs to a shared agent. Change the Code so that it writes into a chat of one of your own agents.",
    },
    de: {
      shared_agent:
        "Code schreibt nur in Chats von Agenten, die dir allein gehören. Dieser Chat gehört zu einem geteilten Agenten. Ändere den Code so, dass er in einen Chat eines deiner eigenen Agenten schreibt.",
    },
  },
});
/** The refusal of `chatForCode()` for the chat of a shared agent. */
export const CHAT_OF_SHARED_AGENT = "chat_of_shared_agent";
export const sharedAgentRefusal = (locale: string): string => messages.resolve([locale]).t.shared_agent;
/**
 * The chat into which Code writes for a person. Code runs while nobody looks, so it writes only where the person is alone: in the
 * chats of their own agents (#7686). Their right to use the chat of a shared agent is not enough, also not in a private chat.
 *
 * Ask at the moment of writing, with the lock on the chat. Somebody who may open the chat learns the rule. For everybody else
 * the chat does not exist.
 */
export const chatForCode = async (asker: AiChatAsker, chatId: string, db: SQL, locale: string, options: { lock?: boolean } = {}) => {
  const chat = await ownedActiveChat(asker, chatId, db, { ...options, ownAgentOnly: true });
  if (chat) return ok(chat);
  const [shared] = await db`SELECT 1 FROM ai.conversations chat
    WHERE chat.short_id=${chatId} AND ${chatsOfAskerSql(asker, { atLeast: "read", alias: "chat" })} AND chat.archived_at IS NULL`;
  return shared
    ? fail({ code: CHAT_OF_SHARED_AGENT, message: sharedAgentRefusal(locale), status: 403 as const })
    : fail(err.notFound("Chat"));
};

/** Verified source coordinates, never an input, key, or caller-claimed chat ID. Shared with create. */
export const chatWriteAuthority = async (context: CapabilityExecutionContext, db: SQL) => {
  const { actor, accessSubject, authority } = context;
  const account = authority && requestCaller(authority).account;
  // A program with all rights of a person acts as itself, so it does not write as its owner.
  if ((account && account.kind !== "person") || accessSubject.type !== "user" || !context.user || context.user.id !== accessSubject.userId)
    return fail(err.forbidden("Chat writes require their owner"));
  const de = context.locale.split("-")[0] === "de";
  const restricted = () =>
    fail({
      code: "source_restricted",
      message: de
        ? "Dieser Zugang darf keinen Zug mit den vollen Rechten der Person starten."
        : "This source cannot start a turn with the person's full authority.",
      status: 403 as const,
    });
  if (
    !account ||
    account.id !== context.user.id ||
    authority.scopes.length ||
    // The order came from a sign-in with a limit, and a turn would have none.
    actor.delegation?.signInLimit ||
    context.origin === "mcp" ||
    isAppSessionActor(actor) ||
    isAppSessionActor(authority.actor)
  )
    return restricted();
  const run = personalCodeRun(context);
  if (run) {
    const [code] = await db<{ id: string; title: string }[]>`
      SELECT code.id,code.title FROM code.codes code JOIN code.runs run ON run.code_id=code.id
      WHERE run.id=${run.runId}::uuid AND run.version_id=${run.versionId}::uuid
        AND code.owner_kind='person' AND code.owner_user_id=${account.id}::uuid
        AND (code.state='active' OR (code.state='paused' AND code.pause_reason='manual' AND run.trigger='path'))
        AND code.active_version_id=run.version_id AND run.state='running'`;
    return code
      ? ok({
          origin: {
            kind: "automation",
            id: code.id,
            runId: run.runId,
            // Server-checked Code: its reader names and links it for every viewer who may read it.
            resource: { type: "core.code", id: code.id },
          } satisfies AiChatOrigin,
          turnTrigger: { kind: "automation", id: code.id } satisfies AiChatTurnTrigger,
          code: { ...code, ...run },
        })
      : fail(err.notFound("Code"));
  }
  const delegation = actor.delegation;
  if (!delegation)
    return authority.credentialKind === "session" && context.origin === "http"
      ? ok({
          origin: { kind: "person", id: account.id } satisfies AiChatOrigin,
          turnTrigger: { kind: "person", id: account.id } satisfies AiChatTurnTrigger,
          code: null,
        })
      : restricted();
  if (delegation.credentialKind !== "session") return restricted();
  const lease = await nestedInvocationLeases.read(delegation.invocationId);
  // The source may still be valid; its lease is just not readable now. Never misreport that as a restriction.
  // 409, not 503: the dispatcher releases the key, so the same call can be repeated.
  if (!lease)
    return fail({
      code: "source_unavailable",
      message: de
        ? "Die Herkunft dieses Aufrufs lässt sich gerade nicht prüfen. Versuch es gleich noch einmal."
        : "The source of this call cannot be checked right now. Try again shortly.",
      status: 409 as const,
    });
  if (!lease.assistantTurn)
    return lease.proof?.kind === "session" && lease.proof.userId === account.id
      ? ok({
          origin: { kind: "person", id: account.id } satisfies AiChatOrigin,
          turnTrigger: { kind: "person", id: account.id } satisfies AiChatTurnTrigger,
          code: null,
        })
      : restricted();
  const source = lease.assistantTurn;
  const [chat, config, turn] = await Promise.all([
    aiConversations.getConversation({ conversationId: source.conversationId, asker: authority }),
    aiConversations.getTurnRunConfig(source),
    aiConversations.getTurn(source),
  ]);
  if (
    !chat ||
    chat.archivedAt ||
    !turn ||
    !["running", "waiting_for_action"].includes(turn.status) ||
    turn.cancelRequestedAt ||
    !config ||
    config.kind === "compact"
  )
    return restricted();
  if ((chat.allowedTools !== null && chat.allowedTools !== undefined) || config.sourceRestricted || isAppSessionActor(config.actor))
    return restricted();
  if (config.turnTrigger?.kind !== "person" || config.turnTrigger.id !== account.id)
    return fail({
      code: "chat_chain_forbidden",
      message: de
        ? "Ein nicht von der Person ausgelöster Zug darf nicht in einen anderen Chat schreiben oder einen Chat erstellen."
        : "A turn not initiated by the person cannot write to or create another chat.",
      status: 403 as const,
    });
  return ok({
    source: { conversationId: chat.id, turnId: turn.id },
    origin: { kind: "chat", id: chat.shortId, turnId: turn.shortId } satisfies AiChatOrigin,
    turnTrigger: { kind: "chat", id: chat.shortId } satisfies AiChatTurnTrigger,
    code: null,
  });
};
