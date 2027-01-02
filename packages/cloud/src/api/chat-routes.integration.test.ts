import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { initializeTestPlatform, suiteFor } from "../../../../scripts/fixtures/test-infra";
import "../../../../scripts/fixtures/authorization-preload";
import { reviewFixture } from "../_internal/capability-review.test-fixture";
import { prepareAgents } from "../ai/agents/agents.test-fixture";
import { type ChatLevel, chatLevelReaches } from "../ai/agents/chat-access";
import { addChat, inBrowser } from "../ai/agents/chat-access.test-fixture";
import { spoken } from "../ai/dictations.test-fixture";
import { mapFixture } from "../ai/map.test-fixture";
import { enqueueChatMessage } from "../ai/message-queue";
import { createAiShortId } from "../ai/short-id";
import { recordAiToolReview } from "../ai/store";
import type { CloudRuntime } from "../contracts/app";
import { sql } from "../runtime/clients";
import { approvalReviewDigest, approvals } from "../services/approvals";
import { useRegisteredTestApp } from "../services/identity/application.test-fixture";
import { toPgUuidArray } from "../services/postgres";
import { serviceAccountCredentials } from "../services/service-account-credentials";
import { serviceAccounts } from "../services/service-accounts";
import { createTestBrowserSignIn, createTestSession } from "../services/session/session.test-fixture";
import { loadCurrentUser } from "../services/session/user";
import * as settings from "../services/settings";
import { createCoreApiRouter } from "./index";

/**
 * Every route of the platform that takes a chat, or a message, file, recording, draft or approval of one (#7525).
 *
 * The rule decides what somebody may do with a chat, and this file proves that each route asks it: whoever may not gets
 * exactly the answer for a chat that does not exist, and nothing in the chat changes. Whoever may only read because they do not
 * act in person hears just that. To add a person or a kind of chat, add it to `ASKERS` or `CHATS` and say its levels. A new
 * route without an entry fails the first test.
 */

// ---- Who asks, which chats there are, and what each of them may do there ----

const ASKERS = ["the owner", "a program of the owner", "a stranger", "a service account"] as const;
type Asker = (typeof ASKERS)[number];
const CHATS = {
  "of the owner's agent": {
    "the owner": "manage",
    "a program of the owner": "manage",
    "a stranger": "none",
    "a service account": "none",
  },
  // These routes refuse every account without a person, also where it has "Use".
  "of a team with the service account": {
    "the owner": "none",
    "a program of the owner": "none",
    "a stranger": "none",
    "a service account": "none",
  },
  "private to the owner": {
    "the owner": "manage",
    "a program of the owner": "read",
    "a stranger": "none",
    "a service account": "none",
  },
} as const satisfies Record<string, Partial<Record<Asker, ChatLevel>>>;
type ChatName = keyof typeof CHATS;

/** Who may use a route at all, whatever the chat. Everybody else hears that before anything about the chat. */
const GATES = {
  "every person": ["the owner", "a program of the owner", "a stranger"],
  /** In the browser or the mobile app, never a program. */
  "signed in": ["the owner", "a stranger"],
} as const satisfies Record<string, readonly Asker[]>;

// ---- The routes ----

/** What is in every chat. */
type Content = {
  /** The short ID, as people see it. */
  chat: string;
  chatId: string;
  /** For whom its turn acts. */
  personId: string;
  turn: string;
  turnId: string;
  question: string;
  answer: string;
  queued: string;
  upload: string;
  dictation: string;
  map: string;
  wakeup: string;
  approval: string;
  /** The digest of what an approval shows. */
  review: string;
};
type Call = { path: string; body?: unknown; form?: FormData };
type Entry = {
  needs: Exclude<ChatLevel, "none">;
  call: (content: Content) => Call;
  /** The status for everybody who may: the request passed the question about the chat. */
  answers: number;
  gate?: keyof typeof GATES;
  /** The status for a program that may use the chat, where only the person gets an answer. */
  program?: number;
  /** The status for the person in their private chat, where it differs. */
  inPrivate?: number;
  /** What a program hears in a private chat, where it does not hear that only the person may write there. */
  inPersonOnly?: "as nowhere";
  /** The status for a chat that does not exist, 404 when not named. */
  missing?: number;
  /** What has to happen in the chat before. */
  before?: (content: Content) => Promise<unknown>;
};

