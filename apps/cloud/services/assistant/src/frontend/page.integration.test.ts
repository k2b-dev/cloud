import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import * as ai from "@k2b/cloud/ai";
import type { User } from "@k2b/cloud/contracts";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { databaseSuite, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { addPageReader, prepareAssistantPage } from "./page.test-fixture";

// The statements one server load of Gustav's page costs, against a migrated database: the first view of an open chat
// is read in one go (the sidebar's bounded page, the chat, its timeline and context, its tabs), never per row. Core's
// Code queries go through capabilities (no SQL of Gustav's), the shell's rail and the live cursor are not the page's.
const suite = databaseSuite();
suite("Gustav's page on the server", () => {
  let user: User;
  let open = "";

  beforeAll(async () => {
    await useMigratedDatabase("assistant_page");
    user = await addPageReader("page-reader");
    // More open chats than one page of the sidebar holds, so the bound shows in the count too.
    for (let n = 1; n <= 120; n++) {
      const chat = await ai.aiConversations.createConversation({ asker: { storedPersonId: user.id }, title: `Chat ${n}` });
      if (n === 120) open = chat.shortId;
    }
  }, 120_000);
  const page = prepareAssistantPage();
  afterAll(() => page.restore());

  const request = (href: string, credential?: "session" | "read") => page.request(user, href, credential);

  test("whoever has no agent asks Core for one at both addresses, and the page opens whatever Core says", async () => {
    const newcomer = await addPageReader("page-newcomer");
    const asked: string[] = [];
    let answer = async () => new Response(null, { status: 503 });
    const core = spyOn(globalThis, "fetch").mockImplementation((async (input: Request) => {
      asked.push(`${input.method} ${new URL(input.url).pathname} ${input.headers.get("cookie")}`);
      return answer();
    }) as unknown as typeof fetch);
    try {
      const open = async (path: string) => {
        const response = await page.request(newcomer, `https://cloud.example.test${path}`);
        await response.text();
        return response.status;
      };
      const wanted = `POST /api/ai/agents/default session_token=${newcomer.id}`;
      expect(await open("/app/assistant")).toBe(200);
      expect(await open("/app/assistant/panel")).toBe(200);
      // Whoever has no agent has no chat either, so there is no text of theirs to bring along.
      expect(asked).toEqual([wanted, wanted]);
      answer = async () => {
        await ai.ensureDefaultAgent({ userId: newcomer.id });
        return Response.json({});
      };
      expect(await open("/app/assistant/panel")).toBe(200);
      expect(asked).toEqual([wanted, wanted, wanted]);
      for (const path of ["/app/assistant", "/app/assistant/panel"]) expect(await open(path)).toBe(200);
      expect(asked).toHaveLength(3);
    } finally {
      core.mockRestore();
    }
  }, 60_000);

  test("a Read page marks only its owner receipt without changing authority, content or decisions", async () => {
    await sql`UPDATE ai.conversations SET last_viewed_at='2026-01-01T00:00:00Z',background_received_at='2026-01-02T00:00:00Z' WHERE short_id=${open}`;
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
 * agent (#7312). Another one asks whether an agent is stopped (#7595): apart from the first, because an application may lack the
 * right to read mandates. A chat with something new costs five more, because the mark for viewed then holds it (#7686).
 */
const STATEMENTS = 34;
/**
 * The island's props for that view as the page writes them, measured with it (28.11.): 20,479 B in their comment
 * (`<!--ssr-props:…-->`, #4510). Before: 45,181 B as an escaped attribute, and 247,042 B while the sidebar carried a
 * hundred whole chats; it now carries forty rows of what a row shows.
 */
const PROPS_BYTES = 21_000;
