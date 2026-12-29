import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import * as ai from "@k2b/cloud/ai";
import * as live from "@k2b/cloud/ai/live";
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
  const identity = {
    ...testIdentity("55555555-5555-4555-8555-555555555555"),
    locale: "de",
    requestId: "former-project",
    origin: "http" as const,
  };
  const ownerUserId = identity.user.id;
  type Chat = { id: string; shortId: string };
  const chats = {} as Record<"newer" | "mine" | "lost" | "older" | "done" | "archived", Chat>;

  const project = async (name: string) => {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO ai.projects (short_id, name, instructions) VALUES (${testShortId()}, ${name}, 'Antworte in Reimen.') RETURNING id
    `;
    return row!.id;
  };

  beforeAll(async () => {
    database = await useMigratedDatabase("assistant_former_project");
    await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name)
      VALUES (${ownerUserId}::uuid, 'former-project', 'local', 'user', 'Former Project')`;
    // The person may still read the first Project. Nobody has access to the second one any more.
    const readable = await project("Messe Hannover");
    const [grant] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (user_id, permission) VALUES (${ownerUserId}::uuid, 'admin') RETURNING id`;
    await sql`INSERT INTO ai.project_access (project_id, access_id, short_id)
      VALUES (${readable}::uuid, ${grant!.id}::uuid, ${testShortId()})`;
    const closed = await project("Umzug Lager");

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
      const chat = await ai.aiConversations.createConversation({ ownerUserId, title });
      chats[key] = chat;
      for (const [position, message] of [
        { role: "user", content: [{ type: "text", text: `Frage zu ${title}` }] },
        { role: "assistant", content: [{ type: "text", text: `Antwort zu ${title}` }] },
      ].entries())
        await sql`INSERT INTO ai.messages (short_id, conversation_id, seq, kind, role, message)
          VALUES (${testShortId()}, ${chat.id}, ${position + 1}, 'message', ${message.role}, ${JSON.stringify(message)}::text::jsonb)`;
      await ai.writeAiConversationFile({
        conversationId: chat.id,
        ownerUserId,
        path: "/plan.txt",
        mediaType: "text/plain",
        bytes: new TextEncoder().encode(title),
        expectedVersion: null,
      });
      if (key === "done") await ai.aiConversations.setConversationDone({ conversationId: chat.id, ownerUserId, done: true });
      if (key === "archived") await ai.aiConversations.archiveConversation({ conversationId: chat.id, ownerUserId });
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
    );
  }, 120_000);
  afterAll(async () => {
    for (const spy of spies.splice(0)) spy.mockRestore();
    await sql.close();
    await database?.drop();
  });

  const request = (href: string) => {
    const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
    app.use("*", aiConfigRequestScope);
    app.use("*", async (c, next) => {
      c.set("actor", { kind: "user", user: identity.user, sessionKind: "app" });
      c.set("accessSubject", identity.accessSubject);
      c.set("credentialKind", "session");
      c.set("credentialScopes", []);
      c.set("user", identity.user);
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

  for (const [key, title, access] of [
    ["mine", "Standplan Halle 4", "with access to the Project"],
    ["lost", "Regalplan prüfen", "without access to the Project"],
    ["archived", "Umzugsfirmen vergleichen", "after it came back from the archive"],
  ] as const)
    test(`opens with its messages and files, ${access}`, async () => {
      const id = chats[key].shortId;
      // The archive offers to restore a chat, like for every other chat, and only then it opens.
      if (key === "archived") await ai.aiConversations.restoreConversation({ conversationId: chats[key].id, ownerUserId });
      const web = await read<AssistantWorkspaceProps>(`/app/assistant?conversation=${id}`, "initialConversations");
      const mobile = await read<AssistantPwaProps>(`/pwa/assistant/c/${id}`, "initialSidebar");
      for (const detail of [web.initialDetail, mobile.initialDetail]) {
        expect(detail?.conversation.title).toBe(title);
        expect(JSON.stringify(detail?.messages)).toContain(`Antwort zu ${title}`);
        expect(detail?.messages).toHaveLength(2);
      }
      expect(JSON.stringify(web.initialContext)).toContain("plan.txt");
      const file = await ai.readAiConversationFile({ conversationId: chats[key].id, ownerUserId, path: "/plan.txt" });
      expect(new TextDecoder().decode(file!.bytes)).toBe(title);
    });

  test("opens from an old address that names its Project too, and an old address of a Project opens the start", async () => {
    const old = await request(`/app/assistant?project=Prj001&conversation=${chats.lost.shortId}`);
    expect([old.status, old.headers.get("location")]).toEqual([302, `/app/assistant?conversation=${chats.lost.shortId}`]);
    const start = await request("/app/assistant?project=Prj001");
    expect([start.status, start.headers.get("location")]).toEqual([302, "/app/assistant"]);
  });
});
