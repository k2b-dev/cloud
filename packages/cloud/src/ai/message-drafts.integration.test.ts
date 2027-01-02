import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { websocket } from "hono/bun";
import { SignJWT } from "jose";
import { uniqueCallerAddress } from "../../../../scripts/fixtures/caller-address";
import { personalApiKeys } from "../../../../scripts/fixtures/personal-api-keys";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import type { Principal } from "../contracts/shared";
import { startLiveOutbox } from "../events/live";
import { sql } from "../runtime/clients";
import { type AuthContext, auth } from "../server";
import { requestCaller } from "../server/caller";
import { SIGN_IN_OF_A_PERSON } from "../server/in-person";
import type { RequestAuthority } from "../server/middleware/auth";
import { settleBackgroundIndexBuilds } from "../services/concurrent-index";
import { delegateSessionToAccount } from "../services/identity";
import { useRegisteredTestApp } from "../services/identity/application.test-fixture";
import { prepareIdentitySigner } from "../services/identity/key-ring";
import { getIdentityRuntimeConfig } from "../services/identity/runtime-config";
import { serviceAccountCredentials } from "../services/service-account-credentials";
import { serviceAccounts } from "../services/service-accounts";
import { createTestAppSession, createTestSession } from "../services/session/session.test-fixture";
import * as platformSettings from "../services/settings";
import { publicCloudOrigin } from "../shared/app-url";
import { prepareAgents } from "./agents/agents.test-fixture";
import { addChat, asAccount, inBrowser, passedOn } from "./agents/chat-access.test-fixture";
import { allowAudioModel, audioModel, record as recordIn, spoken } from "./dictations.test-fixture";
import { aiFileStore, loadAiConversationFileOverview } from "./files-store";
import { aiLive, aiLiveChannels } from "./live";
import { aiMessageDraftFileRoutes } from "./message-draft-file-routes";
import { aiMessageDraftRoutes } from "./message-draft-routes";
import { attach, draftOf, fileForm, writeDraft } from "./message-drafts.test-fixture";
import { aiAssignmentFixture, aiModelFixture, aiSettingsFixture } from "./model-fixture";
import { AI_SEPARATE_DRAFT_HEADERS } from "./protocol";
import { aiRecordingRoutes } from "./recording-routes";
import { aiRoutes } from "./routes";
import * as aiSettings from "./settings";
import { createAiShortId } from "./short-id";
import { aiConversations } from "./store";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("ai_message_drafts");
  afterAll(async () => {
    await settleBackgroundIndexBuilds();
    await sql.close();
    await database.drop();
  }, 60_000);
}
await import("../../../../scripts/fixtures/authorization-preload");

/** A text that stands in no answer except the one to the person who wrote it. */
const SECRET = "Unsent: walnut table for 480 euros";
const EMPTY = { content: [], revision: 0, updatedAt: null };

/**
 * Every way in which something reaches a chat with the rights of a person. `kind` is the sign-in that Cloud sees at the
 * request. The first ones arrive over HTTP; the others exist only inside Cloud, where another account or application acts.
 */
const WAYS = {
  browser: { inPerson: true, kind: "session" },
  "phone app": { inPerson: true, kind: "mobile" },
  "cld and other OAuth programs": { inPerson: false, kind: "oauth" },
  "OAuth program that may only read": { inPerson: false, kind: "oauth" },
  "personal API key": { inPerson: false, kind: "api_key" },
  "personal API key that may only write": { inPerson: false, kind: "api_key" },
  "service account with a key of its own": { inPerson: false, kind: "api_key" },
  "the person's own agent": { inPerson: false, kind: null },
  "service account on its own order": { inPerson: false, kind: null },
  "account beside a session": { inPerson: false, kind: null },
  "call that an application passed on": { inPerson: false, kind: null },
  "work that Cloud calls a session": { inPerson: false, kind: null },
} as const satisfies Record<string, { inPerson: boolean; kind: keyof typeof SIGN_IN_OF_A_PERSON | null }>;
type Way = keyof typeof WAYS;
const NAMES = Object.keys(WAYS) as Way[];

/** Fails to compile when a request can carry a credential that has no row above. */
const BY_CREDENTIAL = {
  session: ["browser", "phone app", "account beside a session", "work that Cloud calls a session"],
  oauth: ["cld and other OAuth programs", "OAuth program that may only read"],
  api_key: ["personal API key", "personal API key that may only write", "service account with a key of its own"],
  invocation: ["the person's own agent", "service account on its own order", "call that an application passed on"],
} as const satisfies Record<RequestAuthority["credentialKind"], readonly Way[]>;