const at = (content: Content, rest = "") => `/ai/conversations/${content.chat}${rest}`;
const file = (bytes: BlobPart, name: string, type: string, fields: Record<string, string> = {}) => {
  const form = new FormData();
  form.set("file", new File([bytes], name, { type }));
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return form;
};
const text = () => file("Example", "new.txt", "text/plain");
const draft = { content: [{ type: "text", text: "New draft" }], expectedRevision: 1 };
const review = { ...reviewFixture(), view: { version: 1 as const, blocks: [{ kind: "Text" as const, text: "Example" }] } };
const block = (content: Content) => ({ turnId: content.turn, toolCallId: "call", blockId: "block" });
/** A turn that waits for the person for whom it acts. */
const waitForDecision = async (content: Content) => {
  const request = await approvals.request({
    appId: "mail",
    action: "draft.send",
    requester: { kind: "assistant_turn", appId: "assistant", ref: `${content.turnId}/call` },
    subjectId: content.personId,
    approverUserId: content.personId,
    assurance: "standard",
    sentence: "Send this draft",
    input: {},
    expiresInMs: 600_000,
    review,
  });
  if (!request.ok) throw new Error("The prepared approval is missing");
  content.approval = request.id;
  content.review = approvalReviewDigest(review);
  await sql`UPDATE ai.turns SET status = 'waiting_for_action', completed_at = NULL WHERE id = ${content.turnId}::uuid`;
  await sql`INSERT INTO ai.pending_actions (conversation_id, turn_id, call_id, kind, status, tool_name, args, approval_scope, approval_id)
    VALUES (${content.chatId}::uuid, ${content.turnId}::uuid, 'call', 'approval', 'pending', 'mail.draft.send', '{}'::jsonb, 'draft', ${request.id}::uuid)`;
};

