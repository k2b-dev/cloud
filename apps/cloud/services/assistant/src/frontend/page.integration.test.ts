import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import * as ai from "@k2b/cloud/ai";
import * as live from "@k2b/cloud/ai/live";
import * as capabilityServer from "@k2b/cloud/capabilities/server";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import * as rail from "@k2b/cloud/services/rail-snapshot";
import { Hono } from "hono";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import { aiConfigRequestScope } from "../../../../../../scripts/fixtures/ai-config-scope";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { databaseSuite, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";

// The statements one server load of Gustav's page costs, against a migrated database: the first view of an open chat
// is read in one go (the sidebar's bounded page, the chat, its timeline and context, its tabs), never per row. Core's
// Code queries go through capabilities (no SQL of Gustav's), the shell's rail and the live cursor are not the page's.
const root = mkdtempSync(join(tmpdir(), "assistant-page-integration-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: handler } = await import("./page");

const suite = databaseSuite();
const spies: { mockRestore(): void }[] = [];

suite("Gustav's page on the server", () => {
  let user: User;
  let open = "";

  beforeAll(async () => {
    await useMigratedDatabase("assistant_page");
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, mail, given_name, sn)
      VALUES ('page-reader', 'local', 'user', 'Page Reader', 'page-reader@example.test', 'Page', 'Reader')
      RETURNING id
    `;
    user = {
      id: row!.id,
      uid: "page-reader",
      roles: ["user"],
      provider: "local",
      profile: "user",
      givenname: "Page",
      sn: "Reader",
      displayName: "Page Reader",
      mail: "page-reader@example.test",
      avatarHash: null,
      ipa: null,
      accountExpires: null,
      lastLoginLocal: null,
      memberofGroup: [],
      memberofGroupIds: [],
      manages: [],
      managesGroupIds: [],
    };
    // More open chats than one page of the sidebar holds, so the bound shows in the count too.
    for (let n = 1; n <= 120; n++) {
      const chat = await ai.aiConversations.createConversation({ ownerUserId: user.id, title: `Chat ${n}` });
      if (n === 120) open = chat.shortId;
    }
    spies.push(
      spyOn(capabilityServer, "invokeCapabilityWithDataSchema").mockImplementation(async (invocation, schema) => {
        // Empty answers: a Code page, or the open questions (`ai.open_questions`, a count beside its items).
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
  afterAll(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  const request = (href: string, credential: "session" | "read" = "session") => {
    const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
    app.use("*", aiConfigRequestScope);
    app.use("*", async (c, next) => {
      c.set("actor", { kind: "user", user, sessionKind: "app" });
      c.set("accessSubject", { type: "user", userId: user.id });
      c.set("credentialKind", credential === "read" ? "oauth" : "session");
      c.set("credentialScopes", credential === "read" ? ["read"] : []);
      c.set("user", user);
      c.set("runtime", { apps: [] });
      await next();
    });
    app.get("/app/assistant", ...handler);
    app.get("/app/assistant/panel", ...handler);
    return app.request(href, { headers: { cookie: "session_token=example" } });
  };

  test("whoever has no agent asks Core for one at both addresses, and the page opens whatever Core says", async () => {
    const asked: string[] = [];
    let answer = async () => new Response(null, { status: 503 });
    const core = spyOn(globalThis, "fetch").mockImplementation((async (input: Request) => {
      asked.push(`${input.method} ${new URL(input.url).pathname} ${input.headers.get("cookie")}`);
      return answer();
    }) as unknown as typeof fetch);
    try {
      const open = async (path: string) => {
        const response = await request(`https://cloud.example.test${path}`);
        await response.text();
        return response.status;
      };
      const wanted = "POST /api/ai/agents/default session_token=example";
      expect(await open("/app/assistant")).toBe(200);
      expect(await open("/app/assistant/panel")).toBe(200);
      expect(asked).toEqual([wanted, wanted]);
      answer = async () => {
        await ai.ensureDefaultAgent({ userId: user.id });
        return Response.json({});
      };
      expect(await open("/app/assistant/panel")).toBe(200);
      expect(asked).toHaveLength(3);
      for (const path of ["/app/assistant", "/app/assistant/panel"]) expect(await open(path)).toBe(200);
      expect(asked).toHaveLength(3);
    } finally {
      core.mockRestore();
    }
  }, 60_000);

  test("a Read page marks only its owner receipt without changing authority, content or decisions", async () => {
    await sql`UPDATE ai.conversations SET last_viewed_at='2026-01-01T00:00:00Z' WHERE short_id=${open}`;
    const state = () => sql`SELECT to_jsonb(c)-'last_viewed_at' AS conversation,
      (SELECT jsonb_agg(a ORDER BY a.id) FROM auth.access a WHERE a.user_id=${user.id}::uuid) AS grants,
      (SELECT jsonb_agg(k ORDER BY k.id) FROM auth.service_account_credentials k JOIN auth.service_accounts a ON a.id=k.service_account_id WHERE a.delegated_user_id=${user.id}::uuid) AS credentials,
      (SELECT jsonb_agg(m ORDER BY m.id) FROM ai.messages m WHERE m.conversation_id=c.id) AS content,
      (SELECT jsonb_agg(w ORDER BY w.address) FROM ai.web_addresses w WHERE w.conversation_id=c.id) AS decisions
      FROM ai.conversations c WHERE c.short_id=${open}`;
    const before = await state();
    const response = await request(`https://cloud.example.test/app/assistant?conversation=${open}`, "read");
    expect(response.status).toBe(200);
    await response.text();
    expect(JSON.stringify(await state()) === JSON.stringify(before)).toBe(true);
    const [receipt] = await sql<{ last_viewed_at: Date | null }[]>`SELECT last_viewed_at FROM ai.conversations WHERE short_id=${open}`;
    expect(receipt?.last_viewed_at?.toISOString()).not.toBe("2026-01-01T00:00:00.000Z");
  });

  test("an open chat's first view costs a fixed number of statements, whatever the number of chats", async () => {
    // Warm the module and cache reads once, so the count is the page's own per request.
    expect((await request(`https://cloud.example.test/app/assistant?conversation=${open}`)).status).toBe(200);
    const meter = await meterSql();
    let statements: string[] = [];
    let html = "";
    try {
      statements = await meter.during(async () => {
        const response = await request(`https://cloud.example.test/app/assistant?conversation=${open}`);
        expect(response.status).toBe(200);
        html = await response.text();
      });
    } finally {
      await meter.close();
    }
    // What the islands carry to the browser: their props, as the page writes them (`<!--ssr-props:{…}-->`).
    const props = [...html.matchAll(/<!--ssr-props:(.*?)-->/gs)].reduce((sum, match) => sum + (match[1]?.length ?? 0), 0);
    console.info(`assistant page: ${statements.length} statements, island props ${props} B\n${statements.join("\n")}`);
    expect(statements.length).toBeLessThanOrEqual(STATEMENTS);
    expect(props).toBeLessThanOrEqual(PROPS_BYTES);
  }, 60_000);
});

/**
 * Measured on the test VM (02.12.) with the request scope every app mounts (`aiConfigRequestScope`): 32 statements, and
 * none is read per chat. Without the scope it was 56, because `@k2b/cloud/ai` read its configuration again per function
 * (#4484). A new statement on this path, or a lost scope, shows here first. One more asks whether the person has a default
 * agent (#7312).
 */
const STATEMENTS = 33;
/**
 * The island's props for that view as the page writes them, measured with it (28.11.): 20,479 B in their comment
 * (`<!--ssr-props:…-->`, #4510). Before: 45,181 B as an escaped attribute, and 247,042 B while the sidebar carried a
 * hundred whole chats; it now carries forty rows of what a row shows.
 */
const PROPS_BYTES = 21_000;
