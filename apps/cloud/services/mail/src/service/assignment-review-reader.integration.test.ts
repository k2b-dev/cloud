import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { assignmentReviewChangeQuery, loadAssignmentReviewChange } from "./capability-review-readers";

const id = (kind: number, n: number) => `${kind.toString(16).padStart(8, "0")}-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const users = Array.from({ length: 300 }, (_, n) => id(1, n));
const groups = Array.from({ length: 1_000 }, (_, n) => id(6, n));
const mailboxId = id(4, 0),
  conversationId = id(5, 0),
  accessId = id(2, 0);
const params = {
  mailboxId,
  conversationIds: ["BENCH1"],
  assigneeUserIds: users.slice(20, 40),
  mode: "replace" as const,
  actorUserId: null,
};

suiteFor("database", "valkey")("assignment review reachability and SQL budget", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  beforeAll(async () => {
    database = await useMigratedDatabase("mail_review_reader");
    // Same frozen flat fixture as the reader benchmark: 300 people, 10 direct groups each.
    let seed = 0x50332026;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    for (let n = groups.length - 1; n > 0; n--) {
      const other = Math.floor(random() * (n + 1));
      [groups[n], groups[other]] = [groups[other]!, groups[n]!];
    }
    await sql`INSERT INTO auth.users ${sql(users.map((userId, n) => ({ id: userId, uid: `bench-${n}`, display_name: `Person ${n}`, provider: "local", profile: "user", mail: `bench-${n}@example.test` })))}`;
    await sql`INSERT INTO auth.groups ${sql(groups.map((groupId, n) => ({ id: groupId, cn: `local:bench-${n}`, name: `Bench ${n}`, provider: "local" })))}`;
    const memberships: { user_id: string; group_id: string }[] = [];
    for (const user of users) {
      const direct = new Set([groups[0]!]);
      while (direct.size < 10) direct.add(groups[1 + Math.floor(random() * (groups.length - 1))]!);
      for (const group of direct) memberships.push({ user_id: user, group_id: group });
    }
    await sql`INSERT INTO auth.user_groups_v2 ${sql(memberships)}`;
    await sql`INSERT INTO auth.access(id,group_id,permission) VALUES(${accessId}::uuid,${groups[0]!}::uuid,'write')`;
    await sql`INSERT INTO mail.mailboxes(id,short_id,name) VALUES(${mailboxId}::uuid,'BENCH1','Benchmark')`;
    await sql`INSERT INTO mail.conversations(id,short_id,mailbox_id,subject,latest_message_at)
      VALUES(${conversationId}::uuid,'BENCH1',${mailboxId}::uuid,'Benchmark','2026-12-02T00:00:00Z'::timestamptz)`;
    await sql`INSERT INTO mail.mailbox_assigned_access(mailbox_id,access_id) VALUES(${mailboxId}::uuid,${accessId}::uuid)`;
    await sql`INSERT INTO mail.conversation_assignees ${sql(users.slice(0, 20).map((userId) => ({ conversation_id: conversationId, user_id: userId })))}`;
    for (const table of ["groups", "group_groups_v2", "user_groups_v2", "users"]) await sql.unsafe(`ANALYZE auth.${table}`);
  }, 60_000);
  afterAll(async () => {
    await database?.drop();
  });

  test("the production-default JIT threshold does not compile a small flat assignment review", async () => {
    const [row] = await sql.begin(async (tx) => {
      await tx`SET LOCAL jit = on`;
      await tx`SET LOCAL jit_above_cost = 100000`;
      return tx<
        { "QUERY PLAN": { Plan: { "Total Cost": number }; JIT?: unknown }[] }[]
      >`EXPLAIN (ANALYZE, FORMAT JSON) ${assignmentReviewChangeQuery(params)}`;
    });
    const plan = row?.["QUERY PLAN"][0];
    if (!plan) throw new Error("Missing assignment review plan");
    const cost = plan.Plan["Total Cost"];
    console.info("MAIL_ASSIGNMENT_REVIEW_PLAN_COST", cost);
    expect(cost, `assignment review estimated total cost ${cost}`).toBeLessThan(100_000);
    expect(plan.JIT).toBeUndefined();
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        const change = await loadAssignmentReviewChange(params);
        expect(change.addedTotal).toBe(20);
        expect(change.removedTotal).toBe(20);
      });
      expect(statements).toHaveLength(1);
    } finally {
      await meter.close();
    }
  });

  test("diamonds and removed memberships keep assigned-only and full access distinct", async () => {
    const root = groups[0]!,
      leaf = id(8, 0),
      left = id(8, 1),
      right = id(8, 2);
    await sql`INSERT INTO auth.groups ${sql([leaf, left, right].map((group) => ({ id: group, cn: `local:${group}`, name: group, provider: "local" })))}`;
    await sql`INSERT INTO auth.group_groups_v2(parent_group_id,child_group_id) VALUES
      (${root}::uuid,${left}::uuid),(${root}::uuid,${right}::uuid),(${left}::uuid,${leaf}::uuid),(${right}::uuid,${leaf}::uuid)`;
    await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${users[0]!}::uuid,${leaf}::uuid)`;
    await sql`DELETE FROM auth.user_groups_v2 WHERE user_id=${users[0]!}::uuid AND group_id=${root}::uuid`;
    expect((await loadAssignmentReviewChange(params)).removedTotal).toBe(20);
    await sql`DELETE FROM auth.group_groups_v2 WHERE parent_group_id=${left}::uuid AND child_group_id=${leaf}::uuid`;
    expect((await loadAssignmentReviewChange(params)).removedTotal).toBe(20);
    await sql`DELETE FROM auth.user_groups_v2 WHERE user_id=${users[0]!}::uuid AND group_id=${leaf}::uuid`;
    expect((await loadAssignmentReviewChange(params)).removedTotal).toBe(19);

    const full = id(2, 1);
    await sql`INSERT INTO auth.access(id,user_id,permission) VALUES(${full}::uuid,${users[1]!}::uuid,'read')`;
    await sql`INSERT INTO mail.mailbox_access(mailbox_id,access_id) VALUES(${mailboxId}::uuid,${full}::uuid)`;
    expect((await loadAssignmentReviewChange(params)).removedTotal).toBe(18);
    await sql`UPDATE auth.access SET user_id=NULL,group_id=${root}::uuid WHERE id=${full}::uuid`;
    expect((await loadAssignmentReviewChange(params)).removedTotal).toBe(0);
    await sql`UPDATE auth.access SET permission='none' WHERE id=${full}::uuid`;
    expect((await loadAssignmentReviewChange(params)).removedTotal).toBe(19);
    await sql`UPDATE auth.access SET permission='read',group_id=NULL,authenticated_only=true WHERE id=${full}::uuid`;
    expect((await loadAssignmentReviewChange(params)).removedTotal).toBe(0);
    await sql`UPDATE auth.access SET authenticated_only=false WHERE id=${full}::uuid`;
    expect((await loadAssignmentReviewChange(params)).removedTotal).toBe(0);
    await sql`DELETE FROM auth.access WHERE id=${full}::uuid`;
    expect((await loadAssignmentReviewChange({ ...params, actorUserId: users[20]! })).addedTotal).toBe(19);
  });

  test("service accounts use only their own grants and never inherit user groups or authenticated access", async () => {
    const serviceId = id(7, 0),
      serviceGrant = id(2, 2),
      everyone = id(2, 3);
    await sql`INSERT INTO auth.service_accounts(id,name,kind) VALUES(${serviceId}::uuid,'Review service','standalone')`;
    await sql`INSERT INTO auth.access(id,service_account_id,permission) VALUES(${serviceGrant}::uuid,${serviceId}::uuid,'write')`;
    await sql`INSERT INTO mail.mailbox_assigned_access(mailbox_id,access_id) VALUES(${mailboxId}::uuid,${serviceGrant}::uuid)`;
    await sql`INSERT INTO mail.conversation_assignees(conversation_id,service_account_id) VALUES(${conversationId}::uuid,${serviceId}::uuid)`;
    await sql`INSERT INTO auth.access(id,authenticated_only,permission) VALUES(${everyone}::uuid,true,'read')`;
    await sql`INSERT INTO mail.mailbox_access(mailbox_id,access_id) VALUES(${mailboxId}::uuid,${everyone}::uuid)`;
    const review = await loadAssignmentReviewChange({ ...params, assigneeUserIds: [] });
    expect(review.removed).toEqual([{ name: "Review service" }]);
    expect(review.removedTotal).toBe(1);
    await sql`INSERT INTO mail.mailbox_access(mailbox_id,access_id) VALUES(${mailboxId}::uuid,${serviceGrant}::uuid)`;
    expect((await loadAssignmentReviewChange({ ...params, assigneeUserIds: [] })).removedTotal).toBe(0);
  });
});