const ROUTES: Record<string, Entry> = {
  "GET /ai/conversations/:conversationId": { needs: "read", answers: 200, call: (c) => ({ path: at(c) }) },
  "PATCH /ai/conversations/:conversationId": { needs: "use", answers: 200, call: (c) => ({ path: at(c), body: { title: "New name" } }) },
  "GET /ai/conversations/:conversationId/sends/:key": {
    needs: "read",
    answers: 200,
    call: (c) => ({ path: at(c, `/sends/${crypto.randomUUID()}`) }),
  },
  "GET /ai/conversations/:conversationId/resources": { needs: "read", answers: 200, call: (c) => ({ path: at(c, "/resources") }) },
  "GET /ai/conversations/:conversationId/sources": { needs: "read", answers: 200, call: (c) => ({ path: at(c, "/sources") }) },
  "GET /ai/conversations/:conversationId/timeline": { needs: "read", answers: 200, call: (c) => ({ path: at(c, "/timeline") }) },
  "GET /ai/conversations/:conversationId/stream": { needs: "read", answers: 200, call: (c) => ({ path: at(c, "/stream") }) },
  "GET /ai/conversations/:conversationId/enrichment": { needs: "read", answers: 200, call: (c) => ({ path: at(c, "/enrichment") }) },
  "POST /ai/conversations/:conversationId/reindex": { needs: "use", answers: 201, call: (c) => ({ path: at(c, "/reindex") }) },
  "POST /ai/conversations/:conversationId/pin": { needs: "use", answers: 200, call: (c) => ({ path: at(c, "/pin") }) },
  "DELETE /ai/conversations/:conversationId/pin": { needs: "use", answers: 200, call: (c) => ({ path: at(c, "/pin") }) },
  "PUT /ai/conversations/:conversationId/done": {
    needs: "use",
    answers: 200,
    call: (c) => ({ path: at(c, "/done"), body: { done: null } }),
  },
  "POST /ai/conversations/:conversationId/viewed": { needs: "use", answers: 200, call: (c) => ({ path: at(c, "/viewed") }) },
  "POST /ai/conversations/:conversationId/archive": { needs: "use", answers: 200, call: (c) => ({ path: at(c, "/archive") }) },
  "POST /ai/conversations/:conversationId/restore": {
    needs: "use",
    answers: 200,
    before: (c) => sql`UPDATE ai.conversations SET archived_at = now() WHERE id = ${c.chatId}::uuid`,
    call: (c) => ({ path: at(c, "/restore") }),
  },

  // Messages. No model is set up here, so a new turn is refused after the question about the chat.
  "GET /ai/conversations/:conversationId/messages": { needs: "read", answers: 200, call: (c) => ({ path: at(c, "/messages") }) },
  "GET /ai/conversations/:conversationId/messages/search": {
    needs: "read",
    answers: 200,
    call: (c) => ({ path: at(c, "/messages/search?q=Example") }),
  },
  "PUT /ai/conversations/:conversationId/messages/:messageId/feedback": {
    needs: "use",
    answers: 200,
    call: (c) => ({ path: at(c, `/messages/${c.answer}/feedback`), body: { rating: "up" } }),
  },
  "DELETE /ai/conversations/:conversationId/messages/:messageId/feedback": {
    needs: "use",
    answers: 200,
    call: (c) => ({ path: at(c, `/messages/${c.answer}/feedback`) }),
  },
  "DELETE /ai/conversations/:conversationId/messages/:messageId/suggested-next-message": {
    needs: "use",
    answers: 200,
    // Only the person whose turn it was gets a suggestion, so a program of theirs finds none.
    program: 404,
    call: (c) => ({ path: at(c, `/messages/${c.answer}/suggested-next-message`) }),
  },
  "POST /ai/conversations/:conversationId/messages/:messageId/retry": {
    needs: "use",
    answers: 409,
    call: (c) => ({ path: at(c, `/messages/${c.question}/retry`), body: {} }),
  },
  "POST /ai/conversations/:conversationId/messages/:messageId/fork": {
    needs: "use",
    answers: 200,
    // A person has one chat with such an agent, and no copy of it.
    inPrivate: 409,
    call: (c) => ({ path: at(c, `/messages/${c.answer}/fork`), body: {} }),
  },
  "POST /ai/conversations/:conversationId/compact": { needs: "use", answers: 409, call: (c) => ({ path: at(c, "/compact"), body: {} }) },
  "POST /ai/conversations/:conversationId/turns": {
    needs: "use",
    answers: 409,
    call: (c) => ({ path: at(c, "/turns"), body: { key: crypto.randomUUID(), content: [{ type: "text", text: "Example" }] } }),
  },
  "POST /ai/conversations/:conversationId/turns/:turnId/steer": {
    needs: "use",
    answers: 409,
    call: (c) => ({ path: at(c, `/turns/${c.turn}/steer`), body: { message: "Example", clientRequestId: "example" } }),
  },
  "POST /ai/conversations/:conversationId/turns/:turnId/abort": {
    needs: "use",
    answers: 200,
    call: (c) => ({ path: at(c, `/turns/${c.turn}/abort`) }),
  },
  "POST /ai/conversations/:conversationId/turns/:turnId/calls/:callId/check": {
    needs: "use",
    answers: 409,
    gate: "signed in",
    call: (c) => ({ path: at(c, `/turns/${c.turn}/calls/call/check`) }),
  },
  "POST /ai/conversations/:conversationId/turns/:turnId/actions/:callId": {
    needs: "use",
    answers: 200,
    before: waitForDecision,
    call: (c) => ({ path: at(c, `/turns/${c.turn}/actions/call`), body: { type: "approval_response", approved: false } }),
  },
  "GET /ai/conversations/:conversationId/pending-actions/:turnId": {
    needs: "read",
    answers: 200,
    before: waitForDecision,
    call: (c) => ({ path: at(c, `/pending-actions/${c.turn}`) }),
  },
  "POST /ai/conversations/:conversationId/forms": {
    needs: "use",
    answers: 409,
    gate: "signed in",
    // A form in a chat that is gone reads like a form that is no longer open.
    missing: 200,
    call: (c) => ({ path: at(c, "/forms"), body: { ...block(c), values: {} } }),
  },
  "POST /ai/conversations/:conversationId/choices": {
    needs: "use",
    answers: 409,
    gate: "signed in",
    call: (c) => ({ path: at(c, "/choices"), body: { ...block(c), ids: ["one"] } }),
  },

  // The queue.
  "GET /ai/conversations/:conversationId/queue": { needs: "read", answers: 200, call: (c) => ({ path: at(c, "/queue") }) },
  "PATCH /ai/conversations/:conversationId/queue/:messageId": {
    needs: "use",
    answers: 200,
    // Only the author may change what they wrote, and a program is not the author.
    program: 403,
    call: (c) => ({ path: at(c, `/queue/${c.queued}`), body: { text: "New text" } }),
  },
  "DELETE /ai/conversations/:conversationId/queue/:messageId": {
    needs: "use",
    answers: 200,
    call: (c) => ({ path: at(c, `/queue/${c.queued}`) }),
  },
  "POST /ai/conversations/:conversationId/queue/:messageId/retry": {
    needs: "use",
    answers: 200,
    before: (c) => sql`UPDATE ai.queued_messages SET status = 'failed', error = 'example' WHERE id = ${c.queued}::uuid`,
    call: (c) => ({ path: at(c, `/queue/${c.queued}/retry`) }),
  },
  "POST /ai/conversations/:conversationId/queue/:messageId/send-now": {
    needs: "use",
    answers: 200,
    call: (c) => ({ path: at(c, `/queue/${c.queued}/send-now`) }),
  },
  "GET /ai/conversations/:conversationId/queue/:messageId/send-now": {
    needs: "read",
    answers: 200,
    call: (c) => ({ path: at(c, `/queue/${c.queued}/send-now`) }),
  },
  "POST /ai/conversations/:conversationId/queue/:messageId/take-back": {
    needs: "use",
    answers: 200,
    gate: "signed in",
    call: (c) => ({ path: at(c, `/queue/${c.queued}/take-back`) }),
  },

  // The files of the chat.
  "GET /ai/conversations/:conversationId/files": { needs: "read", answers: 200, call: (c) => ({ path: at(c, "/files") }) },
  "POST /ai/conversations/:conversationId/files": { needs: "use", answers: 200, call: (c) => ({ path: at(c, "/files"), form: text() }) },
  "DELETE /ai/conversations/:conversationId/files": {
    needs: "use",
    answers: 200,
    call: (c) => ({ path: at(c, "/files?path=/example.txt") }),
  },
  "GET /ai/conversations/:conversationId/files/content": {
    needs: "read",
    answers: 200,
    call: (c) => ({ path: at(c, "/files/content?path=/example.txt") }),
  },
  "PUT /ai/conversations/:conversationId/files/content": {
    needs: "use",
    answers: 200,
    call: (c) => ({ path: at(c, "/files/content"), body: { path: "/example.txt", content: "New" } }),
  },
  "POST /ai/conversations/:conversationId/files/rename": {
    needs: "use",
    answers: 200,
    call: (c) => ({ path: at(c, "/files/rename"), body: { from: "/example.txt", to: "/other.txt" } }),
  },

  // The draft of a person and its files, and what they recorded.
  "GET /ai/conversations/:conversationId/draft": {
    needs: "use",
    answers: 200,
    gate: "signed in",
    call: (c) => ({ path: at(c, "/draft") }),
  },
  "PUT /ai/conversations/:conversationId/draft": {
    needs: "use",
    answers: 200,
    gate: "signed in",
    call: (c) => ({ path: at(c, "/draft"), body: draft }),
  },
  "GET /ai/conversations/:conversationId/draft/files": {
    needs: "use",
    answers: 200,
    gate: "signed in",
    call: (c) => ({ path: at(c, "/draft/files") }),
  },
  "PUT /ai/conversations/:conversationId/draft/files/:fileId": {
    needs: "use",
    answers: 200,
    gate: "signed in",
    call: (c) => ({ path: at(c, `/draft/files/${crypto.randomUUID()}`), form: text() }),
  },
  "DELETE /ai/conversations/:conversationId/draft/files/:fileId": {
    needs: "use",
    answers: 200,
    gate: "signed in",
    call: (c) => ({ path: at(c, `/draft/files/${c.upload}`) }),
  },
  "GET /ai/conversations/:conversationId/draft/files/:fileId/content": {
    needs: "use",
    answers: 200,
    gate: "signed in",
    call: (c) => ({ path: at(c, `/draft/files/${c.upload}/content`) }),
  },
  "POST /ai/conversations/:conversationId/dictations": {
    needs: "use",
    // The recording of this person still waits in the chat.
    answers: 409,
    gate: "signed in",
    call: (c) => ({ path: at(c, "/dictations"), form: file(spoken(1), "memo.wav", "audio/wav", { operationId: crypto.randomUUID() }) }),
  },
  "GET /ai/conversations/:conversationId/dictations": {
    needs: "use",
    answers: 200,
    gate: "signed in",
    call: (c) => ({ path: at(c, "/dictations") }),
  },
  "POST /ai/conversations/:conversationId/dictations/discard": {
    needs: "use",
    answers: 200,
    gate: "signed in",
    call: (c) => ({ path: at(c, "/dictations/discard"), body: { operationId: crypto.randomUUID() } }),
  },
  "GET /ai/conversations/:conversationId/dictations/:dictationId": {
    needs: "use",
    answers: 200,
    gate: "signed in",
    call: (c) => ({ path: at(c, `/dictations/${c.dictation}`) }),
  },
  "POST /ai/conversations/:conversationId/dictations/:dictationId/apply": {
    needs: "use",
    answers: 200,
    gate: "signed in",
    call: (c) => ({ path: at(c, `/dictations/${c.dictation}/apply`), body: draft }),
  },
  "POST /ai/conversations/:conversationId/dictations/:dictationId/action": {
    needs: "use",
    answers: 200,
    gate: "signed in",
    call: (c) => ({ path: at(c, `/dictations/${c.dictation}/action`), body: { action: "discard" } }),
  },
  "GET /ai/conversations/:conversationId/recordings": {
    needs: "use",
    answers: 200,
    gate: "signed in",
    call: (c) => ({ path: at(c, "/recordings") }),
  },
  "DELETE /ai/conversations/:conversationId/recordings/:recordingId": {
    needs: "use",
    answers: 200,
    gate: "signed in",
    call: (c) => ({ path: at(c, `/recordings/${c.dictation}`) }),
  },
  "GET /ai/conversations/:conversationId/recordings/:recordingId/content": {
    needs: "use",
    answers: 200,
    gate: "signed in",
    call: (c) => ({ path: at(c, `/recordings/${c.dictation}/content`) }),
  },

  // Maps and alarms.
  "GET /ai/conversations/:conversationId/maps/:mapId": { needs: "read", answers: 200, call: (c) => ({ path: at(c, `/maps/${c.map}`) }) },
  "POST /ai/conversations/:conversationId/maps/:mapId/action": {
    needs: "use",
    // The map is at another revision.
    answers: 409,
    call: (c) => ({ path: at(c, `/maps/${c.map}/action`), body: { revision: 99, command: { type: "retry" } } }),
  },
  "GET /ai/conversations/:conversationId/wakeups": {
    needs: "read",
    answers: 200,
    gate: "signed in",
    call: (c) => ({ path: at(c, "/wakeups") }),
  },
  "POST /ai/conversations/:conversationId/wakeups": {
    needs: "use",
    answers: 201,
    gate: "signed in",
    call: (c) => ({
      path: at(c, "/wakeups"),
      body: { at: new Date(Date.now() + 86_400_000).toISOString(), timezone: "Europe/Berlin", note: "Example" },
    }),
  },
  "PATCH /ai/conversations/:conversationId/wakeups/:wakeupId": {
    needs: "use",
    answers: 200,
    gate: "signed in",
    call: (c) => ({ path: at(c, `/wakeups/${c.wakeup}`), body: { revision: 0, note: "New note" } }),
  },
  "DELETE /ai/conversations/:conversationId/wakeups/:wakeupId": {
    needs: "use",
    answers: 200,
    gate: "signed in",
    call: (c) => ({ path: at(c, `/wakeups/${c.wakeup}`), body: { revision: 0 } }),
  },
  "POST /ai/conversations/:conversationId/wakeups/:wakeupId/catch-up": {
    needs: "use",
    // The alarm was not missed.
    answers: 409,
    gate: "signed in",
    call: (c) => ({ path: at(c, `/wakeups/${c.wakeup}/catch-up`), body: { revision: 0 } }),
  },

  // Decisions. The request names the approval, and the approval belongs to a chat.
  "GET /ai/approval-preferences": {
    needs: "read",
    answers: 200,
    call: (c) => ({ path: `/ai/approval-preferences?conversation=${c.chat}` }),
  },
  "POST /approvals/:id/decision": {
    needs: "use",
    answers: 200,
    // The request names no chat, so a program hears that there is nothing to decide.
    inPersonOnly: "as nowhere",
    before: waitForDecision,
    call: (c) => ({ path: `/approvals/${c.approval}/decision`, body: { approved: false } }),
  },
  "POST /approvals/:id/draft": {
    needs: "use",
    // The draft is at another version.
    answers: 409,
    gate: "signed in",
    before: waitForDecision,
    call: (c) => ({ path: `/approvals/${c.approval}/draft`, body: { values: {}, digest: "0".repeat(64) } }),
  },
  "GET /approvals/:id/content": {
    needs: "read",
    answers: 200,
    before: waitForDecision,
    call: (c) => ({ path: `/approvals/${c.approval}/content?digest=${c.review}` }),
  },
  "GET /approvals/conversations/:conversationId/turns/:turnId/reviews/:callId": {
    needs: "read",
    answers: 200,
    before: async (c) => {
      await recordAiToolReview({ conversationId: c.chatId, turnId: c.turnId, callId: "call", review });
      const [shown] = await sql<{ digest: string }[]>`SELECT meta #>> '{toolReviews,call,contentRef,digest}' AS digest FROM ai.messages
        WHERE conversation_id = ${c.chatId}::uuid AND role = 'assistant'`;
      c.review = shown!.digest;
    },
    call: (c) => ({ path: `/approvals/conversations/${c.chatId}/turns/${c.turnId}/reviews/call?digest=${c.review}` }),
  },
};

