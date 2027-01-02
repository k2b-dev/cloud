import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import * as ai from "@k2b/cloud/ai";
import * as live from "@k2b/cloud/ai/live";
import * as aiServer from "@k2b/cloud/ai/server";
import * as capabilityServer from "@k2b/cloud/capabilities/server";
import type { CloudRuntime } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import * as rail from "@k2b/cloud/services/rail-snapshot";
import { Hono } from "hono";
import { registerSsrTestPlugin } from "../../../../../packages/ui/test/ssr-test-plugin";
import { aiConfigRequestScope } from "../../../../../scripts/fixtures/ai-config-scope";
import { islandProps } from "../../../../../scripts/fixtures/island-props";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { testShortId } from "../../../../../scripts/fixtures/test-short-id";
import { assistantCapabilities } from "./capabilities";
import { requireToolChat } from "./chat-code/chat-access";
import { chatFiles } from "./chat-code/file-transfer";
import { httpService } from "./chat-code/http-service";
import { authorizeRuntimeScope } from "./chat-code/runtime-scope";
import { testIdentity } from "./chat-code/test-identity";
import type { AssistantWorkspaceProps } from "./frontend/assistant-workspace";
import type { AssistantPwaProps } from "./pwa/AssistantPwa.island";

// Projects are gone for people, but the chats that were started in one stay (#7307). No screen can put a chat into a
// Project any more, so the rows are written into the database here.
const root = mkdtempSync(join(tmpdir(), "assistant-former-project-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: page } = await import("./frontend/page");
const phone = await import("./pwa/page");

const spies: { mockRestore(): void }[] = [];

// The installation's time zone is a cached Core setting.
suiteFor("database", "valkey")("a chat that was started in a Project", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  const person = (id: string) => ({ ...testIdentity(id), locale: "de", requestId: "former-project", origin: "http" as const });
  const identity = person("55555555-5555-4555-8555-555555555555");
  const ownerUserId = identity.user.id;
  /** May read the same Project as the owner, which gives no right to the owner's chats. */
  const member = person("66666666-6666-4666-8666-666666666666");
  const stranger = person("77777777-7777-4777-8777-777777777777");
  const projects = {} as Record<"readable" | "closed", string>;
  type Chat = { id: string; shortId: string };
  const chats = {} as Record<"newer" | "mine" | "lost" | "older" | "done" | "archived", Chat>;

  /** Everything a Project holds. None of these words stands in a chat. */
  const project = async (name: string) => {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO ai.projects (short_id, name, instructions) VALUES (${testShortId()}, ${name}, 'Antworte in Reimen.') RETURNING id
    `;
    const id = row!.id;
    await sql`INSERT INTO ai.project_knowledge (short_id, project_id, title, content)
      VALUES (${testShortId()}, ${id}::uuid, 'Hausregeln', 'Lieferung nur vormittags.')`;
    await sql`INSERT INTO ai.project_files (short_id, project_id, path, media_type, bytes, size)
      VALUES (${testShortId()}, ${id}::uuid, 'vertrag.txt', 'text/plain', convert_to('Vertragsstrafe', 'UTF8'), 14)`;
    await sql`INSERT INTO ai.project_resource_refs (short_id, project_id, resource_type, resource_id, label)
      VALUES (${testShortId()}, ${id}::uuid, 'spaces.space', 'Spc001', 'Packliste')`;
    return id;
  };
  const ofProject = /Messe Hannover|Umzug Lager|Reimen|Hausregeln|vormittags|vertrag\.txt|Vertragsstrafe|Packliste/;

  beforeAll(async () => {
    database = await useMigratedDatabase("assistant_former_project");
    await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name)
      VALUES (${ownerUserId}::uuid, 'former-project', 'local', 'user', 'Former Project'),
        (${member.user.id}::uuid, 'member', 'local', 'user', 'Member'),
        (${stranger.user.id}::uuid, 'stranger', 'local', 'user', 'Stranger')`;
    // The person may still read the first Project. Nobody has access to the second one any more.
    const readable = await project("Messe Hannover");
    for (const [userId, permission] of [
      [ownerUserId, "admin"],
      [member.user.id, "write"],
    ] as const) {
      const [grant] = await sql<{ id: string }[]>`
        INSERT INTO auth.access (user_id, permission) VALUES (${userId}::uuid, ${permission}) RETURNING id`;
      await sql`INSERT INTO ai.project_access (project_id, access_id, short_id)
        VALUES (${readable}::uuid, ${grant!.id}::uuid, ${testShortId()})`;
    }
    const closed = await project("Umzug Lager");
    Object.assign(projects, { readable, closed });

    for (const [index, [key, title, projectId]] of (
      [
        ["older", "Reisekosten Mai", null],
        ["lost", "Regalplan prüfen", closed],
        ["mine", "Standplan Halle 4", readable],
        ["newer", "Angebot Berger", null],
        ["done", "Standbau abgerechnet", readable],
        ["archived", "Umzugsfirmen vergleichen", closed],
      ] as const
    ).entries()) {
      const chat = await ai.aiConversations.createConversation({ asker: { storedPersonId: ownerUserId }, title });
      chats[key] = chat;
      for (const [position, message] of [
        { role: "user", content: [{ type: "text", text: `Frage zu ${title}` }] },
        { role: "assistant", content: [{ type: "text", text: `Antwort zu ${title}` }] },
      ].entries())
        await sql`INSERT INTO ai.messages (short_id, conversation_id, seq, kind, role, message)
          VALUES (${testShortId()}, ${chat.id}, ${position + 1}, 'message', ${message.role}, ${JSON.stringify(message)}::text::jsonb)`;
      await ai.writeAiConversationFile({
        conversationId: chat.id,
        asker: { storedPersonId: ownerUserId },
        path: "/plan.txt",
        mediaType: "text/plain",
        bytes: new TextEncoder().encode(title),
        expectedVersion: null,
      });
      if (key === "done")
        await ai.aiConversations.setConversationDone({ conversationId: chat.id, asker: { storedPersonId: ownerUserId }, done: true });
      if (key === "archived")
        await ai.aiConversations.archiveConversation({ conversationId: chat.id, asker: { storedPersonId: ownerUserId } });
      // A chat that nobody used for a week counts as done, so the ages are hours by the database's clock.
      await sql`UPDATE ai.conversations SET project_id = ${projectId}::uuid,
        last_used_at = now() - ${10 - index} * interval '1 hour' WHERE id = ${chat.id}`;
    }
    spies.push(
      spyOn(capabilityServer, "invokeCapabilityWithDataSchema").mockImplementation(async (invocation, schema) => {
        for (const empty of [
          { items: [], nextCursor: null },
          { items: [], count: 0 },
        ]) {
          const parsed = schema.safeParse(empty);
          if (parsed.success) return { ok: true, data: { data: parsed.data } };
        }
        throw new Error(`no empty answer fits ${invocation.capabilityId}`);
      }),
      spyOn(rail, "readRailSnapshot").mockResolvedValue({
        revision: 0,
        visibility: {},
        shortcuts: [],
        showNames: true,
        managedShortcuts: [],
      }),
      spyOn(live.aiLive, "cursor").mockResolvedValue("s6t.cloud-live-core.0"),
      // No Core runs here to answer for the recordings of a chat.
      spyOn(aiServer, "readRecordings").mockResolvedValue([]),
    );
  }, 120_000);
  afterAll(async () => {
    for (const spy of spies.splice(0)) spy.mockRestore();
    await sql.close();
    await database?.drop();
  });

  const request = (href: string, as = identity) => {
    const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
    app.use("*", aiConfigRequestScope);
    app.use("*", async (c, next) => {
      c.set("actor", { kind: "user", user: as.user, sessionKind: "app" });
      c.set("accessSubject", as.accessSubject);
      c.set("credentialKind", "session");
      c.set("credentialScopes", []);
      c.set("user", as.user);
      c.set("runtime", { apps: [] });
      await next();
    });
    app.get("/app/assistant", ...page);
    app.get("/pwa/assistant", ...phone.startPage);
    app.get("/pwa/assistant/chats", ...phone.allChatsPage);
    app.get("/pwa/assistant/archive", ...phone.allChatsPage);
    app.get("/pwa/assistant/c/:chat", ...phone.chatPage);
    return app.request(`https://cloud.example.test${href}`);
  };
  /** The props of the page's one island that knows this person's chats. */
  const read = async <T>(href: string, key: keyof T): Promise<T> => {
    const response = await request(href);
    expect(response.status).toBe(200);
    const found = islandProps(await response.text()).islands.find(
      (island) => typeof island.props === "object" && island.props !== null && key in island.props,
    );
    if (!found) throw new Error(`no island with ${String(key)}`);
    return found.props as T;
  };
  /** The grant that a former Project still stores for this person. No code of the product asks for it any more. */
  const mayOpenProject = async (projectId: string, as: typeof identity) =>
    (
      await sql`SELECT 1 FROM ai.project_access JOIN auth.access ON access.id = project_access.access_id
        WHERE project_access.project_id = ${projectId}::uuid AND access.user_id = ${as.user.id}::uuid`
    ).length > 0;
  const ids = (...keys: (keyof typeof chats)[]) => keys.map((key) => chats[key].shortId);
  const context = { ...identity, signal: new AbortController().signal };

  test("stands in the list of the Assistant at its place in time, and the done one among the done", async () => {
    const props = await read<AssistantWorkspaceProps>("/app/assistant", "initialConversations");
    expect(props.initialConversations.map((chat) => chat.id)).toEqual(ids("newer", "mine", "lost", "older", "done"));
    expect(props.initialDoneCount).toBe(1);
    expect(props.initialCounts?.hasArchived).toBe(true);
  });

  test("stands on the phone in the start, in all chats and in the archive", async () => {
    const start = await read<AssistantPwaProps>("/pwa/assistant", "initialSidebar");
    expect(start.initialSidebar?.conversations.map((chat) => chat.id)).toEqual(ids("newer", "mine", "lost", "older", "done"));
    const all = await read<AssistantPwaProps>("/pwa/assistant/chats", "initialAll");
    expect(all.initialAll?.page?.items.map((chat) => chat.id).sort()).toEqual(ids("newer", "mine", "lost", "older", "done").sort());
    expect(all.initialAll?.archived).toBe(1);
    const archive = await read<AssistantPwaProps>("/pwa/assistant/archive", "initialAll");
    expect(archive.initialAll?.page?.items.map((chat) => chat.id)).toEqual(ids("archived"));
  });

  test("is found in search and read as a preview, without a word about its Project", async () => {
    const search = assistantCapabilities.queries["chat.search"];
    const find = async (query: string) => {
      const result = await search.run(search.input.parse({ query, tags: [], limit: 10 }), context);
      if (!result.ok) throw new Error("search failed");
      return result.data.data.map((view) => view.ref);
    };
    expect(await find("Standplan")).toEqual([{ type: "assistant.chat", id: chats.mine.shortId }]);
    expect(await find("Regalplan")).toEqual([{ type: "assistant.chat", id: chats.lost.shortId }]);
    // The name of a Project finds nothing.
    expect(await find("Hannover")).toEqual([]);

    const preview = assistantCapabilities.queries["chat.read"];
    for (const chat of [chats.mine, chats.lost]) {
      const result = await preview.run(preview.input.parse({ id: chat.shortId }), context);
      if (!result.ok) throw new Error("preview failed");
      expect(result.data.data.latestAnswer).toStartWith("Antwort zu");
      expect(JSON.stringify(result.data)).not.toMatch(/Messe Hannover|Umzug Lager|proje[ck]t/i);
    }
  });

  const secret = {
    name: "crm",
    origin: "https://api.example.com",
    header: "authorization",
    prefix: "Bearer ",
    value: "made-up-value",
    expectedRevision: null,
  };
  /** Every way to what a chat holds, by its public and its internal id. */
  const refused = async (chat: Chat, as: typeof identity) => {
    for (const id of [chat.id, chat.shortId]) {
      const plan = { scope: "chat" as const, id, path: "/plan.txt" };
      await expect(requireToolChat(id, as, "code_run", "read")).rejects.toMatchObject({ code: "ACCESS_DENIED" });
      await expect(chatFiles.list(plan, as)).rejects.toMatchObject({ code: "ACCESS_DENIED" });
      await expect(chatFiles.read(plan, as)).rejects.toMatchObject({ code: "ACCESS_DENIED" });
      await expect(chatFiles.destination(plan, null, as)).rejects.toMatchObject({ code: "ACCESS_DENIED" });
      await expect(authorizeRuntimeScope({ conversationId: id }, as)).rejects.toMatchObject({ code: "ACCESS_DENIED" });
      await expect(httpService.list({ conversationId: id }, as)).rejects.toMatchObject({ code: "HTTP_DENIED" });
      await expect(httpService.save({ conversationId: id }, secret, as)).rejects.toMatchObject({ code: "HTTP_DENIED" });
    }
  };

  for (const [who, as] of [
    ["another member of the Project", member],
    ["a stranger", stranger],
  ] as const)
    test(`gives ${who} nothing: no page, no preview, no file, no run and no secret`, async () => {
      expect(await mayOpenProject(projects.readable, as)).toBe(as === member);
      const preview = assistantCapabilities.queries["chat.read"];
      for (const chat of [chats.mine, chats.lost]) {
        for (const href of [`/app/assistant?conversation=${chat.shortId}`, `/pwa/assistant/c/${chat.shortId}`]) {
          const response = await request(href, as);
          expect({ href, status: response.status }).toEqual({ href, status: 404 });
          expect(await response.text()).not.toMatch(/Standplan|Regalplan/);
        }
        const result = await preview.run(preview.input.parse({ id: chat.shortId }), { ...context, ...as });
        expect(result.ok).toBe(false);
        await refused(chat, as);
      }
    });

  for (const [key, access] of [
    ["mine", "with access to the Project"],
    ["lost", "without access to the Project"],
  ] as const)
    test(`gives its owner the chat and its own files, but nothing of the Project, ${access}`, async () => {
      const chat = chats[key];
      const projectId = projects[key === "mine" ? "readable" : "closed"];
      expect(await mayOpenProject(projectId, identity)).toBe(key === "mine");
      const plan = { scope: "chat" as const, id: chat.shortId, path: "/plan.txt" };
      expect((await requireToolChat(chat.shortId, identity, "code_run", "use")).id).toBe(chat.id);
      expect((await chatFiles.list(plan, identity)).items.map((file) => file.path)).toEqual(["/plan.txt"]);
      const file = await chatFiles.read(plan, identity);
      expect(new TextDecoder().decode(file!.bytes)).toStartWith(key === "mine" ? "Standplan" : "Regalplan");
      expect((await authorizeRuntimeScope({ conversationId: chat.shortId }, identity)).scope.conversationId).toBe(chat.id);
      await httpService.save({ conversationId: chat.shortId }, secret, identity);
      expect((await httpService.list({ conversationId: chat.shortId }, identity)).map((entry) => entry.name)).toEqual(["crm"]);

      // A stored address of a file in the Project reaches nothing. Paths in a Project had no slash at their start; with
      // one, every path is refused for its form alone.
      const stored = JSON.parse(JSON.stringify({ scope: "project", id: projectId, path: "vertrag.txt" }));
      await expect(chatFiles.list(stored, identity)).rejects.toMatchObject({ code: "INVALID_INPUT" });
      await expect(chatFiles.read(stored, identity)).rejects.toMatchObject({ code: "INVALID_INPUT" });
      await expect(
        chatFiles.copy({ ...stored, version: "1" }, { ...plan, path: "/kopie.txt" }, null, identity, new AbortController().signal),
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      for (const href of [`/app/assistant?conversation=${chat.shortId}`, `/pwa/assistant/c/${chat.shortId}`]) {
        const response = await request(href);
        expect(response.status).toBe(200);
        expect(await response.text()).not.toMatch(ofProject);
      }
    });

  test("stays refused to its owner while it is archived or its tools are limited", async () => {
    const chat = chats.lost;
    await ai.aiConversations.archiveConversation({ conversationId: chat.id, asker: { storedPersonId: ownerUserId } });
    try {
      await refused(chat, identity);
    } finally {
      await ai.aiConversations.restoreConversation({ conversationId: chat.id, asker: { storedPersonId: ownerUserId } });
    }
    await sql`UPDATE ai.conversations SET allowed_tools = ARRAY['read_file'] WHERE id = ${chat.id}::uuid`;
    try {
      await expect(requireToolChat(chat.id, identity, "code_run", "use")).rejects.toMatchObject({ code: "ACCESS_DENIED" });
      expect((await requireToolChat(chat.id, identity, "read_file", "use")).id).toBe(chat.id);
      await expect(authorizeRuntimeScope({ conversationId: chat.id }, identity)).rejects.toMatchObject({ code: "ACCESS_DENIED" });
      await expect(httpService.list({ conversationId: chat.id }, identity)).rejects.toMatchObject({ code: "HTTP_DENIED" });
    } finally {
      await sql`UPDATE ai.conversations SET allowed_tools = NULL WHERE id = ${chat.id}::uuid`;
    }
    expect((await requireToolChat(chat.id, identity, "code_run", "use")).id).toBe(chat.id);
  });

  for (const [key, title, access] of [
    ["mine", "Standplan Halle 4", "with access to the Project"],
    ["lost", "Regalplan prüfen", "without access to the Project"],
    ["archived", "Umzugsfirmen vergleichen", "after it came back from the archive"],
  ] as const)
    test(`opens with its messages and files, ${access}`, async () => {
      const id = chats[key].shortId;
      // The archive offers to restore a chat, like for every other chat, and only then it opens.
      if (key === "archived")
        await ai.aiConversations.restoreConversation({ conversationId: chats[key].id, asker: { storedPersonId: ownerUserId } });
      const web = await read<AssistantWorkspaceProps>(`/app/assistant?conversation=${id}`, "initialConversations");
      const mobile = await read<AssistantPwaProps>(`/pwa/assistant/c/${id}`, "initialSidebar");
      for (const detail of [web.initialDetail, mobile.initialDetail]) {
        expect(detail?.conversation.title).toBe(title);
        expect(JSON.stringify(detail?.messages)).toContain(`Antwort zu ${title}`);
        expect(detail?.messages).toHaveLength(2);
      }
      expect(JSON.stringify(web.initialContext)).toContain("plan.txt");
      const file = await ai.readAiConversationFile({
        conversationId: chats[key].id,
        asker: { storedPersonId: ownerUserId },
        path: "/plan.txt",
      });
      expect(new TextDecoder().decode(file!.bytes)).toBe(title);
    });

  test("opens from an old address that names its Project too, and an old address of a Project opens the start", async () => {
    const old = await request(`/app/assistant?project=Prj001&conversation=${chats.lost.shortId}`);
    expect([old.status, old.headers.get("location")]).toEqual([302, `/app/assistant?conversation=${chats.lost.shortId}`]);
    const start = await request("/app/assistant?project=Prj001");
    expect([start.status, start.headers.get("location")]).toEqual([302, "/app/assistant"]);
  });
});
