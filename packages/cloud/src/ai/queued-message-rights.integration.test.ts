import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { personalApiKeys } from "../../../../scripts/fixtures/personal-api-keys";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import "../../../../scripts/fixtures/authorization-preload";
import { sql } from "../runtime/clients";
import { useRegisteredTestApp } from "../services/identity/application.test-fixture";
import { createTestAppSession, createTestSession } from "../services/session/session.test-fixture";
import { defaultAgentId, prepareAgents } from "./agents/agents.test-fixture";
import { inBrowser } from "./agents/chat-access.test-fixture";
import * as messageQueue from "./message-queue";
import type { QueuedMessageRights } from "./queued-message-rights";
import { aiRoutes } from "./routes";
import { aiConversations } from "./store";

const ACTIONS = {
  edit: { method: "PATCH", path: "", body: { text: "Another text" } },
  "take back": { method: "POST", path: "/take-back" },
  "try again": { method: "POST", path: "/retry" },
  "send now": { method: "POST", path: "/send-now" },
  remove: { method: "DELETE", path: "" },
} as const;
type Action = keyof typeof ACTIONS;
type Origin = NonNullable<messageQueue.QueuedChatSubmission["runConfig"]["writerOrigin"]>;

/** Anna and David manage the team. Ben writes, and Clara uses the same chat. */
suiteFor(
  "database",
  "nats",
  "valkey",
)("the waiting messages of others", () => {
  const agents = prepareAgents();
  const people = {} as Record<"anna" | "ben" | "clara" | "david", string>;
  const headers = {} as Record<string, Record<string, string>>;
  let chat: { id: string; shortId: string };
  let agentId = "";
  useRegisteredTestApp("core", { kind: "signedIn" });
  let restore = () => {};

  beforeAll(async () => {
    // "Send now" and "Try again" wake the queue, which would take a message that the test still asks about.
    const drain = spyOn(messageQueue, "drainQueuedMessages").mockResolvedValue(undefined);
    restore = () => drain.mockRestore();
    for (const name of ["anna", "ben", "clara", "david"] as const) {
      const id = await agents.addPerson(`${name} Example`);
      people[name] = id;
      await defaultAgentId(id);
      const token = await createTestSession(id);
      const keys = await personalApiKeys(id, token);
      headers[name] = { cookie: `session_token=${token}` };
      headers[`${name}'s phone`] = { cookie: `session_token=${(await createTestAppSession(id)).token}` };
      headers[`${name}'s API key`] = keys.full;
    }
    // An agent always keeps somebody with "Manage", so David stays when Anna loses it.
    const grants = (["anna", "ben", "clara", "david"] as const).map((name) => ({
      principal: { type: "user" as const, userId: people[name] },
      level: name === "anna" || name === "david" ? ("admin" as const) : ("read" as const),
    }));
    const agent = await agents.addTeam({ grants });
    agentId = agent.id;
    chat = await aiConversations.createConversation({ asker: await inBrowser(people.ben), agentShortId: agent.shortId });
  }, 60_000);
  afterAll(async () => {
    restore();
    await agents.cleanUp();
  });

  /** A message that works with the rights of Ben and waits. He queued it in the browser or in the app on his phone. */
  const queue = async (origin: Origin, conversationId = chat.id, device: "browser" | "phone" = "browser") => {
    const browser = await inBrowser(people.ben);
    const asker = device === "browser" ? browser : { ...browser, actor: { ...browser.actor, sessionKind: "app" as const } };
    const id = crypto.randomUUID();
    const content = [{ type: "text" as const, text: "Quote for linen" }];
    await messageQueue.enqueueChatMessage(
      id,
      {
        conversationId,
        asker,
        modelId: "example",
        runConfig: { kind: "chat", input: "Quote for linen", actor: asker.actor, writerOrigin: origin, toolSource: { kind: "none" } },
        userMessage: { role: "user", content },
      },
      content,
    );
    return id;
  };
  const ofBen = (): Origin => ({ kind: "person", id: people.ben });
  const ORIGINS: Record<string, () => Origin> = {
    "written by Ben": ofBen,
    "written by his agent in another chat": () => ({ kind: "chat", id: "Chat01", turnId: "Turn01" }),
    "of his alarm": () => ({ kind: "wakeup", id: crypto.randomUUID(), scheduledAt: "2026-11-18T12:00:00.000Z" }),
    "of Code": () => ({ kind: "automation", id: "c_example1" }),
  };
  const act = (who: string, action: Action, id: string, chatId = chat.shortId) => {
    const { method, path, ...rest } = ACTIONS[action];
    return aiRoutes.request(`/conversations/${chatId}/queue/${id}${path}`, {
      method,
      headers: { ...headers[who], "content-type": "application/json", "accept-language": "en" },
      ...("body" in rest ? { body: JSON.stringify(rest.body) } : {}),
    });
  };
  const waits = async (id: string) =>
    (await sql`SELECT 1 FROM ai.queued_messages WHERE id = ${id}::uuid AND status = 'pending' AND content::text LIKE '%Quote for linen%'`)
      .length === 1;
  const listed = async (who: string, chatId = chat.shortId) => {
    const response = await aiRoutes.request(`/conversations/${chatId}/queue`, { headers: headers[who] });
    expect(response.status).toBe(200);
    return (await response.json()) as ({ id: string } & QueuedMessageRights)[];
  };
  const clear = () => sql`DELETE FROM ai.queued_messages WHERE conversation_id = ${chat.id}::uuid`;

  test("everybody else gets the same answer on every way, and the message waits on unchanged", async () => {
    const answers = new Set<string>();
    for (const [name, origin] of Object.entries(ORIGINS)) {
      const id = await queue(origin());
      const refused: [who: string, actions: Action[]][] = [
        ["clara", ["edit", "take back", "try again", "send now", "remove"]],
        ["clara's phone", ["edit", "take back", "try again", "send now", "remove"]],
        ["clara's API key", ["edit", "try again", "send now", "remove"]],
        ["anna", ["edit", "take back", "try again", "send now"]],
        ["anna's API key", ["edit", "try again", "send now"]],
      ];
      // Nobody has written what Code sends, so nobody can change it or send it ahead. Ben cannot remove it either.
      if (name === "of Code") refused.push(["ben", ["edit", "take back", "try again", "send now", "remove"]]);
      for (const [who, actions] of refused)
        for (const action of actions) {
          const response = await act(who, action, id);
          expect({ name, who, action, status: response.status }).toEqual({ name, who, action, status: 403 });
          answers.add(await response.text());
          expect({ name, who, action, waits: await waits(id) }).toEqual({ name, who, action, waits: true });
        }
      await clear();
    }
    expect(answers.size).toBe(1);
    expect([...answers][0]).toContain("Only the person who wrote this message");
    // A program never reaches the draft of a person, whoever wrote the message.
    const id = await queue(ofBen());
    const program = await act("clara's API key", "take back", id);
    expect(program.status).toBe(403);
    expect(await program.text()).toBe(await (await act("ben's API key", "take back", id)).text());
    await clear();
  }, 60_000);

  test("the writer can do everything with the own message, and whoever manages the agent removes every message", async () => {
    for (const [name, origin] of Object.entries(ORIGINS)) {
      const removers = name === "of Code" ? ["anna", "anna's API key"] : ["anna", "anna's API key", "ben", "ben's API key", "ben's phone"];
      for (const who of removers) {
        const id = await queue(origin());
        const response = await act(who, "remove", id);
        expect({ name, who, status: response.status }).toEqual({ name, who, status: 200 });
        expect(await waits(id)).toBe(false);
        // Again, as when the answer got lost: the message is gone, and nobody hears whose it was.
        expect((await act("clara", "remove", id)).status).toBe(404);
      }
    }
    for (const action of ["edit", "try again", "send now", "take back"] as const) {
      const id = await queue(ofBen());
      expect({ action, status: (await act("ben", action, id)).status }).toEqual({ action, status: 200 });
      await clear();
    }
  }, 60_000);

  test("what a program wrote for a person comes back into their draft, and the queue does not hold it any more", async () => {
    for (const [name, origin] of Object.entries(ORIGINS)) {
      if (name === "of Code") continue;
      const own = await aiConversations.createConversation({ asker: await inBrowser(people.ben) });
      const id = await queue(origin(), own.id);
      const back = await act("ben", "take back", id, own.shortId);
      expect({ name, status: back.status }).toEqual({ name, status: 200 });
      expect(((await back.json()) as { draft: { content: unknown } }).draft.content).toEqual([{ type: "text", text: "Quote for linen" }]);
      expect(await waits(id)).toBe(false);
      // Again, as when the answer got lost: the text does not stand there twice.
      expect((await act("ben", "take back", id, own.shortId)).status).toBe(404);
    }
  }, 60_000);

  test("the list says to each viewer what the routes let them do", async () => {
    for (const [name, origin] of Object.entries(ORIGINS)) {
      await queue(origin());
      const rights = async (who: string) => (await listed(who)).map(({ mayEdit, maySend, mayRemove }) => ({ mayEdit, maySend, mayRemove }));
      const own = name !== "of Code";
      expect({ name, ben: await rights("ben"), clara: await rights("clara"), anna: await rights("anna") }).toEqual({
        name,
        ben: [{ mayEdit: own, maySend: own, mayRemove: own }],
        clara: [{ mayEdit: false, maySend: false, mayRemove: false }],
        anna: [{ mayEdit: false, maySend: false, mayRemove: true }],
      });
      await clear();
    }
  });

  test("the list offers to send ahead on each device exactly what the routes send there", async () => {
    const own = await aiConversations.createConversation({ asker: await inBrowser(people.ben) });
    const chats = { "of a team": chat, "of one person": own };
    const clearBoth = () => sql`DELETE FROM ai.queued_messages WHERE conversation_id IN (${chat.id}::uuid, ${own.id}::uuid)`;
    for (const [kind, { id: chatId, shortId }] of Object.entries(chats))
      for (const [name, origin] of Object.entries(ORIGINS))
        for (const queuedIn of ["browser", "phone"] as const)
          for (const who of ["ben", "ben's phone", "ben's API key", ...(kind === "of a team" ? ["clara", "clara's phone"] : [])]) {
            const id = await queue(origin(), chatId, queuedIn);
            const offered = (await listed(who, shortId)).map((entry) => entry.maySend);
            // Each way gets a message of its own, because one that is sent waits no more.
            const sent = (await act(who, "send now", id, shortId)).status;
            await clearBoth();
            const retried = (await act(who, "try again", await queue(origin(), chatId, queuedIn), shortId)).status;
            await clearBoth();
            // The app sends only what was queued in the app. Nobody sends ahead what Code wrote for a team.
            const theirs = who.startsWith("ben") && (name !== "of Code" || kind === "of one person");
            const allowed = theirs && (who !== "ben's phone" || queuedIn === "phone");
            expect({ kind, name, queuedIn, who, offered, sent, retried }).toEqual({
              kind,
              name,
              queuedIn,
              who,
              offered: [allowed],
              sent: allowed ? 200 : 403,
              // Only what a person wrote can wait after a failure. Whoever may send the message hears that there is nothing to try.
              retried: !allowed ? 403 : name === "written by Ben" ? 200 : 404,
            });
          }
  }, 120_000);

  test("in the chat of one person, the page and every route agree on each message, and what Code wrote never becomes their words", async () => {
    const own = await aiConversations.createConversation({ asker: await inBrowser(people.ben) });
    const clearOwn = () => sql`DELETE FROM ai.queued_messages WHERE conversation_id = ${own.id}::uuid`;
    for (const [name, origin] of Object.entries(ORIGINS)) {
      const words = name !== "of Code";
      const expected: Record<Exclude<Action, "edit">, number> = {
        "take back": words ? 200 : 403,
        // Only what a person wrote can wait after a failure, and this is what the route tries again.
        "try again": name === "written by Ben" ? 200 : 404,
        "send now": 200,
        remove: 200,
      };
      for (const [action, status] of Object.entries(expected) as [Action, number][]) {
        const id = await queue(origin(), own.id);
        const [listedEntry] = await listed("ben", own.shortId);
        const { mayEdit, maySend, mayRemove } = listedEntry!;
        expect({ name, mayEdit, maySend, mayRemove }).toEqual({ name, mayEdit: words, maySend: true, mayRemove: true });
        expect({ name, action, status: (await act("ben", action, id, own.shortId)).status }).toEqual({ name, action, status });
        if (status === 403) expect(await waits(id)).toBe(true);
        await clearOwn();
      }
    }
    // Code keeps its words also on the way that changes them in place.
    const id = await queue(ORIGINS["of Code"]!(), own.id);
    expect((await act("ben", "edit", id, own.shortId)).status).toBe(403);
    expect(await waits(id)).toBe(true);
    const draft = await aiRoutes.request(`/conversations/${own.shortId}/draft`, { headers: headers.ben });
    expect(await draft.text()).not.toContain("Another text");
    await clearOwn();
  }, 60_000);

  test("somebody who loses Manage while the removal waits for the chat removes nothing", async () => {
    const id = await queue(ofBen());
    const level = (permission: "admin" | "read") => sql`UPDATE auth.access SET permission = ${permission}::auth.permission_level
      WHERE user_id = ${people.anna}::uuid AND id IN (SELECT access_id FROM ai.agent_access WHERE agent_id = ${agentId}::uuid)`;
    let removal: Promise<Response> | undefined;
    await sql.begin(async (tx) => {
      const [self] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      await tx`SELECT 1 FROM ai.conversations WHERE id = ${chat.id}::uuid FOR UPDATE`;
      removal = act("anna", "remove", id) as Promise<Response>;
      const blocked = () => sql`SELECT 1 FROM pg_stat_activity WHERE ${self!.pid}::int = ANY(pg_blocking_pids(pid))`;
      for (const deadline = Date.now() + 10_000; !(await blocked()).length; await Bun.sleep(10))
        if (Date.now() > deadline) throw new Error("The removal does not wait");
      await level("read");
    });
    expect((await removal!).status).toBe(403);
    expect(await waits(id)).toBe(true);
    await level("admin");
    expect((await act("anna", "remove", id)).status).toBe(200);
  }, 30_000);
});