/** Routes that name no chat. What a list shows is asked at the end of this file. */
const WITHOUT_A_CHAT = [
  "GET /ai/conversations",
  "POST /ai/conversations",
  "GET /ai/conversations/counts",
  "GET /ai/conversations/page",
  "GET /ai/resources",
  "GET /ai/resources/recent",
  "GET /approvals",
  "GET /approvals/counts",
  "DELETE /ai/approval-preferences/:preferenceId",
  "GET /ai/memories",
  "POST /ai/memories",
  "PATCH /ai/memories/:memoryId",
  "DELETE /ai/memories/:memoryId",
  "GET /ai/memory-learning-runs",
  "GET /ai/models",
  "GET /ai/places/:type/:id",
  "GET /ai/prefs",
  "PUT /ai/prefs",
  "GET /ai/prefs/system-prompt",
  "GET /ai/quotas",
  "GET /ai/status",
  "POST /ai/agents/default",
];
/** Only the code of a running turn calls these, with a proof for exactly this turn: `ai/code-capability-routes.test.ts`. */
const OF_A_RUNNING_TURN = "/_internal/ai/code/";
/** An application that names a chat or a part of it in any other path needs an entry as well. */
const NAMES_A_CHAT = /\/(ai|approvals)(\/|$)|:(conversation|chat|turn|message|dictation|recording|draft)/i;
const NOT_ABOUT_CHATS = ["/ai/skills", "/admin/"];

