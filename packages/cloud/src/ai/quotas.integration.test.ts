import { afterAll, beforeAll, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import * as publicAi from "@k2b/cloud/ai";
import { estimateCost, type Provider } from "@k2b/nessi";
import { aiGenerationInput, aiGenerationQuery } from "../../../../apps/cloud/services/core/src/ai-generation-capability";
import { migrateGroupLabels } from "../../../../apps/cloud/services/core/src/migrate/core/group-labels";
import { createEmptyAccessBasis } from "../../../../scripts/fixtures/access-basis";
import { databaseSuite, useFreshDatabase } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import * as accountPolicy from "../services/account-category-policy";
import { accounts } from "../services/accounts";
import { geoTestContext } from "../services/geo/geo.test-fixture";
import { type TraceContext, trace } from "../services/logging";
import type { AiQuotaRule } from "../shared/ai-quotas";
import { streamAnswer } from "./answer-stream.test-fixture";
import { CODE_AUTHORING_TURN_BUDGET, createCodeAuthoringTurnBudget } from "./code-authoring-turn";
import { backgroundCostState, beginAiCall, finishAiCall, releaseBackgroundCostStop } from "./inference-calls";
import { drainQueuedMessages, migrateAiQueuedMessagesTable } from "./message-queue";
import { aiPeopleAtLimit } from "./quota-limits";
import { inferenceProvider } from "./quota-provider";
import { quotaAdminConfig, quotaReport } from "./quota-report";
import { aiQuotas, quotaWindow } from "./quotas";
import { migrateAiQuotas } from "./quotas-migrate";
import { userResourceContext } from "./resource-context.test-fixture";
import * as modelSettings from "./settings";
import { aiConversations } from "./store";
import * as structuredRuns from "./structured-runs";
import type { AiModelProfile } from "./types";

const suite = databaseSuite();
const user = crypto.randomUUID(),
  other = crypto.randomUUID(),
  group = crypto.randomUUID(),
  child = crypto.randomUUID(),
  service = crypto.randomUUID(),
  codeService = crypto.randomUUID(),
  turn = crypto.randomUUID();
const subject = { type: "user" as const, userId: user };
const rule = (scope: string, limit: number | null): AiQuotaRule => ({
  scope,
  hours: 168,
  anchor: "1970-01-01T00:00:00.000Z",
  grants: [{ principal: { type: "authenticated" }, limit }],
});
const save = async (rules: AiQuotaRule[], enabled = true) => aiQuotas.save({ ...(await aiQuotas.config()), rules, enabled }, user);
const pricedModel = (id = "a"): AiModelProfile => ({
  modelId: id,
  providerId: id,
  variantLabel: "Standard",
  description: "",
  icon: { kind: "provider" },
  showInPicker: true,
  id,
  label: id,
  provider: "openai",
  model: id,
  capabilities: [],
  enabled: true,
  dataBoundary: "hosted",
  pricing: { inputPerMillion: 1_000_000, outputPerMillion: 1_000_000 },
});
const attemptId = () => "test/" + crypto.randomUUID();
const measured = (input: number, output: number, rate = 1_000_000) => ({
  input,
  output,
  cost: estimateCost({ currency: "EUR", inputPerMillion: rate, outputPerMillion: rate }, { input, output }),
});
const fixtureCalls = {
  async begin(
    who: { type: "user"; userId: string } | { type: "service_account"; serviceAccountId: string },
    model: string,
    turnId: string,
  ) {
    const id = crypto.randomUUID();
    await sql`INSERT INTO ai.inference_calls(id,user_id,service_account_id,model_profile_id,model_id,provider_model,kind,task,turn_id,turn_attempt,pricing,lease_expires_at)
      VALUES(${id}::uuid,${who.type === "user" ? who.userId : null}::uuid,${who.type === "service_account" ? who.serviceAccountId : null}::uuid,
      ${model},${model},${model},'chat','chat',${turnId}::uuid,(SELECT attempt FROM ai.turns WHERE id=${turnId}::uuid),'{"currency":"EUR","inputPerMillion":1000000,"outputPerMillion":1000000}',now()+interval '2 minutes')`;
    return id;
  },
  finish: (id: string, usage?: { input: number; output: number; estimated?: boolean }) =>
    finishAiCall(id, usage && { ...usage, ...measured(usage.input, usage.output) }, "ok"),
};
const charge = async (model: string, input = 60, output = 40) => {
  const id = await fixtureCalls.begin(subject, model, turn);
  await fixtureCalls.finish(id, { input, output });
  return id;
};
suite("Assistant quota PostgreSQL boundaries", () => {
  let fresh: Awaited<ReturnType<typeof useFreshDatabase>>;
  afterAll(async () => {
    await sql.close();
    await fresh?.drop();
  });
  beforeAll(async () => {
    fresh = await useFreshDatabase("ai_quotas");
    await sql`CREATE SCHEMA auth`;
    await sql`CREATE SCHEMA ai`;
    await sql`CREATE TABLE auth.users(id UUID PRIMARY KEY,uid TEXT,display_name TEXT,status TEXT NOT NULL DEFAULT 'active',account_expires TIMESTAMPTZ)`;
    await sql`CREATE TABLE auth.groups(id UUID PRIMARY KEY,name TEXT,provider TEXT)`;
    await migrateGroupLabels();
    await sql`CREATE TABLE auth.service_accounts(id UUID PRIMARY KEY,name TEXT,kind TEXT,title TEXT,handle TEXT,status TEXT NOT NULL DEFAULT 'active',
      owned_by_user_id UUID,owned_by_type TEXT,account_access TEXT,managed_by_app TEXT,managed_for_type TEXT)`;
    // The queue names a program by the account that its key has now.
    await sql`CREATE TABLE auth.service_account_credentials(id UUID PRIMARY KEY,service_account_id UUID)`;
    await createEmptyAccessBasis();
    await sql`CREATE TABLE auth.access(id UUID PRIMARY KEY,user_id UUID,group_id UUID,service_account_id UUID,authenticated_only BOOLEAN,
      permission TEXT,basis_id UUID,basis_inherited BOOLEAN)`;
    // Match Core's auth/service-account-groups migration for machine quota checks.
    await sql`CREATE TABLE auth.service_account_groups(
      service_account_id UUID NOT NULL REFERENCES auth.service_accounts(id) ON DELETE CASCADE,
      group_id UUID NOT NULL REFERENCES auth.groups(id) ON DELETE CASCADE,
      PRIMARY KEY(service_account_id,group_id))`;
    await sql`CREATE TABLE auth.user_groups_v2(user_id UUID,group_id UUID)`;
    await sql`CREATE TABLE auth.group_groups_v2(parent_group_id UUID,child_group_id UUID)`;
    await sql`CREATE TABLE ai.turns(id UUID PRIMARY KEY,status TEXT,attempt INTEGER,lease_expires_at TIMESTAMPTZ,conversation_id UUID,run_config JSONB)`;
    await sql`CREATE TABLE ai.agents(id UUID PRIMARY KEY,owner_user_id UUID,private_chats BOOLEAN NOT NULL)`;
    await sql`CREATE TABLE ai.agent_access(agent_id UUID,access_id UUID)`;
    await sql`CREATE TABLE ai.conversations(id UUID PRIMARY KEY,agent_id UUID,private_to UUID,short_id TEXT,launched_by_app_id TEXT,archived_at TIMESTAMPTZ)`;
    // The queue owner's table migration, not a hand-kept copy (its live triggers need the full AI schema).
    await migrateAiQueuedMessagesTable();
    await sql`INSERT INTO auth.users VALUES(${user}::uuid,'one','One'),(${other}::uuid,'two','Two')`;
    // The agent of each person has the same id as the person.
    await sql`INSERT INTO ai.agents SELECT id,id,false FROM auth.users`;
    await sql`INSERT INTO auth.service_accounts(id,name,kind,owned_by_type,managed_by_app,managed_for_type) VALUES
      (${service}::uuid,'Service','agent',NULL,NULL,NULL),(${codeService}::uuid,'Build service','code','demo.item','core','core.code')`;
    await sql`INSERT INTO auth.groups VALUES(${group}::uuid,'Parent','local'),(${child}::uuid,'Child','local')`;
    await sql`INSERT INTO auth.user_groups_v2 VALUES(${user}::uuid,${child}::uuid)`;
    await sql`INSERT INTO auth.group_groups_v2 VALUES(${group}::uuid,${child}::uuid)`;
    await sql`INSERT INTO ai.turns(id,status,attempt,lease_expires_at) VALUES(${turn}::uuid,'running',1,now()+interval '1 hour')`;
    await migrateAiQuotas();
    await sql`ALTER TABLE ai.inference_calls ADD COLUMN model_id TEXT, ADD COLUMN requested_class TEXT, ADD COLUMN resolved_class TEXT`;
    spyOn(modelSettings, "readAiSettingsState").mockResolvedValue({
      assignments: [{ slot: "balanced", variantId: "a", revision: 1, updatedAt: "2026-10-16T00:00:00.000Z", updatedBy: null }],
      ok: true,
      enabled: true,

      globalInstructions: "",
      localClientInstructions: "",
      compactionInstructions: "",
      maxToolResultChars: 1000,
      firecrawlConfigured: false,
      profiles: [pricedModel("a"), pricedModel("b")],
    });
  });
  beforeEach(async () => {
    await sql`TRUNCATE ai.cost_alerts,ai.inference_calls,ai.cost_resets,ai.cost_changes`;
    await sql`UPDATE ai.cost_config SET enabled=false,revision=0,rules='[]',unit='EUR',background=NULL,background_stopped_at=NULL,background_warned=false`;
    await sql`UPDATE ai.turns SET attempt=1,status='running',lease_expires_at=now()+interval '1 hour'`;
  });
  test("people at limit are counted only in the exhausted model rule and deduplicated", async () => {
    await save([rule("a", 50), rule("b", 200)]);
    await charge("a");
    expect(await aiPeopleAtLimit()).toEqual([{ scope: "a", people: [user] }]);
    await save([rule("*", null), rule("a", 50)]);
    expect(await aiPeopleAtLimit()).toEqual([]);
  });
  test("report matches canonical nested grants, model constraints and wildcard bypass", async () => {
    const all = rule("*", 50);
    all.grants.push({ principal: { type: "group", groupId: group }, limit: 200 });
    await save([all, rule("a", 50)]);
    await charge("a");
    const r = await quotaReport({ search: user, model: "a" });
    const snapshot = await aiQuotas.snapshot(subject, "a");
    expect(snapshot.balances.map((b) => b.limit)).toEqual([200, 50]);
    expect(r.items[0]?.status).toBe("exhausted");
    expect(r.items[0]?.exhausted).toBe(1);
    expect(r.items[0]?.scopes).toBe(2);
    expect(r.items[0]?.balances).toEqual(
      snapshot.balances.map(({ scope, limit, used, unknown, bypassed }) => ({ scope, limit, used, unknown, bypassed })),
    );
    expect(snapshot.balances[0]?.sourceDetails).toEqual([{ principal: { type: "group", groupId: group }, displayName: "Parent" }]);
    expect(r.overview.input).toBe(60);
    expect(r.overview.output).toBe(40);
    expect(r.timeline[0]?.calls).toBe(1);
    await save([rule("*", null), rule("a", 0)]);
    const bypass = await quotaReport({ search: user, model: "a" });
    expect(bypass.items[0]?.status).toBe("unlimited");
    expect(bypass.items[0]?.exhausted).toBe(0);
    expect(bypass.items[0]?.balances.find((b) => b.scope === "a")?.bypassed).toBe(true);
  });
  test("report separates reset balances, historical period and unknown accounting", async () => {
    await save([rule("a", 100)]);
    await charge("a");
    await aiQuotas.reset(subject, "a", crypto.randomUUID(), user);
    let r = await quotaReport({ search: user });
    expect(r.items[0]?.status).toBe("available");
    expect(r.items[0]?.balances[0]?.used).toBe(0);
    expect(r.overview.input + r.overview.output).toBe(100);
    await fixtureCalls.finish(await fixtureCalls.begin(subject, "a", turn));
    r = await quotaReport({ search: user });
    expect(r.items[0]?.status).toBe("unknown");
    expect(r.overview.unknown).toBe(1);
    expect(r.overview.measured).toBe(1);
    const historical = await quotaReport({ search: user, until: new Date(Date.now() - 86400000).toISOString() });
    expect(historical.overview.calls).toBe(0);
    expect(historical.items[0]?.status).toBe("unknown");
    await save([rule("a", 100)], false);
    expect((await quotaReport({ search: user })).items[0]?.status).toBe("disabled");
  });
  test("report filters globally, clamps pages and includes unused searched identities", async () => {
    await save([{ ...rule("a", 100), grants: [{ principal: { type: "user", userId: user }, limit: 100 }] }]);
    await charge("a", 10, 20);
    const limited = await quotaReport({ search: "o", model: "a", status: "exhausted", page: 999 });
    expect(limited.items.map((r) => r.id)).toEqual([other]);
    expect(limited.page).toBe(1);
    expect(limited.total).toBe(1);
    expect(limited.overview.calls).toBe(0);
    const svc = { type: "service_account" as const, serviceAccountId: service };
    await fixtureCalls.finish(await fixtureCalls.begin(svc, "a", turn), { input: 5, output: 2, estimated: true });
    const serviceReport = await quotaReport({ search: service, identity: service, identityType: "service_account" });
    expect(serviceReport.selected?.label).toBe("Service");
    expect(serviceReport.overview.estimated).toBe(1);
    expect(serviceReport.items[0]?.status).toBe("exhausted");
  });
  test("report sorts and filters a multi-page cohort before pagination", async () => {
    const now = new Date("2026-09-20T12:00:00.000Z");
    // Keep all calls inside the report window: PostgreSQL's clock_timestamp()
    // has finer precision than JavaScript's millisecond report cutoff.
    const startedAt = new Date(now.getTime() - 1000);
    const users = Array.from({ length: 30 }, (_, i) => ({ id: crypto.randomUUID(), uid: `report-${i}`, display_name: `Report ${i}` }));
    await sql`INSERT INTO auth.users ${sql(users, "id", "uid", "display_name")}`;
    try {
      await save([rule("a", 15)]);
      await sql`INSERT INTO ai.inference_calls ${sql(users.map((u, i) => ({ id: crypto.randomUUID(), user_id: u.id, model_profile_id: "a", model_id: "a", input: i, output: 0, kind: "chat", task: "chat", provider_model: "a", started_at: startedAt, lease_expires_at: now, cost: i })))}`;
      const first = await quotaReport({ search: "Report", sort: "cost", direction: "desc" }, now);
      const second = await quotaReport({ ...first.query, page: 2 }, now);
      expect(first.total).toBe(30);
      expect(first.items).toHaveLength(25);
      expect(second.items).toHaveLength(5);
      expect(first.items.map((item) => item.input)).toEqual(Array.from({ length: 25 }, (_, i) => 29 - i));
      expect(second.items.map((item) => item.input)).toEqual([4, 3, 2, 1, 0]);
      expect(new Set([...first.items, ...second.items].map((r) => r.id)).size).toBe(30);
      const blocked = await quotaReport({ search: "Report", status: "exhausted", page: 2 }, now);
      expect(blocked.total).toBe(15);
      expect(blocked.page).toBe(1);
      expect(blocked.items.every((r) => r.input >= 15)).toBe(true);
    } finally {
      await sql`DELETE FROM auth.users WHERE id IN ${sql(users.map((u) => u.id))}`;
    }
  });
  test("default disabled and repeat migration keep ordinary chats unlimited", async () => {
    await migrateAiQuotas();
    expect((await aiQuotas.config()).enabled).toBe(false);
    expect(await aiQuotas.assertAllowed(subject, "a")).toBe(false);
  });
  test("wildcard combines models and max never sums grants", async () => {
    const r = rule("*", 100);
    r.grants.push({ principal: { type: "group", groupId: group }, limit: 200 });
    await save([r]);
    await charge("a");
    await charge("b");
    const b = (await aiQuotas.snapshot(subject)).balances[0]!;
    expect(b.used).toBe(200);
    expect(b.limit).toBe(200);
    expect(b.sources).toEqual(["Parent"]);
    await expect(aiQuotas.assertAllowed(subject, "b")).rejects.toThrow("limit reached");
  });
  test("wildcard unlimited overrides zero model grants and unknown usage", async () => {
    await save([rule("*", null), rule("a", 0)]);
    await fixtureCalls.finish(await fixtureCalls.begin(subject, "a", turn));
    expect(await aiQuotas.assertAllowed(subject, "a")).toBe(false);
  });
  test("specific unlimited does not override finite wildcard", async () => {
    await save([rule("*", 0), rule("a", null)]);
    await expect(aiQuotas.assertAllowed(subject, "a")).rejects.toThrow("limit reached");
  });
  test("no matching assignment denies only configured scope", async () => {
    await save([{ ...rule("a", 100), grants: [{ principal: { type: "user", userId: other }, limit: 100 }] }]);
    await expect(aiQuotas.assertAllowed(subject, "a")).rejects.toThrow();
    expect(await aiQuotas.assertAllowed(subject, "b")).toBe(false);
  });
  test("duplicate finalization cannot double book or erase usage", async () => {
    await save([rule("a", 200)]);
    const id = await charge("a");
    await fixtureCalls.finish(id, { input: 800, output: 900 });
    await fixtureCalls.finish(id);
    expect((await aiQuotas.snapshot(subject, "a")).balances[0]!.used).toBe(100);
  });
  test("manual reset leaves historical usage and ignores late old calls", async () => {
    await save([rule("*", 100), rule("a", 200)]);
    const old = await fixtureCalls.begin(subject, "a", turn);
    await aiQuotas.reset(subject, "*", crypto.randomUUID(), user);
    await fixtureCalls.finish(old, { input: 60, output: 40 });
    const b = (await aiQuotas.snapshot(subject, "a")).balances;
    expect(b.find((x) => x.scope === "*")!.used).toBe(0);
    expect(b.find((x) => x.scope === "a")!.used).toBe(100);
    expect(Number((await sql`SELECT count(*) AS n FROM ai.inference_calls`)[0]!.n)).toBe(1);
  });
  test("reset receipts cannot be reused for another identity", async () => {
    const id = crypto.randomUUID();
    await aiQuotas.reset(subject, "*", id, user);
    await aiQuotas.reset(subject, "*", id, user);
    await expect(aiQuotas.reset({ type: "user", userId: other }, "*", id, user)).rejects.toThrow("another target");
  });
  test("unknown completed calls remain visible without locking a budget", async () => {
    await save([rule("a", 200)]);
    await fixtureCalls.finish(await fixtureCalls.begin(subject, "a", turn));
    expect((await aiQuotas.snapshot(subject, "a")).balances[0]!.unknown).toBe(1);
    expect(await aiQuotas.assertAllowed(subject, "a")).toBe(true);
    await save([rule("a", 200)], false);
    expect(await aiQuotas.assertAllowed(subject, "a")).toBe(false);
  });
  test("reclaimed turn cannot disguise unknown usage of prior attempt", async () => {
    await save([rule("a", 200)]);
    await fixtureCalls.begin(subject, "a", turn);
    expect(await aiQuotas.assertAllowed(subject, "a")).toBe(true);
    await sql`UPDATE ai.turns SET attempt=2`;
    expect((await aiQuotas.snapshot(subject, "a")).balances[0]!.unknown).toBe(1);
    expect(await aiQuotas.assertAllowed(subject, "a")).toBe(true);
  });
  test("grant/config changes preserve consumed allowance and reject stale saves", async () => {
    const initial = await save([rule("a", 200)]);
    await charge("a");
    await save([rule("a", 100)]);
    await expect(aiQuotas.save(initial, user)).rejects.toThrow("Reload");
    await expect(aiQuotas.assertAllowed(subject, "a")).rejects.toThrow("limit reached");
  });
  test("authenticated quota assignments apply only to people, before any usage", async () => {
    await save([rule("*", 100)]);
    expect((await aiQuotas.snapshot(subject, "a")).balances[0]).toMatchObject({ limit: 100, used: 0 });
    expect(await aiQuotas.assertAllowed(subject, "a")).toBe(true);
    for (const serviceAccountId of [service, codeService]) {
      const account = { type: "service_account" as const, serviceAccountId };
      expect((await aiQuotas.snapshot(account, "a")).balances[0]).toMatchObject({ limit: 0, used: 0, sources: [] });
      await expect(aiQuotas.assertAllowed(account, "a")).rejects.toMatchObject({ code: "quota_exhausted" });
    }
  });
  test("an account of a person with rights of its own keeps its limit", async () => {
    const own = crypto.randomUUID();
    await sql`INSERT INTO auth.service_accounts(id,name,owned_by_user_id,account_access) VALUES (${own}::uuid,'Program',${user}::uuid,'own')`;
    try {
      const account = { type: "service_account" as const, serviceAccountId: own };
      await save([{ ...rule("a", 100), grants: [{ principal: account, limit: 100 }] }]);
      expect(await aiQuotas.assertAllowed(account, "a")).toBe(true);
      expect((await aiQuotas.snapshot(account, "a")).balances).toMatchObject([{ limit: 100, sources: ["Program"] }]);
      await fixtureCalls.finish(await fixtureCalls.begin(account, "a", turn), { input: 60, output: 40 });
      await expect(aiQuotas.assertAllowed(account, "a")).rejects.toMatchObject({ code: "quota_exhausted" });
      // The limit of the account is not one of its person, nor of another account.
      for (const other of [subject, { type: "service_account" as const, serviceAccountId: service }])
        expect((await aiQuotas.snapshot(other, "a")).balances).toMatchObject([{ limit: 0, sources: [] }]);
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE id=${own}::uuid`;
    }
  });
  test("service accounts have separate personal usage", async () => {
    const agent = { type: "service_account" as const, serviceAccountId: service };
    const code = { type: "service_account" as const, serviceAccountId: codeService };
    const allowance = rule("*", 100);
    // The authenticated tier assigns allowances only to people.
    allowance.grants.push({ principal: agent, limit: 100 }, { principal: code, limit: 100 });
    await save([allowance]);
    for (const account of [agent, code]) {
      expect((await aiQuotas.snapshot(account, "a")).balances[0]).toMatchObject({ limit: 100, used: 0 });
      expect(await aiQuotas.assertAllowed(account, "a")).toBe(true);
      await fixtureCalls.finish(await fixtureCalls.begin(account, "a", turn), { input: 80, output: 20 });
      await expect(aiQuotas.assertAllowed(account, "a")).rejects.toThrow("limit reached");
      expect((await aiQuotas.snapshot(subject, "a")).balances[0]).toMatchObject({ limit: 100, used: 0 });
      expect(await aiQuotas.assertAllowed(subject, "a")).toBe(true);
    }
    await charge("a", 30, 20);
    expect((await aiQuotas.snapshot(subject, "a")).balances[0]).toMatchObject({ limit: 100, used: 50 });
    for (const account of [agent, code]) {
      expect((await aiQuotas.snapshot(account, "a")).balances[0]).toMatchObject({ limit: 100, used: 100 });
    }
  });
  test("Core text AI books the caller's ledger exactly once and refuses that caller's next call at quota", async () => {
    const account = { type: "service_account" as const, serviceAccountId: codeService };
    const allowance = rule("*", 1000);
    allowance.grants.push({ principal: account, limit: 1000 });
    await save([allowance]);
    let providerCalls = 0;
    const provider: Provider = {
      name: "fixture",
      family: "openai-compatible",
      model: "a",
      capabilities: { streaming: true, tools: false, images: false, thinking: false, usage: true },
      async *stream() {
        providerCalls++;
        yield* streamAnswer({
          message: { role: "assistant", content: [{ type: "text", text: '{"text":"Summary"}' }] },
          finishReason: "stop",
          usage: { input: 900, output: 100, total: 1000 },
        });
      },
    };
    const selected = spyOn(publicAi, "selectAssistantAiModel").mockResolvedValue({ id: "a" });
    const resolved = spyOn(publicAi, "resolveAiModel").mockResolvedValue({
      profile: pricedModel("a"),
      provider,
      model: { id: "a", class: "balanced", requestedClass: "balanced" },
    });
    const traceContext: TraceContext = { traceId: "generation-accounting", spanId: "span", traceparent: "parent" };
    const span = spyOn(trace, "withSpan").mockImplementation(
      async <T>(_params: Parameters<typeof trace.withSpan>[0], run: (ctx: TraceContext) => Promise<T> | T) => run(traceContext),
    );
    const record = spyOn(trace, "record").mockResolvedValue(traceContext);
    const metadata = spyOn(structuredRuns, "safelyRecordStructuredRun").mockResolvedValue(undefined);
    try {
      const input = aiGenerationInput.parse({
        task: "mail.summary",
        prompt: "Summarize.",
        input: "Message",
        output: { type: "text", maxChars: 500 },
      });
      for (const accessSubject of [subject, account]) {
        const context = {
          ...geoTestContext,
          actor: geoTestContext.actor!,
          accessSubject,
          user: null,
          locale: "en",
          requestId: "accounting",
          origin: "http" as const,
          signal: new AbortController().signal,
        };
        expect(await aiGenerationQuery.run(input, context)).toMatchObject({ ok: true, data: { data: { output: "Summary" } } });
        expect((await aiQuotas.snapshot(accessSubject, "a")).balances[0]).toMatchObject({ used: 1000 });
        expect(await aiGenerationQuery.run(input, context)).toMatchObject({
          ok: false,
          error: { code: "quota_exhausted", details: { aiUsage: { model: { id: "a" }, usage: { input: 0, output: 0 } } } },
        });
      }
      expect(providerCalls).toBe(2);
      const calls = await sql<
        { user_id: string | null; service_account_id: string | null; kind: string; task: string; app_id: string; cost: string }[]
      >`
        SELECT user_id,service_account_id,kind,task,app_id,cost::text FROM ai.inference_calls ORDER BY service_account_id NULLS FIRST`;
      expect(calls).toEqual([
        { user_id: user, service_account_id: null, kind: "chat", task: "mail.summary", app_id: "core", cost: "1000.000000000000" },
        { user_id: null, service_account_id: codeService, kind: "chat", task: "mail.summary", app_id: "core", cost: "1000.000000000000" },
      ]);
    } finally {
      selected.mockRestore();
      resolved.mockRestore();
      span.mockRestore();
      record.mockRestore();
      metadata.mockRestore();
    }
  });
  test("user quota checks preserve nested groups without machine membership tables", async () => {
    const r = rule("*", 100);
    r.grants.push({ principal: { type: "group", groupId: group }, limit: 200 });
    await save([r]);
    await sql`ALTER TABLE auth.service_account_groups RENAME TO service_account_groups_unavailable`;
    try {
      expect(await aiQuotas.assertAllowed(subject, "a")).toBe(true);
      expect((await aiQuotas.snapshot(subject, "a")).balances[0]).toMatchObject({ limit: 200, sources: ["Parent"] });
    } finally {
      await sql`ALTER TABLE auth.service_account_groups_unavailable RENAME TO service_account_groups`;
    }
  });
  test("admin config names service-account grants by their current name, and nothing else about the account", async () => {
    const principal = { type: "service_account" as const, serviceAccountId: service };
    // The rules dialog sends its display metadata back; administration resolves it again on every read.
    await save([{ ...rule("*", 100), grants: [{ principal, displayName: "Old name", limit: 100 }] }]);
    expect((await quotaAdminConfig()).rules[0]?.grants).toEqual([{ principal, limit: 100, displayName: "Service" }]);
  });
  test("a limit that was stored with the kind of its account still loads, still counts, and loses the kind when it is saved", async () => {
    const principal = { type: "service_account" as const, serviceAccountId: service };
    await save([{ ...rule("*", 100), grants: [{ principal, limit: 7 }] }]);
    const stored = async () =>
      (await sql<{ rules: { grants: object[] }[] }[]>`SELECT rules FROM ai.cost_config WHERE singleton`)[0]!.rules[0]!.grants;
    await sql`UPDATE ai.cost_config SET rules = jsonb_set(rules, '{0,grants,0,serviceAccountKind}', '"agent"') WHERE singleton`;
    expect(await stored()).toEqual([{ principal, limit: 7, serviceAccountKind: "agent" }]);

    expect((await aiQuotas.snapshot({ type: "service_account", serviceAccountId: service }, "a")).balances[0]).toMatchObject({ limit: 7 });
    const config = await aiQuotas.config();
    expect((await quotaAdminConfig()).rules[0]?.grants).toEqual([{ principal, limit: 7, displayName: "Service" }]);
    await aiQuotas.save(config, user);
    expect(await stored()).toEqual([{ principal, limit: 7 }]);
  });
  test("fixed half-open UTC windows have no reset job or DST drift", () => {
    const b = quotaWindow("2026-09-01T00:00:00.000Z", 5, new Date("2026-09-01T05:00:00Z"));
    expect(b.from.toISOString()).toBe("2026-09-01T05:00:00.000Z");
    expect(b.until.toISOString()).toBe("2026-09-01T10:00:00.000Z");
  });
  test("quota-blocked heads rotate so later unrestricted chats can dispatch", async () => {
    await save([{ ...rule("*", 0), grants: [{ principal: { type: "user", userId: other }, limit: null }] }]);
    const { actor } = userResourceContext({ type: "user", userId: user });
    if (actor.kind !== "user") throw new Error("fixture actor must be a user");
    // Cloud reads the sender again before it checks the quota, and the small schema of this suite holds no whole account.
    const person = spyOn(accounts.users, "get").mockImplementation(async (params) =>
      "id" in params ? { ...actor.user, id: params.id } : null,
    );
    const allowed = spyOn(accountPolicy, "isAccountAllowed").mockResolvedValue(true);
    const ids: string[] = [];
    for (let i = 0; i < 33; i++) {
      const conversation = crypto.randomUUID(),
        id = crypto.randomUUID();
      ids.push(id);
      const author = i === 32 ? other : user;
      await sql`INSERT INTO ai.conversations(id,agent_id) VALUES(${conversation}::uuid,${author}::uuid)`;
      const submission = {
        conversationId: conversation,
        modelId: "a",
        runConfig: { assistantChat: true, kind: "chat", actor: { ...actor, user: { ...actor.user, id: author } } },
      };
      await sql`INSERT INTO ai.queued_messages(id,conversation_id,submission,content,author_user_id,status)
        VALUES(${id}::uuid,${conversation}::uuid,(${JSON.stringify(submission)}::text)::jsonb,'[]'::jsonb,${author}::uuid,'pending')`;
    }
    let dispatched = 0;
    const spy = spyOn(aiConversations, "submitChatTurn").mockImplementation(async () => {
      dispatched++;
      throw new Error("Queued message is no longer ready.");
    });
    try {
      await drainQueuedMessages(async () => {});
      expect(dispatched).toBe(0);
      await drainQueuedMessages(async () => {});
      expect(dispatched).toBe(1);
      const [head] = await sql`SELECT status,error,submission FROM ai.queued_messages WHERE id=${ids[0]}::uuid`;
      expect(head!.error).toBe("quota_exhausted");
      expect(head!.submission.modelId).toBe("a");
    } finally {
      spy.mockRestore();
      person.mockRestore();
      allowed.mockRestore();
    }
  }, 30000);
  test("users with historical direct chat are visible without accounting backfill", async () => {
    const conversation = crypto.randomUUID();
    await sql`INSERT INTO ai.conversations(id,agent_id) VALUES(${conversation}::uuid,${other}::uuid)`;
    await sql`INSERT INTO ai.turns(id,conversation_id,run_config,status) VALUES(${crypto.randomUUID()}::uuid,${conversation}::uuid,'{"assistantChat":true}'::jsonb,'completed')`;
    expect((await aiQuotas.users("", 1)).items.some((u) => u.id === other)).toBe(true);
    expect((await aiQuotas.snapshot({ type: "user", userId: other })).usage).toEqual([]);
  });

  test("estimated interrupted usage counts but does not lock a finite quota", async () => {
    await save([rule("*", 1000)]);
    const id = await fixtureCalls.begin(subject, "a", turn);
    await fixtureCalls.finish(id, { input: 10, output: 5, estimated: true });
    await fixtureCalls.finish(id, undefined);
    expect((await aiQuotas.snapshot(subject)).balances[0]).toMatchObject({ used: 15, unknown: 0, estimated: 1 });
    expect(await aiQuotas.assertAllowed(subject, "a")).toBe(true);
    const users = await aiQuotas.users("One", 1);
    expect(users.items[0]?.lastUsed).toMatch(/T.*Z$/);
  });
  test("retention preserves maximum windows, resets and active calls", async () => {
    const recent = await charge("a"),
      old = await charge("a"),
      active = await charge("a");
    await sql`UPDATE ai.inference_calls SET started_at=now()-interval '8761 hours',turn_id=NULL WHERE id=${old}::uuid`;
    await sql`UPDATE ai.inference_calls SET started_at=now()-interval '8761 hours',finished_at=NULL WHERE id=${active}::uuid`;
    await aiQuotas.prune();
    const remaining = (await sql<{ id: string }[]>`SELECT id FROM ai.inference_calls`).map((r) => r.id);
    expect(remaining).toContain(recent);
    expect(remaining).toContain(active);
    expect(remaining).not.toContain(old);
    await sql`UPDATE ai.turns SET status='aborted' WHERE id=${turn}::uuid`;
    await aiQuotas.prune();
    expect((await sql`SELECT 1 FROM ai.inference_calls WHERE id=${active}::uuid`).length).toBe(0);
  });

  test("retention deletes at most one bounded batch", async () => {
    await sql`INSERT INTO ai.inference_calls(id,user_id,model_profile_id,started_at,finished_at,input,output,kind,task,provider_model,lease_expires_at,cost)
      SELECT gen_random_uuid(),${user}::uuid,'a',now()-interval '8761 hours',now(),1,1,'chat','chat','a',now(),2 FROM generate_series(1,1001)`;
    await aiQuotas.prune();
    expect(Number((await sql`SELECT count(*) AS n FROM ai.inference_calls`)[0]!.n)).toBe(1);
  });
  test("a positive personal balance admits simultaneous full calls and blocks only the next one", async () => {
    await save([rule("*", 2)]);
    await charge("a", 1, 0);
    const start = (requestId: string) =>
      beginAiCall(pricedModel(), { kind: "chat", requestId, task: "chat", subject, turnId: turn }, 50, 500);
    const calls = await Promise.all([start("opaque:attempt/1"), start("opaque:attempt/2")]);
    expect(calls.map((c) => c.maxOutputTokens)).toEqual([500, 500]);
    expect((await aiQuotas.snapshot(subject)).balances[0]!.used).toBe(1);
    await Promise.all(
      calls.flatMap((call) => [finishAiCall(call.id, measured(50, 5), "ok"), finishAiCall(call.id, measured(50, 5), "ok")]),
    );
    expect((await aiQuotas.snapshot(subject)).balances[0]!.used).toBe(111);
    await expect(start("blocked")).rejects.toMatchObject({ code: "quota_exhausted" });
    const rows =
      await sql`SELECT id,request_id,cost::float8 AS cost FROM ai.inference_calls WHERE request_id IS NOT NULL ORDER BY request_id`;
    expect(rows).toEqual(calls.map(({ id }, index) => ({ id, request_id: "opaque:attempt/" + (index + 1), cost: 55 })));
  });
  test("fractional balances use confirmed amounts and never shorten output", async () => {
    await save([rule("*", 0.3)]);
    const model = { ...pricedModel(), pricing: { inputPerMillion: 100000, outputPerMillion: 100000 } };
    const context = { kind: "chat" as const, requestId: attemptId(), task: "chat", subject, turnId: turn };
    const call = await beginAiCall(model, context, 1, 10);
    expect(call.maxOutputTokens).toBe(10);
    await finishAiCall(call.id, measured(1, 2, 100000), "ok");
    expect((await aiQuotas.snapshot(subject)).balances[0]!.used).toBe(0.3);
    await expect(beginAiCall(model, { ...context, requestId: attemptId() }, 1, 10)).rejects.toMatchObject({ code: "quota_exhausted" });
  });
  test("priced authoring passes the token allowance, books cached input at its price and stops at cost admission", async () => {
    const now = new Date("2030-01-01T12:00:00.000Z");
    setSystemTime(now);
    try {
      await save([rule("*", 1.5)]);
      const model = { ...pricedModel(), pricing: { inputPerMillion: 2, outputPerMillion: 10, cacheReadPerMillion: 0.2 } };
      let dispatched = 0;
      const base: Provider = {
        name: "fixture",
        family: "openai-compatible",
        model: "fixture",
        contextWindow: 2_000_000,
        capabilities: { streaming: true, tools: true, images: false, thinking: false, usage: true },
        async *stream() {
          dispatched++;
          yield { type: "usage", usage: { input: 1_000_000, output: 0, total: 1_000_000, cacheRead: 990_000 } };
        },
      };
      const guard = createCodeAuthoringTurnBudget({
        selected: true,
        billable: await aiQuotas.assertAllowed(subject, model.id),
        finishedToolCalls: [],
        priorCalls: { calls: 0, inputTokens: 0 },
      });
      const wrapped = guard.wrap(inferenceProvider(base, model, { kind: "chat", task: "chat", subject, turnId: turn }));
      const consume = async () => {
        for await (const _event of wrapped.stream({ messages: [], systemPrompt: "x".repeat(4_000_000), maxOutputTokens: 1 })) {
        }
      };
      for (let i = 0; i < 7; i++) {
        await consume();
        // Keep DB-clock receipts in the same explicit quota window as the frozen application clock.
        await sql`UPDATE ai.inference_calls SET started_at=${now} WHERE turn_id=${turn}::uuid`;
      }
      expect(dispatched * 1_000_000).toBeGreaterThan(CODE_AUTHORING_TURN_BUDGET.inputTokens);
      expect(guard.stopped()).toBeNull();
      expect((await aiQuotas.snapshot(subject)).balances[0]?.used).toBe(1.526);
      const [receipt] = await sql`SELECT input,cache_read,cost::text AS cost FROM ai.inference_calls LIMIT 1`;
      expect(Number(receipt.input)).toBe(1_000_000);
      expect(Number(receipt.cache_read)).toBe(990_000);
      expect(Number(receipt.cost)).toBe(0.218);
      await expect(consume()).rejects.toMatchObject({ name: "RequestBlockedError", meta: { reason: "quota_exhausted" } });
      expect(dispatched).toBe(7);
      expect(guard.stopped()).toBeNull();
    } finally {
      setSystemTime();
    }
  });

  test.each(["disabled", "unlimited", "bypass", "finite"] as const)(
    "priced authoring keeps its token guard unless cost admission is effective (%s)",
    async (mode) => {
      setSystemTime(new Date("2030-01-01T12:00:00.000Z"));
      try {
        await save(
          mode === "bypass" ? [rule("*", null), rule("a", 10)] : [rule("*", mode === "unlimited" ? null : 10)],
          mode !== "disabled",
        );
        const guard = createCodeAuthoringTurnBudget({
          selected: true,
          billable: await aiQuotas.assertAllowed(subject, "a"),
          finishedToolCalls: [],
          priorCalls: { calls: 0, inputTokens: CODE_AUTHORING_TURN_BUDGET.inputTokens },
        });
        let dispatched = 0;
        const wrapped = guard.wrap({
          name: "fixture",
          model: "fixture",
          family: "openai-compatible",
          capabilities: { streaming: true, tools: true, images: false, thinking: false, usage: true },
          async *stream() {
            dispatched++;
          },
        });
        for await (const _event of wrapped.stream({ messages: [] })) {
        }
        expect(dispatched).toBe(mode === "finite" ? 1 : 0);
        expect(guard.stopped()?.reason).toBe(mode === "finite" ? undefined : "input_tokens");
      } finally {
        setSystemTime();
      }
    },
  );

  test("the single closing answer still passes cost admission and keeps its receipt if admission rejects", async () => {
    setSystemTime(new Date("2030-01-01T12:00:00.000Z"));
    try {
      await save([rule("*", 10)]);
      const model = pricedModel();
      const guard = createCodeAuthoringTurnBudget({
        selected: true,
        billable: await aiQuotas.assertAllowed(subject, model.id),
        finishedToolCalls: [
          { name: "code_submit", status: "completed", args: { codeId: "c_done" }, result: { submission: { version: { id: "saved" } } } },
        ],
        priorCalls: { calls: CODE_AUTHORING_TURN_BUDGET.modelCalls, inputTokens: 0 },
      });
      // An intervening allowance change must still reject the closing dispatch.
      await save([rule("*", 0)]);
      let dispatched = 0;
      const wrapped = guard.wrap(
        inferenceProvider(
          {
            name: "fixture",
            model: "fixture",
            family: "openai-compatible",
            capabilities: { streaming: true, tools: true, images: false, thinking: false, usage: true },
            async *stream() {
              dispatched++;
            },
          },
          model,
          { kind: "chat", task: "chat", subject, turnId: turn },
        ),
      );
      const consume = async () => {
        for await (const _event of wrapped.stream({ messages: [], maxOutputTokens: 1 })) {
        }
      };
      await consume();
      expect(dispatched).toBe(0);
      expect(guard.stopped()).toMatchObject({ reason: "model_calls", unsubmitted: 0 });
    } finally {
      setSystemTime();
    }
  });

  test("price snapshots survive model price changes and duplicate finalization", async () => {
    const model = pricedModel();
    const call = await beginAiCall(model, { requestId: attemptId(), kind: "chat", task: "chat", subject, turnId: turn }, 1, 1);
    model.pricing = { inputPerMillion: 0, outputPerMillion: 0 };
    await finishAiCall(call.id, measured(2, 3), "ok");
    await finishAiCall(call.id, { input: 100, output: 100 }, "ok");
    const [row] = await sql`SELECT cost::text FROM ai.inference_calls WHERE id=${call.id}::uuid`;
    expect(Number(row.cost)).toBe(5);
  });
  test("out-of-range measurements close the attempt with unknown amounts and timings", async () => {
    const call = await beginAiCall(pricedModel(), { requestId: attemptId(), kind: "chat", task: "metrics", subject });
    await finishAiCall(
      call.id,
      {
        input: 12,
        output: 2,
        cost: { amount: 1e18, currency: "EUR" },
        reportedCost: { amount: NaN, currency: "USD" },
      },
      "failed",
      { headersMs: NaN, firstByteMs: -2, firstBlockMs: 2147483648, requestStartedAt: Infinity },
    );
    const [row] = await sql`SELECT status,finished_at IS NOT NULL AS finished,cost,reported_cost,reported_currency,
      headers_ms,first_byte_ms,first_block_ms,request_started_at FROM ai.inference_calls WHERE id=${call.id}::uuid`;
    expect(row).toEqual({
      status: "failed",
      finished: true,
      cost: null,
      reported_cost: null,
      reported_currency: null,
      headers_ms: null,
      first_byte_ms: null,
      first_block_ms: null,
      request_started_at: null,
    });
  });
  test("unpriced calls bypass finite chat budgets and a latched background brake", async () => {
    await save([rule("*", 0)]);
    await aiQuotas.save({ ...(await aiQuotas.config()), background: { enabled: true, warnAt: null, stopAt: 1 } }, user);
    await sql`UPDATE ai.cost_config SET background_stopped_at=now()`;
    for (const kind of ["chat", "background"] as const) {
      const call = await beginAiCall(
        { ...pricedModel(), pricing: undefined },
        { requestId: attemptId(), kind, task: kind, subject, turnId: turn },
        100,
        100,
      );
      await finishAiCall(call.id, { input: 100, output: 100 }, "ok");
      const [row] = await sql`SELECT cost FROM ai.inference_calls WHERE id=${call.id}::uuid`;
      expect(row.cost).toBeNull();
    }
  });
  test("explicit free pricing records zero even when tokens are unknown", async () => {
    await aiQuotas.save({ ...(await aiQuotas.config()), background: { enabled: true, warnAt: null, stopAt: 1 } }, user);
    const call = await beginAiCall(
      { ...pricedModel(), pricing: { inputPerMillion: 0, outputPerMillion: 0 } },
      { requestId: attemptId(), kind: "background", task: "free" },
      1,
      1,
    );
    await finishAiCall(call.id, undefined, "ok");
    expect(await backgroundCostState()).toMatchObject({ used: 0, unknown: 0, stoppedAt: null });
  });
  test("free models stay usable after a wildcard budget and background stop are exhausted", async () => {
    await save([rule("*", 1)]);
    await charge("a", 2, 0);
    await sql`UPDATE ai.cost_config SET background='{"enabled":true,"warnAt":null,"stopAt":1}',background_stopped_at=now()`;
    const free = { ...pricedModel(), pricing: { inputPerMillion: 0, outputPerMillion: 0 } };
    for (const kind of ["chat", "background"] as const) {
      const call = await beginAiCall(free, { requestId: attemptId(), kind, task: "free", subject }, 10);
      expect(call.maxOutputTokens).toBeUndefined();
      await sql`UPDATE ai.inference_calls SET lease_expires_at=now()-interval '1 minute' WHERE id=${call.id}::uuid`;
      expect((await backgroundCostState()).unknown).toBe(0);
      expect((await aiQuotas.snapshot(subject)).balances[0]?.unknown).toBe(0);
      await finishAiCall(call.id, undefined, "ok");
    }
  });
  test("no-budget admission preserves provider default output maximum", async () => {
    const call = await beginAiCall(pricedModel(), { requestId: attemptId(), kind: "background", task: "unrestricted" }, 20);
    expect(call.maxOutputTokens).toBeUndefined();
  });
  test("parallel background work may overdraw, and unknown usage alone never trips the brake", async () => {
    await aiQuotas.save({ ...(await aiQuotas.config()), background: { enabled: true, warnAt: null, stopAt: 10 } }, user);
    const start = () => beginAiCall(pricedModel(), { requestId: attemptId(), kind: "background", task: "next" }, 120, 900);
    const missing = await start();
    await finishAiCall(missing.id, undefined, "failed");
    const [first, second] = await Promise.all([start(), start()]);
    expect(first.maxOutputTokens).toBe(900);
    expect(second.maxOutputTokens).toBe(900);
    expect(await backgroundCostState()).toMatchObject({ stoppedAt: null, used: 0, unknown: 1 });
    await finishAiCall(first.id, measured(11, 10), "aborted", { cancelled: true });
    await expect(start()).rejects.toMatchObject({ code: "ai_background_cost_stop" });
    await finishAiCall(second.id, measured(3, 8), "failed");
    expect(await backgroundCostState()).toMatchObject({ used: 32, unknown: 1 });
    expect((await sql<{ kind: string }[]>`SELECT kind FROM ai.cost_alerts`).map((row) => row.kind)).toEqual(["stop"]);
  });
  test("background warning and stop are durable, deduplicated, and separate from chat budgets", async () => {
    await save([rule("*", 100)]);
    await aiQuotas.save({ ...(await aiQuotas.config()), background: { enabled: true, warnAt: 1, stopAt: 2 } }, user);
    const call = await beginAiCall(pricedModel(), { requestId: attemptId(), kind: "background", task: "workflow-test", subject }, 1, 1);
    await finishAiCall(call.id, measured(1, 1), "ok");
    await finishAiCall(call.id, measured(1, 1), "ok");
    expect((await aiQuotas.snapshot(subject)).balances[0]!.used).toBe(0);
    expect((await backgroundCostState()).stoppedAt).not.toBeNull();
    expect((await sql<{ kind: string }[]>`SELECT kind FROM ai.cost_alerts ORDER BY kind`).map((row) => row.kind)).toEqual([
      "stop",
      "warning",
    ]);
    await expect(beginAiCall(pricedModel(), { requestId: attemptId(), kind: "background", task: "blocked" }, 1, 1)).rejects.toThrow(
      "Background AI",
    );
    await expect(releaseBackgroundCostStop(user)).rejects.toThrow("Background AI");
    await aiQuotas.save({ ...(await aiQuotas.config()), background: { enabled: true, warnAt: 5, stopAt: 10 } }, user);
    expect((await backgroundCostState()).stoppedAt).not.toBeNull();
    await releaseBackgroundCostStop(user);
    expect((await backgroundCostState()).stoppedAt).toBeNull();
  });
  test("background costs use a rolling window but a triggered brake stays latched", async () => {
    await aiQuotas.save({ ...(await aiQuotas.config()), background: { enabled: true, warnAt: null, stopAt: 1 } }, user);
    const call = await beginAiCall(pricedModel(), { requestId: attemptId(), kind: "background", task: "old" }, 0, 1);
    await finishAiCall(call.id, measured(0, 1), "ok");
    await sql`UPDATE ai.inference_calls SET started_at=now()-interval '25 hours' WHERE id=${call.id}::uuid`;
    expect(await backgroundCostState()).toMatchObject({ used: 0 });
    await expect(beginAiCall(pricedModel(), { requestId: attemptId(), kind: "background", task: "still-blocked" }, 0, 1)).rejects.toThrow(
      "Background AI",
    );
    await releaseBackgroundCostStop(user);
    await expect(beginAiCall(pricedModel(), { requestId: attemptId(), kind: "background", task: "released" }, 0, 1)).resolves.toBeDefined();
  });
});
