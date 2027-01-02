import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import { type AiPendingTurnAction, type AiTurnBlock, aiConversations } from "@k2b/cloud/ai";
import { createCoreApiRouter } from "@k2b/cloud/api";
import type { CloudCliContext } from "@k2b/cloud/cli";
import type { CloudRuntime } from "@k2b/cloud/contracts";
import { approvals } from "@k2b/cloud/services/approvals";
import { serviceAccountCredentials } from "@k2b/cloud/services/service-account-credentials";
import { createTestBrowserSignIn, createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { loadCurrentUser } from "@k2b/cloud/services/session/user";
import * as settings from "@k2b/cloud/services/settings";
import { Hono } from "hono";
import { prepareAgents } from "../../../../../../scripts/fixtures/agents";
import { useTestAppRegistry } from "../../../../../../scripts/fixtures/app-registry";
import { addChat } from "../../../../../../scripts/fixtures/chat-askers";
import { initializeTestPlatform, suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import { createLocalCallRecovery } from "./local-call-recovery";
import { AI_API } from "./shared";
import { type ClientCallReceipts, streamAssistantTurn } from "./stream";

/** Anna started an answer in the chat of a team, and Ben, who may use the agent as well, follows it. All routes are the real ones. */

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
  .route("/api", api);

const SEND = "mail.draft.send";
type Person = { id: string; session: string; key: string };
/** A program signs in with a key, and a page with the session. */
type SignIn = { token: string };

/** `cld` as this person runs it. `refused` holds every answer of the server that is an error. */
const cld = ({ token }: SignIn) => {
  const refused: { status: number; body: unknown }[] = [];
  const sent: string[] = [];
  const ctx: CloudCliContext = {
    args: [],
    flags: {},
    options: { profile: "test", server: "http://cloud.test", token, output: "text" },
    getDefault: async () => undefined,
    setDefault: async () => {},
    createApiClient: () => {
      throw new Error("Unused");
    },
    fetch: async (path, init) => {
      if (init?.method === "POST") sent.push(path);
      const headers = new Headers(init?.headers);
      headers.set("Authorization", `Bearer ${token}`);
      return app.request(path, { ...init, headers });
    },
    readJson: async (response) => {
      const body = await response.json();
      if (response.ok) return body;
      refused.push({ status: response.status, body });
      throw new Error(`HTTP ${response.status}`);
    },
    print: () => {},
    write: async () => {},
    error: () => {},
    json: () => {},
    jsonLine: () => {},
    table: () => {},
  };
  return { ctx, refused, sent };
};

const until = async (done: () => boolean | Promise<boolean>) => {
  const deadline = Date.now() + 20_000;
  while (!(await done())) {
    if (Date.now() > deadline) throw new Error("The prepared moment did not come");
    await Bun.sleep(20);
  }
};

suiteFor(
  "database",
  "nats",
  "valkey",
)("two people at one answer in the chat of a team", () => {
  useTestAppRegistry(["core", "assistant", "mail"]);
  const agents = prepareAgents();
  const chats: string[] = [];
  const state = mkdtempSync(join(tmpdir(), "cloud-team-chat-"));
  let anna: Person;
  let ben: Person;
  let agentId: string;

  const addPerson = async (name: string): Promise<Person> => {
    const id = await agents.addPerson(name);
    const user = await loadCurrentUser({ userId: id });
    if (!user) throw new Error("The prepared person is missing");
    const key = await serviceAccountCredentials.createUserApiToken({
      user,
      browserSignIn: await createTestBrowserSignIn(id),
      name: "Example program",
    });
    if (!key.ok) throw new Error("The prepared key is missing");
    return { id, session: await createTestSession(id), key: key.data.token };
  };

  beforeAll(async () => {
    await initializeTestPlatform();
    await settings.set("security.rate_limit_per_second", 100_000);
    [anna, ben] = [await addPerson("Anna Example"), await addPerson("Ben Example")];
    const grants = [anna, ben].map(({ id }) => ({ principal: { type: "user" as const, userId: id }, level: "read" as const }));
    agentId = (await agents.addTeam({ grants })).id;
  }, 60_000);
  afterAll(async () => {
    for (const id of chats) await sql`DELETE FROM ai.conversations WHERE id = ${id}::uuid`;
    await agents.cleanUp();
    rmSync(state, { recursive: true, force: true });
  }, 60_000);

  /** An answer for Anna that waits for these steps, as the worker leaves it. */
  const answerThatWaits = async (steps: { name: string; status: "awaiting_approval" | "awaiting_client" }[]) => {
    const chatId = await addChat({ agentId });
    chats.push(chatId);
    const user = await loadCurrentUser({ userId: anna.id });
    const text = "Please do it";
    const { turn } = await aiConversations.submitChatTurn({
      conversationId: chatId,
      asker: { storedPersonId: anna.id },
      modelId: "example",
      runConfig: { kind: "chat", input: text, actor: { kind: "user", user: user! }, toolSource: { kind: "none" } },
      userMessage: { role: "user", content: [{ type: "text", text }] },
    });
    const blocks: AiTurnBlock[] = [];
    let approvalId: string | undefined;
    for (const { name, status } of steps) {
      const client = status === "awaiting_client";
      if (!client) {
        const request = await approvals.request({
          appId: "mail",
          action: "draft.send",
          requester: { kind: "assistant_turn", appId: "assistant", ref: `${turn.id}/${name}` },
          subjectId: anna.id,
          approverUserId: anna.id,
          assurance: "standard",
          sentence: "Mail: Send draft",
          input: {},
          expiresInMs: 600_000,
        });
        if (!request.ok) throw new Error("The prepared approval is missing");
        approvalId = request.id;
      }
      await aiConversations.savePendingTurnAction({
        ...(client ? { frontendMode: "client" as const } : { approvalId }),
        turnId: turn.id,
        conversationId: chatId,
        callId: name,
        kind: client ? "client_tool" : "custom_approval",
        status: "pending",
        name,
        args: {},
        approvalScope: name,
        allowAlways: false,
        resolvedEvent: null,
      });
      blocks.push({
        id: `tool-${name}`,
        kind: "tool",
        callId: name,
        name,
        args: {},
        status,
        ...(client ? { frontendMode: "client" as const } : { approval: { allowAlways: false } }),
      });
    }
    await sql`UPDATE ai.turns SET status = 'waiting_for_action', live_blocks = ${JSON.stringify(blocks)}::text::jsonb
      WHERE id = ${turn.id}::uuid`;
    const [chat] = await sql<{ short_id: string }[]>`SELECT short_id FROM ai.conversations WHERE id = ${chatId}::uuid`;
    const conversationId = chat!.short_id;
    return {
      conversationId,
      turnId: turn.shortId,
      approvalId,
      at: `${AI_API}/conversations/${conversationId}/turns/${turn.shortId}`,
      waitsFor: async () =>
        (
          await sql<{ call_id: string }[]>`SELECT call_id FROM ai.pending_actions WHERE turn_id = ${turn.id}::uuid AND status = 'pending'
            ORDER BY created_at`
        ).map((action) => action.call_id),
    };
  };
  const post = (path: string, { token }: SignIn, body?: unknown) =>
    app.request(path, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  test("the server decides who answers a card, whatever the answer comes from", async () => {
    const answer = await answerThatWaits([{ name: SEND, status: "awaiting_approval" }]);
    const yes = { type: "approval_response", approved: true };
    const clicked = await post(`${answer.at}/actions/${SEND}`, { token: ben.session }, yes);
    const click = { status: clicked.status, body: await clicked.json() };
    expect(click.status).toBe(404);
    for (const token of [ben.session, ben.key]) {
      const { ctx, refused, sent } = cld({ token });
      const followed = streamAssistantTurn({
        ctx,
        conversationId: answer.conversationId,
        turnId: answer.turnId,
        approveTools: [SEND],
        signal: AbortSignal.timeout(20_000),
      });
      await expect(followed).rejects.toThrow("HTTP 404");
      // The program did answer, and the server told it the same as the page.
      expect({ sent, refused }).toEqual({ sent: [`${answer.at}/actions/${SEND}`], refused: [click] });
      expect(await approvals.get(answer.approvalId!)).toMatchObject({ status: "pending" });
      expect(await answer.waitsFor()).toEqual([SEND]);
    }
    const own = cld({ token: anna.key });
    const ended = new AbortController();
    const followed = streamAssistantTurn({
      ctx: own.ctx,
      conversationId: answer.conversationId,
      turnId: answer.turnId,
      approveTools: [SEND],
      signal: ended.signal,
    });
    await until(async () => (await answer.waitsFor()).length === 0);
    ended.abort();
    await followed;
    expect(own.refused).toEqual([]);
    expect(await approvals.get(answer.approvalId!)).toMatchObject({ status: "approved" });
  }, 60_000);

  const offered = async (answer: Awaited<ReturnType<typeof answerThatWaits>>, { key }: Person) => {
    const response = await app.request(`${AI_API}/conversations/${answer.conversationId}/pending-actions/${answer.turnId}`, {
      headers: { Authorization: `Bearer ${key}` },
    });
    expect(response.status).toBe(200);
    return ((await response.json()) as AiPendingTurnAction[]).map((action) => action.name);
  };

  test("a question of the answer stays in everybody's list", async () => {
    const answer = await answerThatWaits([
      { name: "local_bash", status: "awaiting_client" },
      { name: "survey", status: "awaiting_client" },
      { name: "text_editor", status: "awaiting_client" },
    ]);
    expect(await offered(answer, ben)).toEqual(["survey", "text_editor"]);
    expect(await offered(answer, anna)).toEqual(["local_bash", "survey", "text_editor"]);
  });

  test.each([
    { step: "local_write", result: { status: "completed", path: "/example/notes.md", mode: "create", size: 7 } },
    { step: "local_upload", result: { status: "completed", files: [], failed: [] } },
  ])(
    "a local step is offered only to the person whose message asked for it: $step",
    async ({ step, result }) => {
      const answer = await answerThatWaits([{ name: step, status: "awaiting_client" }]);
      expect(await offered(answer, ben)).toEqual([]);
      expect(await offered(answer, anna)).toEqual([step]);

      /** `cld` with the tools of a computer. `ran` holds the steps that it ran there. */
      const follow = (person: Person, folder: string) => {
        const program = cld({ token: person.key });
        const seen: string[] = [];
        const ran: string[] = [];
        const ended = streamAssistantTurn({
          ctx: program.ctx,
          conversationId: answer.conversationId,
          turnId: answer.turnId,
          signal: AbortSignal.timeout(30_000),
          onToolBlock: (block) => seen.push(`${block.name}: ${block.status}`),
          clientTools: {
            names: new Set([step]),
            receipts: new Map() as ClientCallReceipts,
            recovery: createLocalCallRecovery(program.ctx.options, join(state, answer.conversationId, folder)),
            run: async (call, signal, beforeEffect) => {
              if (beforeEffect && !(await beforeEffect(signal))) return null;
              ran.push(call.name);
              return result;
            },
          },
        });
        return { ...program, seen, ran, ended };
      };
      const bens = follow(ben, "ben");
      await until(() => bens.seen.length > 0);
      expect({ seen: bens.seen, ran: bens.ran, sent: bens.sent }).toEqual({ seen: [`${step}: running`], ran: [], sent: [] });
      expect(await answer.waitsFor()).toEqual([step]);

      const annas = follow(anna, "anna");
      await until(async () => (await answer.waitsFor()).length === 0);
      expect({ ran: annas.ran, sent: annas.sent, refused: annas.refused }).toEqual({
        ran: [step],
        sent: [`${answer.at}/actions/${step}`],
        refused: [],
      });

      // Ben's program goes on until the answer ends, and it ends without an error.
      expect((await post(`${answer.at}/abort`, { token: anna.session })).status).toBe(200);
      const [hisEnd] = await Promise.all([bens.ended, annas.ended]);
      expect(hisEnd).toMatchObject({ status: "aborted", error: null, turnId: answer.turnId });
      expect({ ran: bens.ran, refused: bens.refused }).toEqual({ ran: [], refused: [] });
    },
    60_000,
  );
});