// ---- The test itself ----

const unexpected = async (): Promise<never> => {
  throw new Error("Unexpected notification");
};
const { api } = createCoreApiRouter({
  notifications: {
    sendNewBrowserSignIn: unexpected,
    sendMagicLink: unexpected,
    sendIpaLoginHint: unexpected,
    sendPasswordReset: unexpected,
  },
});
const app = new Hono<{ Variables: { runtime: CloudRuntime } }>()
  .use(async (c, next) => {
    c.set("runtime", { apps: [] });
    await next();
  })
  .route("/", api);
const agents = prepareAgents();
const people = {} as Record<"the owner" | "a stranger", string>;
const tokens = {} as Record<Asker, string>;
/** Nobody who asks here. */
let somebodyElse: string;
let accountId: string;
let privateAgentId: string;
let teamAgentId: string;
const chats: string[] = [];

const TABLES = ["messages", "turns", "files", "queued_messages", "message_drafts", "message_draft_files", "dictations", "maps", "wakeups"];
/** Everything in a chat, to prove that a refused request changed nothing. */
const contentOf = async (chatId: string) => {
  const tables = TABLES.map(
    (table) => `(SELECT jsonb_agg(to_jsonb(row) ORDER BY to_jsonb(row)::text) FROM ai.${table} row WHERE row.conversation_id = chat.id)`,
  );
  const [row] = await sql.unsafe(
    `SELECT md5(concat_ws('|', to_jsonb(chat), ${tables.join(", ")})) AS content FROM ai.conversations chat WHERE chat.id = $1::uuid`,
    [chatId],
  );
  return row.content as string;
};

