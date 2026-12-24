import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import { aiProjects, aiSkills } from "@k2b/cloud/ai";
import { aiModelCatalog, aiQuotas, readAiAdminCatalog } from "@k2b/cloud/ai/admin";
import type { User } from "@k2b/cloud/contracts";
import { registerSettings, toLegacySettingDefs } from "@k2b/cloud/services/settings/defaults";
import { registerSsrTestPlugin } from "../../../../../../../../packages/ui/test/ssr-test-plugin";
import { meterSql } from "../../../../../../../../scripts/fixtures/sql-meter";
import { databaseSuite, useMigratedDatabase } from "../../../../../../../../scripts/fixtures/test-infra";
import { CORE_SETTINGS } from "../../../_settings";
import { parseAiAreaQuery } from "./area";
import type { AiCatalog } from "./catalog-data";
import type { AiPageInput } from "./page-input";

// The settings loader words its recent changes with a Solid module; load the loaders through the SSR transform.
const root = mkdtempSync(join(tmpdir(), "core-admin-ai-pins-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const [
  { loadAiBudgets, loadAiClasses, loadAiProviders },
  { loadAiProjects, loadAiSkills },
  { loadAiPeople, loadAiUsage },
  { loadAiSettings },
] = await Promise.all([import("./catalog-data"), import("./content-data"), import("./insight-data"), import("./settings-data")]);

/**
 * Administration › KI: each section's server loader reads a fixed number of statements, however many providers,
 * models, rules, skills, projects and calls there are. The pins stay at the loaders, so they hold when the pages move.
 */

const admin = "c3000000-0000-4000-8000-000000000001";
const people = ["c3000000-0000-4000-8000-000000000002", "c3000000-0000-4000-8000-000000000003", "c3000000-0000-4000-8000-000000000004"];
const user: User = {
  id: admin,
  uid: "ai-admin",
  roles: ["admin"],
  provider: "local",
  profile: "user",
  givenname: "Ada",
  sn: "Admin",
  displayName: "Ada Admin",
  mail: null,
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
};
const subject = { actor: { kind: "user" as const, user }, accessSubject: { type: "user" as const, userId: admin } };
const input = (query: Record<string, string>): AiPageInput => ({
  locale: "de",
  query,
  url: "http://cloud.test/admin/ai",
  user,
  appNames: { mail: "Mail", spaces: "Spaces" },
  showAiJobsLink: true,
  dates: { locale: "de", timeZone: "Europe/Berlin", firstDayOfWeek: 1 },
});

/** A settings cache fill: the store reads a setting from Postgres only when Valkey does not hold it. */
const settingsRead = (statement: string) => statement.startsWith("SELECT key, value FROM settings.entries WHERE key = ANY(");

/** What every section of the page reads first, as page.tsx reads it: the overview with its providers and models, and the variants for the sections that show them. */
const overview = async (variantsShown = true): Promise<AiCatalog> => {
  const [read, variants] = await Promise.all([readAiAdminCatalog(), variantsShown ? aiModelCatalog.variants() : []]);
  return { ...read, index: { models: read.models, variants, assignments: read.overview.assignments } };
};

/** Providers and models of one more kind, and the calls, skills and projects that come with more use. */
const grow = async (round: number) => {
  for (const provider of ["nord", "sued"]) {
    const id = `pins-${provider}-${round}`;
    await aiModelCatalog.createProvider({ id, type: "ollama", label: `Pins ${provider} ${round}`, dataBoundary: "private" }, admin);
    await aiModelCatalog.createModels(
      id,
      ["klein", "gross", "schnell"].map((size) => ({
        id: `${id}-${size}`,
        label: `${size} ${round}`,
        providerModel: `${size}:latest`,
        outputTokenLimit: 32_768,
      })),
      admin,
    );
  }
  for (const [index, person] of people.entries())
    await sql`INSERT INTO ai.inference_calls(id,user_id,model_profile_id,provider_model,requested_class,kind,task,app_id,started_at,finished_at,lease_expires_at,input,output,pricing,cost,status)
      SELECT gen_random_uuid(),${person}::uuid,${`pins-nord-${round}-klein`},'klein:latest',CASE WHEN n%2=0 THEN 'fast' ELSE 'balanced' END,CASE WHEN n%3=0 THEN 'background' ELSE 'chat' END,
        'pins-' || n%4,${index === 0 ? "mail" : "spaces"},now()-n*interval '1 hour',now()-n*interval '1 hour'+interval '2 seconds',now(),
        800,200,'{"inputPerMillion":1,"outputPerMillion":2}',0.0012,'ok' FROM generate_series(1,20) n`;
  for (const name of ["rechnungen-pruefen", "protokoll-schreiben", "angebot-entwerfen"])
    await aiSkills.create({
      subject,
      name: `${name}-${round}`,
      description: `Hilft bei ${name.replace("-", " ")} (${round}).`,
      instructions: `Arbeite Schritt für Schritt: ${name.replace("-", " ")}.`,
    });
  for (const name of ["Einkauf", "Vertrieb"])
    await aiProjects.create({ subject, name: `${name} ${round}`, description: `Projekt ${name}` });
};

let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
databaseSuite()("Administration › KI: statements per section loader (integration)", () => {
  beforeAll(async () => {
    database = await useMigratedDatabase("core_admin_ai_pins");
    await sql`CHECKPOINT`;
    registerSettings(toLegacySettingDefs(CORE_SETTINGS));
    await sql`INSERT INTO auth.users(id,uid,provider,profile,admin,display_name) VALUES(${admin}::uuid,'ai-admin','local','user',true,'Ada Admin')`;
    for (const [index, id] of people.entries())
      await sql`INSERT INTO auth.users(id,uid,provider,profile,display_name) VALUES(${id}::uuid,${`ai-person-${index}`},'local','user',${["Lea Muster", "Mia Wolf", "Tom Beispiel"][index]!})`;
    await grow(1);
    const config = await aiQuotas.config();
    await aiQuotas.save(
      {
        enabled: true,
        revision: config.revision,
        unit: "EUR",
        rules: [
          {
            scope: "*",
            hours: 24 * 30,
            anchor: "2026-01-01T00:00:00.000Z",
            grants: people.map((userId, index) => ({ principal: { type: "user" as const, userId }, limit: [5, 10, null][index] ?? null })),
          },
        ],
      },
      admin,
    );
  }, 180_000);

  const sections: [string, (catalog: AiCatalog) => Promise<unknown>][] = [
    ["classes", ({ index, overview }) => loadAiClasses(index, overview, parseAiAreaQuery({}))],
    ["class open", ({ index, overview }) => loadAiClasses(index, overview, parseAiAreaQuery({ sec: "classes", slot: "balanced" }))],
    ["providers", (catalog) => loadAiProviders(catalog, parseAiAreaQuery({ sec: "providers" }))],
    ["provider open", (catalog) => loadAiProviders(catalog, parseAiAreaQuery({ sec: "providers", p: "pins-nord-1" }))],
    ["model open", (catalog) => loadAiProviders(catalog, parseAiAreaQuery({ sec: "providers", p: "pins-nord-1", m: "pins-nord-1-klein" }))],
    ["budgets", ({ index }) => loadAiBudgets(index)],
    ["budget brake", ({ index }) => loadAiBudgets(index, { brake: true })],
    ["people", ({ models }) => loadAiPeople(input({ sec: "budgets", rule: "people" }), models)],
    ["general", () => loadAiSettings(input({ sec: "general" }), "general")],
    ["jobs", () => loadAiSettings(input({ sec: "jobs" }), "jobs")],
    ["tools", () => loadAiSettings(input({ sec: "tools" }), "tools")],
    ["skills", () => loadAiSkills(input({ sec: "skills" }))],
    ["projects", () => loadAiProjects(input({ sec: "projects" }))],
    // Nutzung reads only the open view's parts; every other view is its own address.
    ["usage", () => loadAiUsage(input({ sec: "usage" }))],
    ["usage people", () => loadAiUsage(input({ sec: "usage", view: "comparisons" }))],
    ["usage models", () => loadAiUsage(input({ sec: "usage", view: "comparisons", compare: "models" }))],
    ["usage feedback", () => loadAiUsage(input({ sec: "usage", view: "feedback" }))],
    ["usage runs", () => loadAiUsage(input({ sec: "usage", view: "runs" }))],
    ["usage person", () => loadAiUsage(input({ sec: "usage", view: "runs", userId: people[0]! }))],
  ];

  /** The overview and each section loader, with the statements each one sends. */
  const measure = async () => {
    const meter = await meterSql();
    const report: Record<string, string[]> = {};
    try {
      // Warm the caches a running server holds, as every request after the first finds them.
      const warm = await overview();
      for (const [, load] of sections) await load(warm);
      let catalog = warm;
      report["overview without variants"] = await meter.during(() => overview(false));
      report.overview = await meter.during(async () => {
        catalog = await overview();
      });
      for (const [name, load] of sections)
        report[name] = await meter.during(async () => {
          expect(await load(catalog)).toBeTruthy();
        });
    } finally {
      await meter.close();
    }
    return report;
  };

  // A cold settings cache adds only these reads: settings are cache-aside in Valkey, so the pins below leave cache fills
  // out (#4629), and this test proves a cold load adds nothing else. It sets the cache's state itself (#4727).
  test("a cold settings cache adds only settings reads to a section, never other statements", async () => {
    const { invalidateSettingsCache } = await import("@k2b/cloud/services/settings/store");
    const { SETTINGS_MAP } = await import("@k2b/cloud/services/settings/defaults");
    const { requestCacheRedis } = await import("@k2b/cloud/services/request-cache-redis");
    const keys = [...SETTINGS_MAP.keys()];
    // What a test file that ended mid-read leaves in a Valkey it shared with this one: a fill lease on each key, which
    // refuses every fill until it runs out, so the warm-up below caches nothing (#4727).
    const cache = await requestCacheRedis();
    for (const key of keys) await cache.send("SET", [`settings:${key}`, "!cloud:cache-fill:v1:left-behind", "EX", "60"]);
    // The measurement owns its starting state: an empty cache, then one warm-up, whatever the cache held before.
    await invalidateSettingsCache(keys);
    const catalog = await overview();
    const budgets = sections.find(([name]) => name === "budgets")![1];
    await budgets(catalog);
    const meter = await meterSql();
    try {
      const warm = await meter.during(() => budgets(catalog));
      await invalidateSettingsCache(keys);
      const cold = await meter.during(() => budgets(catalog));
      expect(cold.length).toBeGreaterThan(warm.length);
      // its reads run in parallel, so their order may change; the set and the number of the others stay
      expect(cold.filter((statement) => !settingsRead(statement)).toSorted()).toEqual(warm.toSorted());
    } finally {
      await meter.close();
    }
  }, 120_000);

  test("each section loader costs a fixed number of statements, with more providers, models and use", async () => {
    const before = await measure();
    await grow(2);
    const after = await measure();
    // The pins count each loader's own statements; a settings cache fill depends on the shared Valkey (see above).
    const counts = (report: Record<string, string[]>) =>
      Object.fromEntries(Object.entries(report).map(([name, list]) => [name, list.filter((statement) => !settingsRead(statement)).length]));
    console.log(JSON.stringify({ before: counts(before), after: counts(after) }));
    // The page reads the overview, providers and models once and passes them on (before: 6 + one per provider, and
    // provider, model and people read the catalog again); Nutzung reads only the open view (before: 22 for every view).
    const fixed = {
      "overview without variants": 5,
      overview: 6,
      // the calls and cost of every class in 14 days are one statement, and the accounting unit one more
      "class open": 4,
      classes: 2,
      providers: 0,
      // Price fields read the installation unit once. Model details no longer load all budget rules and assignees.
      "provider open": 1,
      "model open": 14,
      budgets: 17,
      "budget brake": 18,
      people: 17,
      // the settings sections also read their form's stored values from settings.entries, which these pins leave out
      general: 1,
      jobs: 3,
      tools: 1,
      skills: 4,
      projects: 3,
      usage: 12,
      "usage people": 4,
      "usage models": 4,
      "usage feedback": 4,
      "usage runs": 3,
      "usage person": 4,
    };
    expect(counts(before)).toEqual(fixed);
    expect(counts(after)).toEqual(fixed);
    // The providers' request headers are one read for all of them, never one per provider.
    const headers = (report: Record<string, string[]>) =>
      report.overview!.filter((statement) => statement.includes("FROM ai.provider_request_headers")).length;
    expect([headers(before), headers(after)]).toEqual([1, 1]);
    // the 14 days of every class come from one read of the calls, never one per class
    const calls = (report: Record<string, string[]>) =>
      // The meter retains 120 characters; the aggregation projection may extend beyond that.
      report.classes!.filter((statement) => statement.startsWith("SELECT requested_class AS class,count(*)::int AS calls,")).length;
    expect([calls(before), calls(after)]).toEqual([1, 1]);
  }, 180_000);

  test("the classes read the calls and cost of every class in 14 days at once", async () => {
    const { index, overview: read } = await overview();
    const data = await loadAiClasses(index, read, parseAiAreaQuery({}));
    const [counted] = await sql<{ fast: number; balanced: number; cost: number }[]>`SELECT
      count(*) FILTER (WHERE requested_class='fast')::int AS fast,count(*) FILTER (WHERE requested_class='balanced')::int AS balanced,
      sum(cost)::float8 AS cost FROM ai.inference_calls WHERE started_at>=now()-interval '14 days'`;
    const byClass = Object.fromEntries((data.classUsage ?? []).map((entry) => [entry.class, entry.calls]));
    expect(byClass).toEqual({ fast: counted!.fast, balanced: counted!.balanced });
    expect((data.classUsage ?? []).reduce((sum, entry) => sum + (entry.cost ?? 0), 0)).toBeCloseTo(counted!.cost, 9);
    expect(data.unit).toBe("EUR");
  }, 60_000);

  test("class totals mark unknown costs and exclude calls beyond the 14-day boundary", async () => {
    // A transaction fixes now() for both the fixtures and the production query, including the exact boundary.
    await sql
      .begin(async (db) => {
        await db`DELETE FROM ai.inference_calls`;
        await db`INSERT INTO ai.inference_calls(id,user_id,model_profile_id,provider_model,requested_class,kind,task,started_at,lease_expires_at,cost,status)
        SELECT gen_random_uuid(),${admin}::uuid,'pins-nord-1-klein','klein:latest','fast','chat','boundary',
          now()-age,now(),cost,'ok' FROM (VALUES
          (interval '14 days',9.75::numeric),(interval '1 hour',NULL::numeric),
          (interval '14 days 1 second',100::numeric)) AS fixture(age,cost)`;
        expect(await aiModelCatalog.classUsage(db)).toEqual([{ class: "fast", calls: 2, cost: 9.75, unknownCosts: 1 }]);
        // Roll back fixture changes without depending on the wall-clock date.
        throw new Error("rollback boundary fixture");
      })
      .catch((error: unknown) => {
        if (!(error instanceof Error) || error.message !== "rollback boundary fixture") throw error;
      });
  });

  test("an accounting unit that cannot be read stays unknown, never a guessed currency", async () => {
    const { index, overview: read } = await overview();
    const config = spyOn(aiQuotas, "config").mockRejectedValue(new Error("cost_config unreadable"));
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      const data = await loadAiClasses(index, read, parseAiAreaQuery({}));
      // the calls are still read; only the unit is missing, so the page can show the calls and no amounts
      expect({ unit: data.unit, calls: data.classUsage !== null }).toEqual({ unit: null, calls: true });
    } finally {
      config.mockRestore();
      logged.mockRestore();
    }
  }, 60_000);
});

// Imported fixtures may clean up at file scope; keep the database until they have finished.
afterAll(async () => {
  await database?.drop();
});