suiteFor(
  "database",
  "valkey",
  "nats",
)("the text in the input of a chat belongs to the person who writes it", () => {
  useRegisteredTestApp("core", { kind: "signedIn" });
  const agents = prepareAgents();
  const headers = new Map<Way, Record<string, string>>();
  const authorities = new Map<Way, RequestAuthority>();
  const spies: { mockRestore(): void }[] = [];
  let anna: string;
  let accountId: string;
  let teamId: string;
  let origin: string;
  let live: ReturnType<typeof Bun.serve>;
  let stopOutbox: Awaited<ReturnType<typeof startLiveOutbox>> = null;

  /** The authority that the ordinary sign-in check puts on a request with these headers. */
  const signedIn = async (sent: Record<string, string>) => {
    let authority: RequestAuthority | undefined;
    const probe = new Hono<AuthContext>().get("/api/example", auth.requireRole("authenticated"), (c) => {
      authority = auth.getAuthority(c);
      return c.body(null, 204);
    });
    expect((await probe.request("/api/example", { headers: sent })).status).toBe(204);
    return authority!;
  };

  beforeAll(async () => {
    origin = publicCloudOrigin(await platformSettings.get<string>("app.url"));
    await platformSettings.set("security.rate_limit_per_second", 100_000);
    anna = await agents.addPerson("Anna Example");
    const sessionToken = await createTestSession(anna);
    const signer = await prepareIdentitySigner("oauth");
    const { issuer } = await getIdentityRuntimeConfig();
    const oauth = async (scope: string) => ({
      authorization: `Bearer ${await new SignJWT({ token_use: "access", client_id: "cloud-cli", id: anna, auth_epoch: 0, scope })
        .setProtectedHeader({ alg: "RS256", kid: signer.kid, typ: "JWT" })
        .setIssuer(issuer)
        .setAudience("cloud")
        .setSubject(anna)
        .setIssuedAt()
        .setExpirationTime("10m")
        .sign(signer.key)}`,
    });
    const keys = await personalApiKeys(anna, sessionToken);
    const [account] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind) VALUES ('Example robot', 'standalone')
      RETURNING id`;
    accountId = account!.id;
    const use = (principal: Principal) => ({ principal, level: "read" as const });
    teamId = (
      await agents.addTeam({ grants: [use({ type: "user", userId: anna }), use({ type: "service_account", serviceAccountId: accountId })] })
    ).id;
    const ownKey = await serviceAccountCredentials.createApiToken({
      serviceAccountId: accountId,
      name: "Example robot key",
      scopes: ["read", "write"],
    });
    if (!ownKey.ok) throw new Error(ownKey.error.message);
    headers.set("browser", { cookie: `session_token=${sessionToken}` });
    headers.set("phone app", { cookie: `pwa_session=${(await createTestAppSession(anna)).token}` });
    headers.set("cld and other OAuth programs", await oauth("read write"));
    headers.set("OAuth program that may only read", await oauth("read"));
    headers.set("personal API key", keys.full);
    headers.set("personal API key that may only write", keys.write);
    headers.set("service account with a key of its own", { authorization: `Bearer ${ownKey.data.token}` });
    for (const [way, sent] of headers) authorities.set(way, await signedIn(sent));

    const browser = await inBrowser(anna);
    const delegated = await serviceAccounts.createUserDelegated({ name: "Example helper", delegatedUserId: anna });
    if (!delegated.ok) throw new Error(delegated.error.message);
    authorities.set("the person's own agent", await asAccount((await agents.addPersonal(anna)).accountId, anna));
    authorities.set("service account on its own order", await asAccount(accountId));
    authorities.set("account beside a session", delegateSessionToAccount(browser, delegated.data));
    authorities.set("call that an application passed on", await passedOn(browser));
    authorities.set("work that Cloud calls a session", { ...browser, credentialProof: undefined });

    await sql`INSERT INTO ai.model_access_resources (model_id) VALUES ('mock-drafts')`;
    await sql`WITH entry AS (INSERT INTO auth.access (authenticated_only, permission) VALUES (true, 'read') RETURNING id)
      INSERT INTO ai.model_access (model_id, access_id) SELECT 'mock-drafts', id FROM entry`;
    await sql`WITH entry AS (INSERT INTO auth.access (service_account_id, permission) VALUES (${accountId}::uuid, 'read') RETURNING id)
      INSERT INTO ai.model_access (model_id, access_id) SELECT 'mock-drafts', id FROM entry`;
    await allowAudioModel("mock-audio");
    spies.push(
      spyOn(aiSettings, "readAiSettingsState").mockImplementation(async () =>
        aiSettingsFixture({
          profiles: [
            aiModelFixture({ id: "mock-drafts", modelId: "mock-drafts", providerId: "mock-drafts", model: "mock-drafts" }),
            audioModel("mock-audio"),
          ],
          assignments: [aiAssignmentFixture("balanced", "mock-drafts"), aiAssignmentFixture("audio", "mock-audio")],
        }),
      ),
    );
    live = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: new Hono().route("/api/ai/live", aiLive.routes(aiLiveChannels)).fetch,
      websocket,
    });
    await sql`DELETE FROM events.outbox WHERE kind = 'live' AND app_id = 'core'`;
    stopOutbox = await startLiveOutbox("core");
  }, 120_000);
  afterAll(async () => {
    await stopOutbox?.();
    await live?.stop(true);
    for (const spy of spies) spy.mockRestore();
  });

  /** Only Core's sign-in check stands in front of these routes, so a call from inside Cloud reaches them the same way. */
  const inside = (authority: RequestAuthority) =>
    new Hono<AuthContext>()
      .use(async (c, next) => {
        c.set("actor", authority.actor);
        c.set("accessSubject", authority.accessSubject);
        c.set("credentialKind", authority.credentialKind);
        c.set("credentialScopes", [...authority.scopes]);
        if (authority.credentialProof) c.set("credentialProof", authority.credentialProof);
        await next();
      })
      .route("/conversations", aiMessageDraftRoutes)
      .route("/conversations", aiMessageDraftFileRoutes)
      .route("/conversations", aiRecordingRoutes);
  const ask = async (way: Way, method: string, path: string, body?: unknown) => {
    const sent = headers.get(way);
    const init = {
      method,
      headers: {
        ...(body instanceof FormData ? {} : { "content-type": "application/json" }),
        "x-forwarded-for": uniqueCallerAddress(),
        origin,
        ...sent,
      },
      ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }),
    };
    const response = await (sent ? aiRoutes : inside(authorities.get(way)!)).request(path, init);
    const text = await response.text();
    return { status: response.status, text, json: () => JSON.parse(text) };
  };
  /** A chat of the person, or of a team for the ways in which the robot acts for itself: both may use that. */
  const chatOf = async (way: Way) => {
    const ownOrder = authorities.get(way)!.accessSubject.type === "service_account";
    const id = await addChat(ownOrder ? { agentId: teamId } : { userId: anna });
    return (await aiConversations.getConversationUnchecked({ conversationId: id }))!;
  };
  const stored = async (conversationId: string) => [
    ...(await sql`SELECT user_id, revision::int, content, updated_at FROM ai.message_drafts WHERE conversation_id = ${conversationId}::uuid`),
  ];
  const addMessage = (conversationId: string, text: string) => sql`
    INSERT INTO ai.messages (short_id, conversation_id, seq, kind, role, message)
    VALUES (${createAiShortId()}, ${conversationId}::uuid, 1, 'message', 'user',
      ${JSON.stringify({ role: "user", content: [{ type: "text", text }] })}::text::jsonb)`;

  test("every sign-in of Cloud and every kind of request has a row", async () => {
    expect([...authorities.keys()].sort()).toEqual([...NAMES].sort());
    expect(Object.values(BY_CREDENTIAL).flat().sort()).toEqual([...NAMES].sort());
    const signIns = NAMES.flatMap((way) => {
      const { kind } = WAYS[way];
      if (kind === null) return [];
      expect<string | undefined>(requestCaller(authorities.get(way)!).credential?.kind).toBe(kind);
      expect<boolean>(SIGN_IN_OF_A_PERSON[kind]).toBe(WAYS[way].inPerson);
      return [kind];
    });
    expect([...new Set(signIns)].sort()).toEqual(Object.keys(SIGN_IN_OF_A_PERSON).sort() as typeof signIns);
  });

  for (const way of NAMES) {
    const { inPerson } = WAYS[way];
    test(`${way}: ${inPerson ? "reads and saves the draft" : "learns nothing about the draft and cannot change it"}`, async () => {
      const chat = await chatOf(way);
      await writeDraft(chat.id, anna, SECRET);
      const before = await stored(chat.id);
      const path = `/conversations/${chat.shortId}/draft`;
      const read = await ask(way, "GET", path);
      const save = await ask(way, "PUT", path, { expectedRevision: 1, content: [{ type: "text", text: "Changed" }] });
      const back = await ask(way, "POST", `/conversations/${chat.shortId}/queue/${crypto.randomUUID()}/take-back`);
      if (inPerson) {
        expect([read.status, save.status, back.status]).toEqual([200, 200, 404]);
        expect(read.json()).toMatchObject({ content: [{ type: "text", text: SECRET }], revision: 1 });
        expect(save.json()).toMatchObject({ content: [{ type: "text", text: "Changed" }], revision: 2 });
        return;
      }
      // The same answer as for a chat without a draft: not even that there is one.
      expect(read.status).toBe(403);
      expect(read.json().code).toBe("draft_only_in_person");
      expect([403, 409]).toContain(save.status);
      expect(back.status).toBe(403);
      const without = await chatOf(way);
      expect((await ask(way, "GET", `/conversations/${without.shortId}/draft`)).text).toBe(read.text);
      expect(await stored(chat.id)).toEqual(before);
    });
  }

  test("the queue names the chat that a waiting message came from to its person, also with a key of theirs", async () => {
    const [chat, source] = [await chatOf("browser"), await chatOf("browser")];
    await sql`UPDATE ai.conversations SET title = 'Plans for spring' WHERE id = ${source.id}::uuid`;
    const origin = { kind: "chat", id: source.shortId, turnId: createAiShortId() };
    await sql`INSERT INTO ai.queued_messages (id, conversation_id, submission, content, origin)
      VALUES (${crypto.randomUUID()}::uuid, ${chat.id}::uuid, '{}'::jsonb, '[{"type":"text","text":"Example"}]'::jsonb,
        ${JSON.stringify(origin)}::text::jsonb)`;
    const names: Record<string, unknown> = {};
    for (const way of ["browser", "phone app", "cld and other OAuth programs", "personal API key"] as const)
      names[way] = (await ask(way, "GET", `/conversations/${chat.shortId}/queue`)).json()[0]?.origin.name;
    expect(names).toEqual({
      browser: "Plans for spring",
      "phone app": "Plans for spring",
      "cld and other OAuth programs": "Plans for spring",
      "personal API key": "Plans for spring",
    });
  });

  for (const way of NAMES) {
    const { inPerson } = WAYS[way];
    test(`${way}: ${inPerson ? "uploads, lists, reads and deletes a file of the draft" : "learns nothing about the files of the draft"}`, async () => {
      const chat = await chatOf(way);
      const files = () =>
        sql<
          { name: string }[]
        >`SELECT id, name, size::int, last_named_at FROM ai.message_draft_files WHERE conversation_id = ${chat.id}::uuid ORDER BY id`;
      const attached = await attach(chat.id, anna, "walnut.txt", SECRET);
      const before = [...(await files())];
      /** Every route of a file, for one that is there and one that is not. */
      const calls = async (shortId: string, id: string) => {
        const path = `/conversations/${shortId}/draft/files`;
        return [
          await ask(way, "GET", path),
          await ask(way, "GET", `${path}/${id}/content`),
          await ask(way, "PUT", `${path}/${crypto.randomUUID()}`, fileForm("other.txt", "Other")),
          await ask(way, "DELETE", `${path}/${id}`),
        ];
      };
      const answers = await calls(chat.shortId, attached.id);
      if (inPerson) {
        expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200, 200]);
        expect(answers[0]!.json()).toEqual({
          files: [{ id: attached.id, name: "walnut.txt", mediaType: "text/plain", size: SECRET.length }],
        });
        expect(answers[1]!.text).toBe(SECRET);
        expect(answers[2]!.json().file).toMatchObject({ name: "other.txt", size: 5 });
        expect((await files()).map((file) => file.name)).toEqual(["other.txt"]);
        return;
      }
      // The same words for every one of them: whether there is a chat or a file makes no difference.
      const nowhere = await calls(createAiShortId(), crypto.randomUUID());
      const words = (list: typeof answers) => list.map((answer) => `${answer.status} ${answer.text}`);
      expect(words(answers)).toEqual(words(nowhere));
      expect(answers.map((answer) => answer.status)).toEqual([403, 403, 403, 403]);
      expect(answers.slice(0, 2).map((answer) => answer.json().code)).toEqual(["draft_only_in_person", "draft_only_in_person"]);
      expect([...(await files())]).toEqual(before);
    });
  }

  const record = (conversationId: string, more: { mark?: number; done?: string } = {}) =>
    recordIn(conversationId, anna, { modelId: "mock-audio", ...more });
  const recordingsOf = async (conversationId: string) => [
    ...(await sql`SELECT short_id, user_id, status, disposition, keeps_sound, updated_at FROM ai.dictations
      WHERE conversation_id = ${conversationId}::uuid ORDER BY created_at, id`),
  ];
  const recordingForm = (operationId: string, mark = 0) => {
    const form = new FormData();
    form.append("operationId", operationId);
    form.append("file", new File([spoken(mark)], "dictation.wav", { type: "audio/wav" }));
    return form;
  };
  for (const way of NAMES) {
    const { inPerson } = WAYS[way];
    test(`${way}: ${inPerson ? "makes, lists, reads, saves and deletes a recording" : "learns nothing about a recording and cannot make one"}`, async () => {
      const chat = await chatOf(way);
      const recorded = await record(chat.id, { done: SECRET });
      const before = await recordingsOf(chat.id);
      /** Every route of a recording, for one that is there and one that is not. */
      const calls = async (shortId: string, id: string, operationId: string) => {
        const [dictations, recordings] = [`/conversations/${shortId}/dictations`, `/conversations/${shortId}/recordings`];
        return {
          "GET /dictations": await ask(way, "GET", dictations),
          "GET /dictations/:dictationId": await ask(way, "GET", `${dictations}/${id}`),
          "POST /dictations/:dictationId/apply": await ask(way, "POST", `${dictations}/${id}/apply`, { expectedRevision: 0, content: [] }),
          "POST /dictations/:dictationId/action": await ask(way, "POST", `${dictations}/${id}/action`, { action: "retry" }),
          "POST /dictations/discard": await ask(way, "POST", `${dictations}/discard`, { operationId }),
          "POST /dictations": await ask(way, "POST", dictations, recordingForm(crypto.randomUUID(), 1)),
          "GET /recordings": await ask(way, "GET", recordings),
          "GET /recordings/:recordingId/content": await ask(way, "GET", `${recordings}/${id}/content`),
          "DELETE /recordings/:recordingId": await ask(way, "DELETE", `${recordings}/${id}`),
        };
      };
      const answers = await calls(chat.shortId, recorded.id, recorded.operationId);
      // A new route of a recording fails here until somebody decides who may use it.
      const prefix = "/conversations/:conversationId";
      const routes = aiRoutes.routes.filter(({ method, path }) => method !== "ALL" && /\/(dictations|recordings)\b/.test(path));
      expect([...new Set(routes.map(({ method, path }) => `${method} ${path.slice(prefix.length)}`))].sort()).toEqual(
        Object.keys(answers).sort(),
      );
      if (inPerson) {
        expect(Object.entries(answers).filter(([, answer]) => answer.status !== 200)).toEqual([]);
        const made = answers["POST /dictations"].json();
        expect(answers["GET /dictations"].json().items).toMatchObject([{ id: recorded.id, status: "succeeded", disposition: "pending" }]);
        expect(answers["GET /dictations/:dictationId"].json()).toMatchObject({ text: SECRET });
        expect(answers["POST /dictations/:dictationId/apply"].json()).toMatchObject({
          disposition: "applied",
          draft: { content: [{ type: "text", text: SECRET }], revision: 1 },
        });
        expect(answers["POST /dictations/discard"].json()).toEqual({ disposition: "applied" });
        expect(answers["GET /recordings"].json().recordings).toMatchObject([{ id: made.id }, { id: recorded.id, size: 44 }]);
        expect(answers["GET /recordings/:recordingId/content"].text).toBe(new TextDecoder().decode(spoken()));
        expect(await recordingsOf(chat.id)).toMatchObject([
          { short_id: recorded.id, keeps_sound: false },
          { short_id: made.id, keeps_sound: true },
        ]);
        return;
      }
      // The same words for every one of them: whether there is a chat or a recording makes no difference.
      const nowhere = await calls(createAiShortId(), createAiShortId(), crypto.randomUUID());
      const words = (list: typeof answers) => Object.values(list).map((answer) => `${answer.status} ${answer.text}`);
      expect(words(answers)).toEqual(words(nowhere));
      for (const [route, answer] of Object.entries(answers)) {
        expect([route, answer.status]).toEqual([route, 403]);
        if (route.startsWith("GET")) expect(answer.json()).toMatchObject({ code: "draft_only_in_person" });
      }
      expect(await recordingsOf(chat.id)).toEqual(before);
    });
  }
  test("a page that is open since before the update gets the text with its answer, because it hears no news of it", async () => {
    const chat = await chatOf("browser");
    const recorded = await record(chat.id);
    const path = `/conversations/${chat.shortId}/dictations`;
    const sent = { origin, ...headers.get("browser") };
    const read = (more: Record<string, string> = {}) =>
      aiRoutes.request(path, { headers: { "x-forwarded-for": uniqueCallerAddress(), ...sent, ...more } });
    const status = async (answer: Response) => ((await answer.json()) as { items: { status: string }[] }).items.map((item) => item.status);
    // The page of today asks again when it hears the news.
    expect(await status(await read(AI_SEPARATE_DRAFT_HEADERS))).toEqual(["queued"]);
    let answered = false;
    const waiting = Promise.resolve(read()).finally(() => {
      answered = true;
    });
    await Bun.sleep(300);
    expect(answered).toBe(false);
    await sql`UPDATE ai.dictations SET status = 'succeeded', result = 'Memo' WHERE id = ${recorded.rowId}::uuid`;
    expect(await status(await waiting)).toEqual(["succeeded"]);
  });

  for (const way of NAMES.filter((name) => WAYS[name].kind !== null)) {
    const { inPerson } = WAYS[way];
    test(`${way}: ${inPerson ? "sends the draft" : "cannot send the draft"}, and a message of its own leaves the draft alone`, async () => {
      // An account without a person has no way into these routes at all.
      const refused = way === "OAuth program that may only read" || way === "service account with a key of its own";
      const chat = await chatOf(way);
      await writeDraft(chat.id, anna, SECRET);
      const before = await stored(chat.id);
      const path = `/conversations/${chat.shortId}/turns`;
      const sent = await ask(way, "POST", path, { key: crypto.randomUUID(), content: [{ type: "text", text: "Own words" }] });
      expect(sent.status, sent.text).toBe(refused ? 403 : 201);
      expect(await stored(chat.id)).toEqual(before);
      await sql`UPDATE ai.turns SET status = 'completed', completed_at = now() WHERE conversation_id = ${chat.id}::uuid`;
      const draft = await ask(way, "POST", path, { key: crypto.randomUUID(), draftRevision: 1 });
      expect(draft.status).toBe(inPerson ? 201 : 403);
      if (!inPerson) {
        expect(draft.text).not.toContain(SECRET);
        expect(await stored(chat.id)).toEqual(before);
        if (refused) return;
        // The person sends it. Then every version and every key gets the same words, also the ones that the message has.
        const key = crypto.randomUUID();
        const own = await ask("browser", "POST", path, { key, draftRevision: 1 });
        expect(own.status, own.text).toBe(201);
        for (const used of [key, crypto.randomUUID()])
          for (const draftRevision of [1, 2, 3]) {
            const answer = await ask(way, "POST", path, { key: used, draftRevision });
            expect([answer.status, answer.text]).toEqual([403, draft.text]);
          }
        // Nor does it send a file of the draft beside a text of its own, whether the file is there or not.
        const file = await attach(chat.id, anna, "walnut.txt", SECRET);
        for (const id of [file.id, crypto.randomUUID()]) {
          const content = [
            { type: "text", text: "Own words" },
            { ...file, id },
          ];
          const answer = await ask(way, "POST", path, { key: crypto.randomUUID(), content });
          expect([answer.status, answer.text]).toEqual([403, draft.text]);
        }
        const former = [1, 2, 3].map((draftRevision) => ask(way, "POST", path, { draftRevision }));
        const words = new Set((await Promise.all(former)).map((answer) => `${answer.status} ${answer.text}`));
        expect(words.size).toBe(1);
        expect([...words][0]).toMatch(/^409 .*client_outdated/);
        return;
      }
      expect(await stored(chat.id)).toMatchObject([{ user_id: anna, revision: 2, content: [] }]);
      const messages = await aiConversations.listMessages({ conversationId: chat.id });
      expect(messages.map((entry) => JSON.stringify(entry.message)).filter((message) => message.includes(SECRET))).toHaveLength(1);
    });
  }

  /** Every `draft` in an answer. Only at a single chat may one stand: the person's own, and a constant for everybody else. */
  const draftsIn = (value: unknown): unknown[] => {
    if (typeof value !== "object" || value === null) return [];
    return Object.entries(value).flatMap(([key, part]) => [...(key === "draft" ? [part] : []), ...draftsIn(part)]);
  };
  const samples = (path: string, chat: string) =>
    path.replace(/:conversationId(\{[^}]*\}+)?/g, chat).replace(/:\w+(\{[^}]*\}+)?/g, "11111111-1111-4111-8111-111111111111");
  /** Reads the start of an answer: a stream never ends. */
  const start = async (response: Response) => {
    if (!response.headers.get("content-type")?.includes("event-stream")) return response.text();
    const reader = response.body!.getReader();
    const { value } = await reader.read();
    await reader.cancel();
    return new TextDecoder().decode(value);
  };
  test("no answer that contains a chat contains its draft, except the person's own at a single chat", async () => {
    const reads = [...new Set(aiRoutes.routes.filter((route) => route.method === "GET").map((route) => route.path))].filter(
      (path) => !path.includes("*") && !/\/(draft|dictations|recordings)\b/.test(path),
    );
    expect(reads.length).toBeGreaterThan(25);
    for (const [way, sent] of headers) {
      const chat = await chatOf(way);
      await sql`UPDATE ai.conversations SET title = 'Linen quote' WHERE id = ${chat.id}::uuid`;
      await attach(chat.id, anna, "walnut.txt", SECRET);
      await writeDraft(chat.id, anna, SECRET);
      // The text of this one waits, and that of the other was inserted.
      const inserted = await record(chat.id, { done: SECRET });
      await sql`UPDATE ai.dictations SET disposition = 'applied' WHERE conversation_id = ${chat.id}::uuid`;
      const recordings = [inserted, await record(chat.id, { mark: 1, done: SECRET })];
      const named: string[] = [];
      const look = async (label: string, path: string, init: RequestInit = {}) => {
        const response = await aiRoutes.request(path, {
          ...init,
          headers: { "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress(), origin, ...sent },
          signal: AbortSignal.timeout(10_000),
        });
        const text = await start(response);
        const type = response.headers.get("content-type");
        const drafts = type?.includes("event-stream")
          ? draftsIn(text.split("\n").flatMap((line) => (line.startsWith("data: ") ? [JSON.parse(line.slice(6))] : [])))
          : type?.includes("json") && text
            ? draftsIn(JSON.parse(text))
            : [];
        if (WAYS[way].inPerson && ["/conversations/:conversationId", "/conversations/:conversationId/stream"].includes(label)) {
          // For a page that is open since before the update.
          expect(drafts, `${way}: ${label}`).toMatchObject([{ content: [{ type: "text", text: SECRET }], revision: 1 }]);
          named.push(label);
          return;
        }
        expect(text, `${way}: ${label}`).not.toContain("walnut");
        // Not even the person gets a recording with the files of the chat: its own routes give it to them.
        for (const { id } of recordings) expect(text, `${way}: ${label}`).not.toContain(id);
        expect(text, `${way}: ${label}`).not.toContain("draftRevision");
        for (const draft of drafts) expect(draft, `${way}: ${label}`).toEqual(EMPTY);
        if (text.includes(chat.shortId)) named.push(label);
      };
      for (const path of reads) {
        await look(path, samples(path, chat.shortId));
        // A search for the text finds nothing either.
        if (/page|search|conversations$/.test(path)) await look(`${path}?q`, `${samples(path, chat.shortId)}?q=walnut`);
      }
      // The walk really opened the chat: its page, a list and the stream name it. These routes refuse an account without a person.
      if (way !== "service account with a key of its own")
        expect(named).toEqual(expect.arrayContaining(["/conversations/:conversationId", "/conversations", "/conversations/page"]));
      if (way === "OAuth program that may only read") continue;
      const changes: [string, string, unknown?][] = [
        ["PATCH", "", { title: "Linen quote 2" }],
        ["POST", "/pin"],
        ["DELETE", "/pin"],
        ["PUT", "/done", { done: true }],
        ["POST", "/viewed"],
        ["POST", "/archive"],
        ["POST", "/restore"],
      ];
      for (const [method, path, body] of changes)
        await look(`${method} ${path}`, `/conversations/${chat.shortId}${path}`, {
          method,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
    }
  }, 120_000);

  test("the text for the model and the export of a chat do not contain the draft or a recording", async () => {
    const chat = await chatOf("browser");
    await addMessage(chat.id, "Which table fits?");
    await writeDraft(chat.id, anna, SECRET);
    const recorded = await record(chat.id, { done: SECRET });
    const seen = JSON.stringify([
      await aiFileStore.list({ conversationId: chat.id }),
      await loadAiConversationFileOverview(chat.id, { files: 100, groups: 100, looseWorkingFiles: 100 }),
      await aiConversations.getConversationUnchecked({ conversationId: chat.id }),
      await aiConversations.listMessages({ conversationId: chat.id }),
      await aiConversations.createSessionStore({ conversationId: chat.id }).load(),
    ]);
    expect(seen).toContain("Which table fits?");
    expect(seen).not.toContain("walnut");
    expect(seen).not.toContain(recorded.id);
  });

  // ---- live updates
  const BunWebSocket = WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => WebSocket;
  type Frame = { t: string; id?: string; data?: unknown; code?: string };
  const listen = async (way: Way) => {
    const frames: Frame[] = [];
    const socket = new BunWebSocket(`ws://127.0.0.1:${live.port}/api/ai/live`, {
      headers: { origin, "x-forwarded-for": uniqueCallerAddress(), ...headers.get(way) },
    });
    socket.onmessage = (message) => frames.push(JSON.parse(String(message.data)) as Frame);
    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve();
      socket.onerror = () => reject(new Error(`The live socket did not open for ${way}`));
    });
    for (const channel of ["draft", "user"]) socket.send(JSON.stringify({ t: "sub", id: channel, channel, scope: {} }));
    const until = async (condition: () => boolean) => {
      const deadline = performance.now() + 8_000;
      while (!condition()) {
        if (performance.now() > deadline) throw new Error(`${way} received only ${JSON.stringify(frames)}`);
        await Bun.sleep(20);
      }
    };
    await until(() => ["draft", "user"].every((id) => frames.some((frame) => frame.id === id)));
    return { socket, frames, until };
  };
  test("only the person's own sessions hear that a draft or a recording changed, on every way to the live connection", async () => {
    // What the other tests changed is no news here.
    await sql`DELETE FROM events.outbox WHERE kind = 'live' AND app_id = 'core'`;
    const chat = await chatOf("browser");
    const connected = new Map<Way, Awaited<ReturnType<typeof listen>>>();
    for (const way of headers.keys()) connected.set(way, await listen(way));
    const first = (way: Way, id: string) => connected.get(way)!.frames.find((frame) => frame.id === id)?.t;
    for (const way of connected.keys()) expect([way, first(way, "draft")]).toEqual([way, WAYS[way].inPerson ? "ready" : "revoked"]);
    /** The updates about this chat. */
    const news = (way: Way, id: string) =>
      connected
        .get(way)!
        .frames.flatMap((frame) => (frame.t === "event" && frame.id === id ? [frame.data] : []))
        .filter((data) => JSON.stringify(data).includes(chat.shortId));

    await writeDraft(chat.id, anna, SECRET);
    aiLive.wake();
    for (const way of ["browser", "phone app"] as const) await connected.get(way)!.until(() => news(way, "draft").length > 0);
    for (const way of ["browser", "phone app"] as const)
      expect(news(way, "draft")).toEqual([{ type: "ai.draft_changed", conversationId: chat.shortId, revision: 1 }]);
    await record(chat.id);
    aiLive.wake();
    for (const way of ["browser", "phone app"] as const) await connected.get(way)!.until(() => news(way, "draft").length > 1);
    for (const way of ["browser", "phone app"] as const)
      expect(news(way, "draft").slice(1)).toEqual([{ type: "ai.recordings_changed", conversationId: chat.shortId }]);
    // Something that everybody hears comes after it, so the others would have heard the draft by now.
    await sql`UPDATE ai.conversations SET title = 'Linen quote' WHERE id = ${chat.id}::uuid`;
    aiLive.wake();
    for (const [way, { frames, until, socket }] of connected) {
      if (way === "service account with a key of its own") {
        expect(JSON.stringify(frames)).not.toContain(chat.shortId);
      } else await until(() => news(way, "user").length > 0);
      if (!WAYS[way].inPerson) expect(JSON.stringify(frames)).not.toMatch(/draft_changed|recordings_changed/);
      // The draft is no change of the chat: no list reads itself again for it.
      expect(news(way, "user").length).toBeLessThanOrEqual(1);
      expect(JSON.stringify(frames)).not.toContain("walnut");
      socket.close();
    }
  }, 60_000);
  test("inside Cloud nothing that acts for the person gets the key of the draft updates", async () => {
    const viewer = (way: Way) => {
      const { actor, accessSubject, scopes } = authorities.get(way)!;
      return { id: way, actor, accessSubject, scopes };
    };
    const programs = NAMES.filter((way) => !WAYS[way].inPerson).map(viewer);
    for (const program of programs) expect(await aiLiveChannels.draft.keys({}, program)).toBeNull();
    const person = { ...viewer("browser"), inPerson: true as const };
    const [key] = (await aiLiveChannels.draft.keys({}, person))!;
    expect([...(await aiLiveChannels.draft.authorize(key!, [person, ...programs]))]).toEqual(["browser"]);
  });

  test("the right to write in the chat decides, also when it ends while somebody writes", async () => {
    const ben = await agents.addPerson("Ben Example");
    const team = await agents.addTeam({
      grants: [anna, ben].map((userId) => ({ principal: { type: "user", userId }, level: "read" })),
    });
    const chatWith = async (agentId: string) =>
      (await aiConversations.getConversationUnchecked({ conversationId: await addChat({ agentId }) }))!;
    const closed = await chatWith((await agents.addTeam()).id);
    expect((await ask("browser", "GET", `/conversations/${closed.shortId}/draft`)).status).toBe(404);
    const chat = await chatWith(team.id);
    const path = `/conversations/${chat.shortId}/draft`;
    // Two people write to the same agent, and neither sees the text of the other.
    expect((await ask("browser", "PUT", path, { expectedRevision: 0, content: [{ type: "text", text: SECRET }] })).status).toBe(200);
    await writeDraft(chat.id, ben, "The words of Ben");
    expect((await draftOf(chat.id, ben)).content).toEqual([{ type: "text", text: "The words of Ben" }]);
    expect((await draftOf(chat.id, anna)).content).toEqual([{ type: "text", text: SECRET }]);

    await sql`DELETE FROM auth.access WHERE user_id = ${anna}::uuid AND id IN (SELECT access_id FROM ai.agent_access WHERE agent_id = ${team.id}::uuid)`;
    const refused = await ask("browser", "PUT", path, { expectedRevision: 1, content: [{ type: "text", text: "More" }] });
    expect([refused.status, refused.json().code]).toEqual([404, "draft_not_found"]);
    expect((await ask("browser", "GET", path)).status).toBe(404);
    // What she wrote is still stored, word for word, and does not reach Ben.
    expect(await stored(chat.id)).toHaveLength(2);
  });

  test("a chat that a person may not open answers like one that does not exist, on every route of a chat", async () => {
    const ben = await agents.addPerson("Ben Example");
    const foreign = (await aiConversations.getConversationUnchecked({ conversationId: await addChat({ userId: ben }) }))!;
    await addMessage(foreign.id, "Which table fits?");
    await writeDraft(foreign.id, ben, SECRET);
    const [message] = await aiConversations.listMessages({ conversationId: foreign.id });
    const [uuid, turnId, revision] = [crypto.randomUUID(), createAiShortId(), 1];
    const content = [{ type: "text", text: "Example" }];
    const answer = { turnId, toolCallId: "call", blockId: "block" };
    /** What a route needs so that it looks for the chat: `?` starts a query, everything else is the body. */
    const needs: Record<string, unknown> = {
      "PUT /draft": { expectedRevision: 1, content },
      "PATCH ": { title: "Example" },
      "PUT /done": { done: true },
      "POST /turns": { key: uuid, content },
      "POST /turns/:turnId/steer": { message: "Example", clientRequestId: "example" },
      "POST /turns/:turnId/actions/:callId": { type: "approval_response", approved: true },
      "PATCH /queue/:messageId": { text: "Example" },
      "GET /messages/search": "?q=table",
      "PUT /messages/:messageId/feedback": { rating: "up" },
      "POST /messages/:messageId/retry": {},
      "POST /messages/:messageId/fork": {},
      "POST /compact": {},
      "POST /forms": { ...answer, values: {} },
      "POST /choices": { ...answer, ids: [] },
      "POST /maps/:mapId/action": { revision, command: { type: "location", destinationId: "a", point: { lat: 48, lon: 9 } } },
      "POST /wakeups": { at: new Date(Date.now() + 3_600_000).toISOString(), timezone: "Europe/Berlin", note: "Example" },
      "PATCH /wakeups/:wakeupId": { revision, note: "Example" },
      "DELETE /wakeups/:wakeupId": { revision },
      "POST /wakeups/:wakeupId/catch-up": { revision },
      "POST /dictations/discard": { operationId: uuid },
      "POST /dictations/:dictationId/apply": { expectedRevision: 1, content },
      "POST /dictations/:dictationId/action": { action: "retry" },
      "GET /files/content": "?path=/example.txt",
      "DELETE /files": "?path=/example.txt",
      "PUT /files/content": { path: "/example.txt", content: "Example" },
      "POST /files/rename": { from: "/example.txt", to: "/other.txt" },
    };
    const prefix = "/conversations/:conversationId";
    const routes = [
      ...new Set(
        aiRoutes.routes
          .filter(({ method, path }) => method !== "ALL" && path.startsWith(prefix))
          .map(({ method, path }) => `${method} ${path.slice(prefix.length)}`),
      ),
    ];
    expect(Object.keys(needs).filter((route) => !routes.includes(route))).toEqual([]);
    expect(routes.length).toBeGreaterThan(50);
    const different: string[] = [];
    for (const [way, sent] of headers)
      for (const route of routes) {
        const [method, path] = route.split(" ") as [string, string];
        const need = needs[route];
        const target = path
          .replace("/messages/:messageId", `/messages/${message!.shortId}`)
          .replace(/:(turnId|dictationId|recordingId)/, turnId)
          .replace(/:\w+/g, uuid);
        const ask = async (chat: string) => {
          const response = await aiRoutes.request(`/conversations/${chat}${target}${typeof need === "string" ? need : ""}`, {
            method,
            headers: { "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress(), origin, ...sent },
            ...(typeof need === "object" ? { body: JSON.stringify(need) } : {}),
            signal: AbortSignal.timeout(10_000),
          });
          return `${response.status} ${await start(response)}`;
        };
        const [theirs, nobodys] = [await ask(foreign.shortId), await ask(createAiShortId())];
        // A new route of a chat needs a row above when it refuses the request before it looks for the chat.
        if (way === "browser") expect(theirs, route).not.toMatch(/^400 /);
        if (theirs !== nobodys) different.push(`${way}: ${route}`);
      }
    expect(different).toEqual([]);
  }, 120_000);

  test("a draft ends with its chat and with its person", async () => {
    const [ben, chat] = [await agents.addPerson("Ben Example"), await chatOf("browser")];
    await writeDraft(chat.id, anna, SECRET);
    await sql`INSERT INTO ai.message_drafts (conversation_id, user_id, content, revision) VALUES (${chat.id}::uuid, ${ben}::uuid, '[]', 1)`;
    await sql`DELETE FROM auth.users WHERE id = ${ben}::uuid`;
    expect(await stored(chat.id)).toMatchObject([{ user_id: anna }]);
    await sql`DELETE FROM ai.conversations WHERE id = ${chat.id}::uuid`;
    expect(await stored(chat.id)).toHaveLength(0);
  });
  test("an archived chat keeps its draft, and nobody reads or changes it until it is restored", async () => {
    const chat = await chatOf("browser");
    await writeDraft(chat.id, anna, SECRET);
    await sql`UPDATE ai.conversations SET archived_at = now() WHERE id = ${chat.id}::uuid`;
    expect((await ask("browser", "GET", `/conversations/${chat.shortId}/draft`)).status).toBe(404);
    await sql`UPDATE ai.conversations SET archived_at = NULL WHERE id = ${chat.id}::uuid`;
    expect((await ask("browser", "GET", `/conversations/${chat.shortId}/draft`)).json()).toMatchObject({ revision: 1 });
  });

  test("an app can start a chat of the person with a text, and a program cannot", async () => {
    const body = { title: "From an app", draft: { content: [{ type: "text", text: SECRET }] } };
    const started = await ask("browser", "POST", "/conversations", body);
    expect(started.status).toBe(201);
    expect(started.json().draft).toMatchObject({ content: body.draft.content, revision: 1 });
    const draft = await ask("browser", "GET", `/conversations/${started.json().id}/draft`);
    expect(draft.json()).toMatchObject({ content: body.draft.content, revision: 1 });
    expect((await ask("cld and other OAuth programs", "POST", "/conversations", body)).status).toBe(403);
    expect((await ask("cld and other OAuth programs", "POST", "/conversations", { title: "From cld" })).status).toBe(201);
  });
  test("a copy of a chat takes the draft of the person who copies it, and no program gets one that way", async () => {
    const chat = await chatOf("browser");
    const ben = await agents.addPerson("Ben Example");
    await addMessage(chat.id, "First");
    await writeDraft(chat.id, anna, SECRET);
    await sql`INSERT INTO ai.message_drafts (conversation_id, user_id, content, revision)
      VALUES (${chat.id}::uuid, ${ben}::uuid, '[{"type":"text","text":"The words of Ben"}]', 3)`;
    const [message] = await aiConversations.listMessages({ conversationId: chat.id });
    const copy = async (way: Way) => {
      const answer = await ask(way, "POST", `/conversations/${chat.shortId}/messages/${message!.shortId}/fork`, {});
      const { id, draft } = answer.json().conversation;
      if (WAYS[way].inPerson) expect(draft).toMatchObject({ content: [{ type: "text", text: SECRET }], revision: 1 });
      else expect(draft).toEqual(EMPTY);
      const copied = (await aiConversations.getConversationByShortId({ shortId: id, asker: { storedPersonId: anna } }))!.id;
      expect([await recordingsOf(copied), await aiFileStore.list({ conversationId: copied })]).toEqual([[], []]);
      return stored(copied);
    };
    // An open recording and an inserted one stay behind, whoever copies the chat.
    const inserted = await record(chat.id, { done: "Inserted" });
    await sql`UPDATE ai.dictations SET disposition = 'applied' WHERE id = ${inserted.rowId}::uuid`;
    await record(chat.id, { mark: 1 });
    expect(await copy("browser")).toMatchObject([{ user_id: anna, revision: 1, content: [{ type: "text", text: SECRET }] }]);
    expect(await copy("cld and other OAuth programs")).toEqual([]);
    expect(await stored(chat.id)).toHaveLength(2);
    expect(await recordingsOf(chat.id)).toHaveLength(2);
  });
});