/** A chat in which each route finds what it asks for. The draft, the recording and the rest of a person belong to the owner. */
const addContent = async (name: ChatName): Promise<Content> => {
  const owner = people["the owner"];
  const user = await loadCurrentUser({ userId: owner });
  if (!user) throw new Error("The prepared person is missing");
  // A person has one private chat with an agent, so the one of the question before goes.
  if (name === "private to the owner") await sql`DELETE FROM ai.conversations WHERE agent_id = ${privateAgentId}::uuid`;
  const chatId = await addChat(
    {
      "of the owner's agent": { userId: owner },
      "of a team with the service account": { agentId: teamAgentId },
      "private to the owner": { agentId: privateAgentId, privateTo: owner },
    }[name],
  );
  chats.push(chatId);
  const content: Content = {
    chat: "",
    chatId,
    personId: name === "of a team with the service account" ? somebodyElse : owner,
    turn: createAiShortId(),
    turnId: crypto.randomUUID(),
    question: createAiShortId(),
    answer: createAiShortId(),
    queued: crypto.randomUUID(),
    upload: crypto.randomUUID(),
    dictation: createAiShortId(),
    map: crypto.randomUUID(),
    wakeup: crypto.randomUUID(),
    approval: crypto.randomUUID(),
    review: "0".repeat(64),
  };
  const actor = { kind: "user" as const, user };
  const said = [
    [content.question, 1, { role: "user", content: [{ type: "text", text: "Example question" }] }],
    [
      content.answer,
      2,
      {
        role: "assistant",
        content: [
          { type: "text", text: "Example answer" },
          { type: "tool_call", id: "call", name: "example", args: {} },
        ],
      },
    ],
  ] as const;
  await sql.begin(async (tx) => {
    const [chat] = await tx<{ short_id: string }[]>`SELECT short_id FROM ai.conversations WHERE id = ${chatId}::uuid`;
    content.chat = chat!.short_id;
    await tx`INSERT INTO ai.turns (id, short_id, conversation_id, status, run_config, completed_at)
      VALUES (${content.turnId}::uuid, ${content.turn}, ${chatId}::uuid, 'completed',
        ${JSON.stringify({ kind: "chat", input: "Example question", actor })}::text::jsonb, now())`;
    for (const [shortId, seq, message] of said)
      await tx`INSERT INTO ai.messages (short_id, conversation_id, seq, kind, role, message, search_text, loop_id)
        VALUES (${shortId}, ${chatId}::uuid, ${seq}, 'message', ${message.role}, ${JSON.stringify(message)}::text::jsonb, 'Example', ${content.turnId})`;
    await tx`UPDATE ai.messages SET suggested_next_message = '{"text": "And then?", "dismissedAt": null}'::jsonb
      WHERE conversation_id = ${chatId}::uuid AND role = 'assistant'`;
    await tx`INSERT INTO ai.files (conversation_id, path, bytes, media_type, size, origin)
      VALUES (${chatId}::uuid, '/example.txt', ${new TextEncoder().encode("Example")}, 'text/plain', 7, 'user')`;
    await tx`INSERT INTO ai.message_drafts (conversation_id, user_id, content, revision, updated_at)
      VALUES (${chatId}::uuid, ${owner}::uuid, '[{"type": "text", "text": "Draft"}]'::jsonb, 1, now())`;
    await tx`INSERT INTO ai.message_draft_files (conversation_id, user_id, id, name, media_type, size, bytes)
      VALUES (${chatId}::uuid, ${owner}::uuid, ${content.upload}::uuid, 'draft.txt', 'text/plain', 5, ${new TextEncoder().encode("Draft")})`;
    await tx`INSERT INTO ai.dictations (short_id, conversation_id, user_id, operation_id, request_hash, source_path, source_bytes, media_type,
        model_profile_id, status, result, keeps_sound)
      VALUES (${content.dictation}, ${chatId}::uuid, ${owner}::uuid, ${crypto.randomUUID()}::uuid, 'example', '/memo.wav', ${spoken()}, 'audio/wav',
        'example', 'succeeded', 'Memo', true)`;
    await tx`INSERT INTO ai.maps (id, conversation_id, revision, snapshot)
      VALUES (${content.map}::uuid, ${chatId}::uuid, 1, ${JSON.stringify({ ...mapFixture(), id: content.map, conversationId: content.chat })}::text::jsonb)`;
    await tx`INSERT INTO ai.wakeups (id, conversation_id, created_by, next_at, timezone, note_source, note)
      VALUES (${content.wakeup}::uuid, ${chatId}::uuid, ${owner}::uuid, now() + interval '1 day', 'Europe/Berlin',
        ${JSON.stringify({ kind: "person", userId: owner })}::text::jsonb, 'Example')`;
  });
  // Nobody can put a message into the queue of a chat that is not theirs.
  if (name !== "of a team with the service account") {
    const later = { role: "user" as const, content: [{ type: "text" as const, text: "Later" }] };
    const runConfig = { kind: "chat" as const, input: "Later", actor };
    const message = { conversationId: chatId, asker: await inBrowser(owner), modelId: "example", runConfig, userMessage: later };
    await enqueueChatMessage(content.queued, message, [{ type: "text", text: "Later" }]);
  }
  return content;
};

