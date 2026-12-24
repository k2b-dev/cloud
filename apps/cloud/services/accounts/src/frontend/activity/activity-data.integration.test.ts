import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import type { CloudRuntime } from "@k2b/cloud/contracts";
import { type AuthContext, auth } from "@k2b/cloud/server";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { Hono } from "hono";
import { uniqueCallerAddress } from "../../../../../../../scripts/fixtures/caller-address";
import { meterSql } from "../../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../../scripts/fixtures/test-infra";
import "../../../../../../../scripts/fixtures/authorization-preload";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";
import { stubRailSnapshot } from "../../../../../../../tests/fixtures/rail-snapshot";
import { ssr } from "../../config";

// What one SSR load of each kind of the activity page costs the database, and which index its main query reads. The
// page reads the open requests for the sidebar badge and then only its kind's list: never another kind's.
const root = mkdtempSync(join(tmpdir(), "accounts-activity-data-integration-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: activityPage } = await import("./page");

const suite = suiteFor("database", "nats", "valkey");
const tag = crypto.randomUUID().slice(0, 8);
const created: string[] = [];

/** Each statement by what it reads, as the meter keeps its first 120 characters. */
const kind = (statement: string) =>
  statement.startsWith("SELECT id, display_name, uid, avatar_hash")
    ? "actor names"
    : statement.startsWith("SELECT u.*, (SELECT cache_version::text FROM auth.rail_state")
      ? "session person"
      : statement.includes("account_requests")
        ? "open requests"
        : statement.includes("auth.screen_preferences")
          ? "screen preferences"
          : statement.startsWith("SELECT COUNT(*)::int AS matching, COUNT(*) FILTER (WHERE automatic)::int AS automatic FROM ( SELECT")
            ? "audit bounded counts"
            : statement.includes("audit.events")
              ? "audit page"
              : statement.includes("notifications.batches")
                ? "batches page"
                : statement.includes("account_lifecycle_reminders") || statement.startsWith("SELECT r.id, r.user_id, r.uid AS reminder_uid")
                  ? statement.includes("COUNT(*)") || statement.includes("count(*)")
                    ? "reminders count"
                    : "reminders page"
                  : statement.includes("deleted_accounts") || statement.startsWith("SELECT id, deleted_user_id, uid, mail")
                    ? statement.includes("COUNT(*)") || statement.includes("count(*)")
                      ? "deleted count"
                      : "deleted page"
                    : statement;

suite("the activity page's data on its real path (integration)", () => {
  afterAll(async () => {
    await sql`DELETE FROM auth.deleted_accounts WHERE uid LIKE ${`activity-data-${tag}-%`}`;
    await sql`DELETE FROM audit.events WHERE target_label LIKE ${`activity-data-${tag}%`}`;
    for (const id of created) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  });

  test("each kind loads in a fixed number of statements", async () => {
    const [admin] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, admin, last_login_local)
      VALUES (${`activity-data-${tag}`}, 'local', 'user', ${`Ada ${tag}`}, true, now())
      RETURNING id`;
    created.push(admin!.id);
    // a realistic log: 20,000 events over 60 days, one in ten an automatic entry of a rotating app key
    await sql`
      INSERT INTO audit.events (created_at, action, outcome, actor_user_id, actor_uid, target_type, target_id, target_label, metadata)
      SELECT now() - (n * interval '259 seconds'), 'accounts.user.update', 'allowed', ${admin!.id}::uuid, ${`activity-data-${tag}`},
             'user', ${admin!.id}, ${`activity-data-${tag}`} || '-' || n,
             CASE WHEN n % 10 = 0 THEN '{"provenance":"system","service":"app-workload"}'::jsonb ELSE '{}'::jsonb END
      FROM generate_series(1, 20000) AS n`;
    await sql`ANALYZE audit.events`.simple();

    const headers = { cookie: `session_token=${await createTestSession(admin!.id)}`, "x-forwarded-for": uniqueCallerAddress() };
    const rail = stubRailSnapshot();
    const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
    app.use("*", async (c, next) => {
      c.set("runtime", { apps: [] });
      await next();
    });
    // the route as Accounts mounts it: the administrator check of the route, then the page
    app.route("/", new Hono<AuthContext>().get("/app/accounts/activity", auth.requireRole("admin", ssr.access), ...activityPage));
    const page = (address: string) => app.request(`/app/accounts/activity${address}`, { headers });
    const budget: Record<string, string[]> = {
      "": ["audit bounded counts", "audit page"],
      "?kind=notifications": ["batches page"],
      "?kind=reminders": ["reminders count", "reminders page"],
      "?kind=deleted": ["deleted count", "deleted page"],
    };
    try {
      // The detail link of a row appended on scroll must reopen its own page, including its private metadata.
      const deletionId = crypto.randomUUID();
      const prefix = `activity-data-${tag}-`;
      await sql`
        INSERT INTO auth.deleted_accounts (id, deleted_user_id, uid, reason, deleted_at, meta)
        SELECT CASE WHEN n = 1 THEN ${deletionId}::uuid ELSE gen_random_uuid() END, gen_random_uuid(),
               ${prefix} || n, 'manual_delete', '2026-11-18'::timestamptz + n * interval '1 minute',
               jsonb_build_object('reason', 'detail-for-record-' || n)
        FROM generate_series(1, 101) AS n`;
      const path = `?kind=deleted&q=${prefix}&reason=manual_delete`;
      const detail = await page(`${path}&page=2&entry=${deletionId}`);
      expect(detail.status).toBe(200);
      expect(await detail.text()).toContain("detail-for-record-1");
      expect(await (await page(path)).text()).not.toContain("detail-for-record-");
      for (const [address, own] of Object.entries(budget)) {
        // the session and the settings are warm, as on every running server
        expect((await page(address)).status).toBe(200);
        const meter = await meterSql();
        try {
          const statements = await meter.during(async () => {
            const response = await page(address);
            expect(response.status).toBe(200);
          });
          // besides the kind's own list: the signed-in person and the shell's screen preferences, as for every page,
          // and the open requests badge of the sidebar
          // the audit page names actors whose events carry no uid in one more batch; other test files share the log
          // and may write such events onto its newest page, so that one lookup may come, never more
          const names = statements.filter((statement) => kind(statement) === "actor names");
          expect(names.length, address || "audit").toBeLessThanOrEqual(address ? 0 : 1);
          expect(
            statements
              .map(kind)
              .filter((name) => name !== "actor names")
              .sort(),
            address || "audit",
          ).toEqual(["open requests", "screen preferences", "session person", ...own].sort());
          console.info(`activity${address || "?kind=audit"}: ${statements.length} statements`);
        } finally {
          await meter.close();
        }
      }
    } finally {
      rail.mockRestore();
    }
  }, 120_000);

  test("the next page starts after the last event shown, also when new events arrived meanwhile", async () => {
    const uid = `activity-pages-${tag}`;
    const [admin] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, admin, last_login_local)
      VALUES (${uid}, 'local', 'user', ${`Bo ${tag}`}, true, now())
      RETURNING id`;
    created.push(admin!.id);
    const label = `activity-data-${tag}-page`;
    const record = (from: number, to: number) => sql`
      INSERT INTO audit.events (created_at, action, outcome, actor_uid, target_type, target_label)
      SELECT now() - interval '1 day' + n * interval '1 second', 'accounts.user.update', 'allowed', ${uid}, 'user', ${label} || lpad(n::text, 4, '0')
      FROM generate_series(${from}::int, ${to}::int) AS n`;
    await record(1, 250);
    const headers = { cookie: `session_token=${await createTestSession(admin!.id)}`, "x-forwarded-for": uniqueCallerAddress() };
    const rail = stubRailSnapshot();
    const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
    app.use("*", async (c, next) => {
      c.set("runtime", { apps: [] });
      await next();
    });
    app.route("/", new Hono<AuthContext>().get("/app/accounts/activity", auth.requireRole("admin", ssr.access), ...activityPage));
    const open = async (address: string) => {
      const response = await app.request(address, { headers });
      expect(response.status, address).toBe(200);
      const html = await response.text();
      return {
        shown: [...new Set([...html.matchAll(new RegExp(`${label}(\\d{4})`, "g"))].map((match) => Number(match[1])))].sort((a, b) => b - a),
        link: (page: number) =>
          [...html.matchAll(/href="([^"]+)"/g)]
            .map((match) => match[1]!.replaceAll("&amp;", "&"))
            .find((href) => href.includes(`page=${page}`)),
      };
    };
    const numbers = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, index) => from - index);
    try {
      const first = await open(`/app/accounts/activity?target=${label}`);
      expect(first.shown).toEqual(numbers(250, 151));
      await record(251, 257);
      const address = first.link(2)!;
      const second = await open(address);
      expect(second.shown).toEqual(numbers(150, 51));
      // reload
      expect((await open(address)).shown).toEqual(second.shown);
      const third = await open(second.link(3)!);
      expect(third.shown).toEqual(numbers(50, 1));
      expect(third.link(4)).toBeUndefined();
      expect((await open(third.link(2)!)).shown).toEqual(second.shown);
      // an address from before the pages had a place still opens
      expect((await open(`/app/accounts/activity?target=${label}&page=3`)).shown).toEqual(numbers(57, 1));
    } finally {
      rail.mockRestore();
    }
  }, 60_000);
});
