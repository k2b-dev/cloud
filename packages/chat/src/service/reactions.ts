import { sql } from "@k2b/cloud";
import { err, fail, ok, type Result } from "@k2b/cloud/server";
import { type AuthorizedConversation, type ConversationContext, messages as catalog, conversationAccess, subjectPrincipal } from "./access";
import { EmojiSchema, MessageIdSchema, REACTIONS_PER_MESSAGE, REACTIONS_PER_PERSON } from "./contracts";
import { chatLive } from "./live";
import { reactionGroups } from "./reaction-store";
import { canReadThread } from "./thread-access";
import { checkWriteRate, type RateLimited } from "./write-rate";

type Input = ConversationContext & { messageId: string };
const notFound = (input: Input) => fail({ code: "NOT_FOUND", status: 404, message: catalog(input).messageNotFound });
const target = async (db: typeof sql, input: Input, conversation: AuthorizedConversation) => {
  if (!MessageIdSchema.safeParse(input.messageId).success) return fail(err.badInput(catalog(input).invalidInput));
  // Item threads also require their resource reader, exactly like messages.get.
  const [message] = await db<
    { id: string; kind: string; thread_id: string | null; deleted_at: Date | null }[]
  >`SELECT id, kind, thread_id, deleted_at FROM chat.messages
    WHERE conversation_id = ${conversation.id}::uuid AND short_id = ${input.messageId}`;
  return message?.kind === "text" && !message.deleted_at && (await canReadThread(db, input, message.thread_id))
    ? ok({ conversation, message })
    : notFound(input);
};
const list = async (input: Input) => {
  const admission = await conversationAccess(input, "read");
  if (!admission.ok) return admission;
  return sql.begin("ISOLATION LEVEL REPEATABLE READ READ ONLY", async (db) => {
    const allowed = await admission.data.read(db);
    if (!allowed.ok) return allowed;
    const found = await target(db, input, allowed.data);
    if (!found.ok) return found;
    return ok({ items: (await reactionGroups(db, [input.messageId], input.accessSubject, input.locale)).get(input.messageId) ?? [] });
  });
};
const set = async (input: Input & { emoji: string; on: boolean }): Promise<Result<null> | RateLimited> => {
  const admission = await conversationAccess(input, "read");
  if (!admission.ok) return admission;
  if (!EmojiSchema.safeParse(input.emoji).success) return fail(err.badInput(catalog(input).invalidInput));
  if (!MessageIdSchema.safeParse(input.messageId).success) return fail(err.badInput(catalog(input).invalidInput));
  const [found] = await sql<
    { thread_id: string | null }[]
  >`SELECT m.thread_id FROM chat.messages m JOIN chat.conversations c ON c.id=m.conversation_id WHERE c.short_id=${admission.data.id} AND m.short_id=${input.messageId} AND m.kind='text' AND m.deleted_at IS NULL`;
  if (!found || !(await canReadThread(sql, input, found.thread_id))) return notFound(input);
  // A reader writes their own state. A write/admin credential is required even with a read-only resource grant.
  const scopes = input.credentialScopes ?? (input.actor.kind === "service_account" ? input.actor.scopes : undefined);
  if (scopes && !scopes.some((scope) => scope === "write" || scope === "admin")) return fail(err.forbidden(catalog(input).forbidden));
  const limited = await checkWriteRate({ ...input, conversationId: admission.data.id });
  if (limited) return limited;
  const self = subjectPrincipal(input.accessSubject);
  const result = await sql.begin(async (db): Promise<Result<boolean>> => {
    // The same lock serializes sends, access changes and competing reaction budgets.
    await db`SELECT id FROM chat.conversations WHERE short_id = ${admission.data.id} FOR UPDATE`;
    const allowed = await admission.data.current(db);
    if (!allowed.ok) return allowed;
    const current = await target(db, input, allowed.data);
    if (!current.ok) return current;
    const messageId = current.data.message.id;
    const [existing] = await db<{ emoji: string }[]>`SELECT emoji FROM chat.message_reactions
      WHERE message_id = ${messageId}::uuid AND principal_type = ${self.type} AND principal_id = ${self.id}::uuid AND emoji = ${input.emoji}`;
    if (!!existing === input.on) return ok(false);
    if (input.on) {
      const [counts] = await db<{ own: number; distinct: number; present: boolean }[]>`SELECT
        count(*) FILTER (WHERE principal_type = ${self.type} AND principal_id = ${self.id}::uuid)::int AS own,
        count(DISTINCT emoji)::int AS distinct, COALESCE(bool_or(emoji = ${input.emoji}), false) AS present
        FROM chat.message_reactions WHERE message_id = ${messageId}::uuid`;
      if (counts!.own >= REACTIONS_PER_PERSON)
        return fail({ code: "REACTION_PERSON_LIMIT", status: 409, message: catalog(input).invalidInput });
      if (!counts!.present && counts!.distinct >= REACTIONS_PER_MESSAGE)
        return fail({ code: "REACTION_MESSAGE_LIMIT", status: 409, message: catalog(input).invalidInput });
      const [snapshot] =
        self.type === "user"
          ? await db<{ name: string | null }[]>`SELECT display_name AS name FROM auth.users WHERE id = ${self.id}::uuid`
          : await db<{ name: string | null }[]>`SELECT name FROM auth.service_accounts WHERE id = ${self.id}::uuid`;
      if (!snapshot) throw new Error("Chat reaction has no principal");
      await db`INSERT INTO chat.message_reactions (message_id, principal_type, principal_id, display_name, emoji)
        VALUES (${messageId}::uuid, ${self.type}, ${self.id}::uuid, ${snapshot.name ?? ""}, ${input.emoji})`;
    } else {
      await db`DELETE FROM chat.message_reactions WHERE message_id = ${messageId}::uuid
        AND principal_type = ${self.type} AND principal_id = ${self.id}::uuid AND emoji = ${input.emoji}`;
    }
    const [head] = await db<{ rev: string | bigint }[]>`UPDATE chat.conversations SET rev = rev + 1
      WHERE id = ${current.data.conversation.id}::uuid RETURNING rev`;
    await db`UPDATE chat.messages SET rev = ${head!.rev} WHERE id = ${messageId}::uuid`;
    await chatLive.publish(db, {
      key:
        current.data.conversation.kind === "system" && current.data.message.thread_id
          ? `t:${admission.data.id}:${(await db<{ short_id: string }[]>`SELECT short_id FROM chat.threads WHERE id = ${current.data.message.thread_id}::uuid`)[0]!.short_id}`
          : `c:${admission.data.id}`,
      data: { type: "reactions", conversationId: admission.data.id, messageId: input.messageId, rev: Number(head!.rev) },
    });
    return ok(true);
  });
  if (!result.ok) return result;
  if (result.data) chatLive.wake();
  return ok(null);
};
export const reactions = { list, set };