/** Each asker at each chat, with the level that they have there. */
const everyQuestion = () =>
  (Object.keys(CHATS) as ChatName[]).flatMap((name) =>
    (Object.entries(CHATS[name]) as [Asker, ChatLevel][]).map(([asker, level]) => [name, asker, level] as const),
  );

const ask = async (route: string, { path, body, form }: Call, asker: Asker) => {
  const response = await app.request(path, {
    method: route.slice(0, route.indexOf(" ")),
    headers: { Authorization: `Bearer ${tokens[asker]}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  // It says nothing about a chat, so it must never pass as the answer for one that does not exist.
  if (response.status === 429) throw new Error(`${route} was not asked: too many requests`);
  if (!response.headers.get("content-type")?.includes("text/event-stream")) return { status: response.status, text: await response.text() };
  await response.body?.cancel();
  return { status: response.status, text: "a stream" };
};

suiteFor(
  "database",
  "nats",
  "valkey",
)("every route that takes a chat", () => {
  useRegisteredTestApp("core", { kind: "signedIn" });
  beforeAll(async () => {
    await initializeTestPlatform();
    // Each route gets many requests within a moment.
    await settings.set("security.rate_limit_per_second", 100_000);
    people["the owner"] = await agents.addPerson("Anna Example");
    people["a stranger"] = await agents.addPerson("Ben Example");
    somebodyElse = await agents.addPerson("Clara Example");
    const user = await loadCurrentUser({ userId: people["the owner"] });
    const organizationAccount = await serviceAccounts.createStandalone({ name: `Example account ${crypto.randomUUID()}` });
    if (!user || !organizationAccount.ok) throw new Error("The prepared people are missing");
    accountId = organizationAccount.data.id;
    const mayUse = { principal: { type: "user" as const, userId: user.id }, level: "read" as const };
    privateAgentId = (await agents.addPrivateChats({ grants: [mayUse] })).id;
    const accountUses = { principal: { type: "service_account" as const, serviceAccountId: accountId }, level: "read" as const };
    teamAgentId = (await agents.addTeam({ grants: [accountUses] })).id;
    const browserSignIn = await createTestBrowserSignIn(user.id);
    const program = await serviceAccountCredentials.createUserApiToken({ user, browserSignIn, name: "Example program" });
    const account = await serviceAccountCredentials.createStandaloneApiToken({
      serviceAccountId: accountId,
      actor: user,
      name: "Example key",
    });
    if (!program.ok || !account.ok) throw new Error("The prepared keys are missing");
    tokens["the owner"] = await createTestSession(people["the owner"]);
    tokens["a stranger"] = await createTestSession(people["a stranger"]);
    tokens["a program of the owner"] = program.data.token;
    tokens["a service account"] = account.data.token;
  }, 60_000);
  afterAll(async () => {
    await sql`DELETE FROM ai.conversations WHERE id = ANY(${toPgUuidArray(chats)}::uuid[])`;
    await sql`DELETE FROM auth.service_accounts WHERE id = ${accountId}::uuid`;
    await agents.cleanUp();
  }, 60_000);

  test("has an entry here", () => {
    const routes = [...new Set(api.routes.filter(({ method }) => method !== "ALL").map(({ method, path }) => `${method} ${path}`))].filter(
      (route) => {
        const path = route.slice(route.indexOf(" ") + 1);
        return NAMES_A_CHAT.test(path) && !path.startsWith(OF_A_RUNNING_TURN) && !NOT_ABOUT_CHATS.some((prefix) => path.startsWith(prefix));
      },
    );
    expect(routes.sort()).toEqual([...Object.keys(ROUTES), ...WITHOUT_A_CHAT].sort());
  });

  describe("answers whoever may, and everybody else as for a chat that does not exist", () => {
    test.each(Object.entries(ROUTES))(
      "%s",
      async (route, entry) => {
        const { needs, call, answers, gate = "every person", program = answers, inPrivate = answers } = entry;
        const { inPersonOnly, missing = 404, before } = entry;
        const [found, expected]: [Record<string, unknown>, Record<string, unknown>] = [{}, {}];
        for (const [name, asker, level] of everyQuestion()) {
          const content = await addContent(name);
          await before?.(content);
          const contentBefore = await contentOf(content.chatId);
          const given = await ask(route, call(content), asker);
          const unchanged = (await contentOf(content.chatId)) === contentBefore ? "nothing changed" : "the chat changed";
          const nowhere = await ask(
            route,
            call({ ...content, chat: createAiShortId(), chatId: crypto.randomUUID(), approval: crypto.randomUUID() }),
            asker,
          );
          const asNowhere = given.status === nowhere.status && given.text === nowhere.text;
          const passesGate = GATES[gate].some((each) => each === asker);

          const key = `${asker}, chat ${name}`;
          const answer = `${given.status} ${given.text.slice(0, 300)}`;
          if (passesGate && chatLevelReaches(level, needs)) {
            const inPerson = name === "private to the owner" ? inPrivate : answers;
            const status = asker === "a program of the owner" ? program : inPerson;
            // What a program may not do changes nothing either.
            expected[key] = status === answers ? status : `${status}, nothing changed`;
            found[key] = given.status !== status ? answer : status === answers ? status : `${status}, ${unchanged}`;
          } else if (passesGate && level !== "none" && !inPersonOnly) {
            expected[key] = "403 only in person, nothing changed";
            found[key] =
              `${given.status === 403 && given.text.includes('"chat_only_in_person"') ? "403 only in person" : answer}, ${unchanged}`;
          } else {
            expected[key] = "as nowhere, nothing changed";
            found[key] = `${asNowhere ? "as nowhere" : answer}, ${unchanged}`;
          }
          expected[`${key}: nowhere`] = passesGate ? missing : "refused";
          found[`${key}: nowhere`] = !passesGate && nowhere.status >= 400 ? "refused" : nowhere.status;
        }
        expect(found).toEqual(expected);
      },
      30_000,
    );
  });

  test("a list shows a chat only to whoever may read it", async () => {
    const lists = {
      "GET /ai/conversations": "/ai/conversations",
      "GET /ai/conversations/page": "/ai/conversations/page?perPage=50",
      "GET /approvals": "/approvals",
    };
    for (const [name, asker, level] of everyQuestion()) {
      const content = await addContent(name);
      await waitForDecision(content);
      for (const [route, path] of Object.entries(lists)) {
        const { text } = await ask(route, { path }, asker);
        const shown = text.includes(route === "GET /approvals" ? content.approval : content.chat);
        // The lists of chats show those of the default agent only.
        const listed = route === "GET /approvals" || name === "of the owner's agent";
        expect({ route, asker, name, shown }).toEqual({ route, asker, name, shown: listed && chatLevelReaches(level, "read") });
      }
    }
  });
});
