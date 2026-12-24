import { afterAll, expect, spyOn, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import {
  beginMailboxHydration,
  finishMailboxHydration,
  type MailboxHydrationWork,
  publishPendingHydrationWork,
  requestMailboxHydration,
} from "./hydration-work";

const suite = suiteFor("database", "nats", "valkey");

suite("mail durable hydration wake", () => {
  const mailboxIds: string[] = [];
  const mailbox = async (): Promise<string> => {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO mail.mailboxes (short_id, name) VALUES (${newShortId()}, 'Hydration work fixture') RETURNING id
    `;
    if (!row) throw new Error("Could not create hydration fixture mailbox");
    mailboxIds.push(row.id);
    return row.id;
  };
  afterAll(async () => {
    for (const id of mailboxIds) await sql`DELETE FROM mail.mailboxes WHERE id = ${id}::uuid`;
  });

  test("requests merge while running, completion allocates one successor, and stale redelivery cannot retire it", async () => {
    const mailboxId = await mailbox();
    const first = await requestMailboxHydration(sql, mailboxId);
    expect(await beginMailboxHydration(first, "fixture")).toEqual({ retryBodies: false, foregroundBodies: false });
    for (let index = 0; index < 16; index += 1) {
      expect(await requestMailboxHydration(sql, mailboxId)).toEqual(first);
    }
    await finishMailboxHydration(first, false, "fixture");
    const [successor] = await sql<{ mailbox_id: string; job_id: string }[]>`
      SELECT mailbox_id, job_id FROM mail.hydration_work WHERE mailbox_id = ${mailboxId}::uuid
    `;
    expect(successor?.job_id).toBeString();
    expect(successor?.job_id).not.toBe(first.job_id);
    expect(await beginMailboxHydration(first, "fixture")).toBeNull();
    await finishMailboxHydration(first, false, "fixture");
    expect(await beginMailboxHydration(successor!, "fixture")).toEqual({ retryBodies: false, foregroundBodies: false });
    await finishMailboxHydration(successor!, false, "fixture");
    const [idle] = await sql<{ job_id: string | null; requested_again_at: Date | null }[]>`
      SELECT job_id, requested_again_at FROM mail.hydration_work WHERE mailbox_id = ${mailboxId}::uuid
    `;
    expect(idle).toEqual({ job_id: null, requested_again_at: null });
    const afterCompletion = await requestMailboxHydration(sql, mailboxId);
    expect(afterCompletion.job_id).not.toBe(successor!.job_id);
    await beginMailboxHydration(afterCompletion, "fixture");
    await finishMailboxHydration(afterCompletion, false, "fixture");
  });

  test("trailing fresh work does not retry a failed body; a due request keeps its retry intent across contention", async () => {
    const mailboxId = await mailbox();
    const first = await requestMailboxHydration(sql, mailboxId);
    expect(await beginMailboxHydration(first, "fixture")).toEqual({ retryBodies: false, foregroundBodies: false });
    await requestMailboxHydration(sql, mailboxId, { retry: true });
    // The generation resubmits after a busy provider lease, consuming the new retry request.
    expect(await beginMailboxHydration(first, "fixture")).toEqual({ retryBodies: true, foregroundBodies: false });
    expect(await beginMailboxHydration(first, "fixture")).toEqual({ retryBodies: true, foregroundBodies: false });
    await requestMailboxHydration(sql, mailboxId);
    await finishMailboxHydration(first, false, "fixture");
    const [next] = await sql<{ mailbox_id: string; job_id: string }[]>`
      SELECT mailbox_id, job_id FROM mail.hydration_work WHERE mailbox_id = ${mailboxId}::uuid
    `;
    expect(await beginMailboxHydration(next!, "fixture")).toEqual({ retryBodies: false, foregroundBodies: false });
    await finishMailboxHydration(next!, false, "fixture");
  });

  test("an arrival promotes one batch, keeps that intent across contention, and a new arrival can promote the successor", async () => {
    const mailboxId = await mailbox();
    const first = await requestMailboxHydration(sql, mailboxId, { foreground: true });
    expect(await beginMailboxHydration(first, "fixture")).toEqual({ retryBodies: false, foregroundBodies: true });
    expect(await beginMailboxHydration(first, "busy-retry")).toEqual({ retryBodies: false, foregroundBodies: true });
    await finishMailboxHydration(first, true, "busy-retry");
    const [background] = await sql<{ mailbox_id: string; job_id: string }[]>`
      SELECT mailbox_id, job_id FROM mail.hydration_work WHERE mailbox_id = ${mailboxId}::uuid
    `;
    expect(await beginMailboxHydration(background!, "next")).toEqual({ retryBodies: false, foregroundBodies: false });
    await requestMailboxHydration(sql, mailboxId, { foreground: true });
    await finishMailboxHydration(background!, true, "next");
    const [arrival] = await sql<{ mailbox_id: string; job_id: string }[]>`
      SELECT mailbox_id, job_id FROM mail.hydration_work WHERE mailbox_id = ${mailboxId}::uuid
    `;
    expect(await beginMailboxHydration(arrival!, "arrival")).toEqual({ retryBodies: false, foregroundBodies: true });
    await finishMailboxHydration(arrival!, false, "arrival");
  });

  test("a background request during a deep batch preserves its pending foreground arrival", async () => {
    const work = await requestMailboxHydration(sql, await mailbox(), { foreground: true });
    expect(await beginMailboxHydration(work, "deep")).toMatchObject({ foregroundBodies: true });
    await requestMailboxHydration(sql, work.mailbox_id);
    await finishMailboxHydration(work, true, "deep", {
      probe: { retry: true, arrivals: {} },
      foregroundBodies: true,
    });
    const [next] = await sql<{ mailbox_id: string; job_id: string }[]>`SELECT mailbox_id, job_id FROM mail.hydration_work
      WHERE mailbox_id = ${work.mailbox_id}::uuid`;
    if (!next) throw new Error("pending foreground arrival missing");
    expect(await beginMailboxHydration(next, "arrival")).toMatchObject({ foregroundBodies: true });
    await finishMailboxHydration(next, false, "arrival");
  });

  test("an expired delivery cannot retire the generation now owned by its redelivery", async () => {
    const work = await requestMailboxHydration(sql, await mailbox());
    await beginMailboxHydration(work, "expired");
    await beginMailboxHydration(work, "redelivery");
    await requestMailboxHydration(sql, work.mailbox_id);
    await finishMailboxHydration(work, false, "expired");
    const [stillOwned] = await sql<{ job_id: string; delivery_id: string; requested: boolean }[]>`
      SELECT job_id, delivery_id, requested_again_at IS NOT NULL AS requested
      FROM mail.hydration_work WHERE mailbox_id = ${work.mailbox_id}::uuid
    `;
    expect(stillOwned).toEqual({ job_id: work.job_id, delivery_id: "redelivery", requested: true });
    await finishMailboxHydration(work, false, "redelivery");
    const [next] = await sql<{ mailbox_id: string; job_id: string }[]>`
      SELECT mailbox_id, job_id FROM mail.hydration_work WHERE mailbox_id = ${work.mailbox_id}::uuid
    `;
    expect(next?.job_id).not.toBe(work.job_id);
    await beginMailboxHydration(next!, "next");
    await finishMailboxHydration(next!, false, "next");
  });

  test("a cursor survives publication, a crash and redelivery; a late completion cannot replace it", async () => {
    const work = await requestMailboxHydration(sql, await mailbox(), { retry: true, foreground: true });
    const probe = { retry: false, after: { date: "2026-01-01 10:00:00.123456+00", id: crypto.randomUUID() } };
    await beginMailboxHydration(work, "first");
    await finishMailboxHydration(work, true, "first", { probe, retryBodies: true, foregroundBodies: true });
    let next: typeof work | undefined;
    await publishPendingHydrationWork(async (row) => {
      next = row;
    }, work.mailbox_id);
    if (!next) throw new Error("continuation was not published");
    expect(next.job_id).not.toBe(work.job_id);
    const expected = { retryBodies: true, foregroundBodies: true, probe };
    expect(await beginMailboxHydration(next, "crashed")).toEqual(expected);
    expect(await beginMailboxHydration(next, "redelivery")).toEqual(expected);
    await finishMailboxHydration(next, true, "crashed", { probe: { retry: true } });
    expect(await beginMailboxHydration(next, "still-owned")).toEqual(expected);
    await finishMailboxHydration(next, false, "still-owned");
  });

  test("a cursor from another generation is ignored after rollback and roll-forward", async () => {
    const work = await requestMailboxHydration(sql, await mailbox());
    const probe = { retry: false, after: { date: "2026-01-01 10:00:00.123456+00", id: crypto.randomUUID() } };
    await beginMailboxHydration(work, "first");
    await finishMailboxHydration(work, true, "first", { probe });
    const [next] = await sql<MailboxHydrationWork[]>`SELECT mailbox_id, job_id FROM mail.hydration_work
      WHERE mailbox_id = ${work.mailbox_id}::uuid`;
    if (!next) throw new Error("continuation missing");
    await sql`UPDATE mail.hydration_work SET probe = jsonb_set(probe, '{jobId}', to_jsonb(${work.job_id}::text))
      WHERE mailbox_id = ${work.mailbox_id}::uuid`;
    expect(await beginMailboxHydration(next, "roll-forward")).toEqual({ retryBodies: false, foregroundBodies: false });
    await finishMailboxHydration(next, false, "roll-forward");
  });

  test.each([false, true])("a new request retains a saved or in-flight cursor (in-flight: %s)", async (inFlight) => {
    const work = await requestMailboxHydration(sql, await mailbox());
    const probe = { retry: false, after: { date: "2026-01-01 10:00:00.123456+00", id: crypto.randomUUID() } };
    await beginMailboxHydration(work, "first");
    if (!inFlight) await finishMailboxHydration(work, true, "first", { probe });
    const requested = await requestMailboxHydration(sql, work.mailbox_id, { foreground: true });
    if (inFlight) await finishMailboxHydration(work, true, "first", { probe });
    const [next] = await sql<
      (typeof work)[]
    >`SELECT mailbox_id, job_id FROM mail.hydration_work WHERE mailbox_id = ${work.mailbox_id}::uuid`;
    if (!next) throw new Error("request was lost");
    expect(await beginMailboxHydration(next, "new-request")).toEqual({
      retryBodies: false,
      foregroundBodies: true,
      probe: { ...probe, arrivals: {} },
    });
    if (!inFlight) expect(next.job_id).toBe(requested.job_id);
    await finishMailboxHydration(next, false, "new-request");
  });

  test("an arrival cannot replace the guaranteed deep turn across busy redelivery", async () => {
    const work = await requestMailboxHydration(sql, await mailbox(), { retry: true });
    const after = { date: "2026-01-01 10:00:00.123456+00", id: crypto.randomUUID() };
    await beginMailboxHydration(work, "arrival");
    await requestMailboxHydration(sql, work.mailbox_id, { foreground: true });
    await finishMailboxHydration(work, true, "arrival", {
      probe: { retry: true, after, arrivals: { after }, deepNext: true },
      retryBodies: true,
    });
    const [next] = await sql<MailboxHydrationWork[]>`SELECT mailbox_id, job_id FROM mail.hydration_work
      WHERE mailbox_id = ${work.mailbox_id}::uuid`;
    if (!next) throw new Error("deep turn missing");
    const expected = { retryBodies: true, foregroundBodies: true, probe: { retry: true, after, arrivals: {}, deepNext: true as const } };
    expect(await beginMailboxHydration(next, "busy")).toEqual(expected);
    await requestMailboxHydration(sql, work.mailbox_id, { foreground: true });
    expect(await beginMailboxHydration(next, "redelivery")).toEqual(expected);
    await finishMailboxHydration(next, false, "redelivery");
  });

  test("periodic recovery republishes active progress without a trailing request, and idle recovery starts a retry pass", async () => {
    const work = await requestMailboxHydration(sql, await mailbox());
    const probe = { retry: false, after: { date: "2026-01-01 10:00:00.123456+00", id: crypto.randomUUID() } };
    await beginMailboxHydration(work, "first");
    await finishMailboxHydration(work, true, "first", { probe });
    let next: typeof work | undefined;
    await publishPendingHydrationWork(async (row) => {
      next = row;
    }, work.mailbox_id);
    if (!next) throw new Error("continuation missing");
    expect(await requestMailboxHydration(sql, work.mailbox_id, { retry: true, resume: true })).toEqual(next);
    const republished: string[] = [];
    await publishPendingHydrationWork(async (row) => {
      republished.push(row.job_id);
    }, work.mailbox_id);
    expect(republished).toEqual([next.job_id]);
    expect(await beginMailboxHydration(next, "recovered")).toEqual({ retryBodies: false, foregroundBodies: false, probe });
    await finishMailboxHydration(next, false, "recovered");
    const [idle] = await sql<
      { job_id: string | null }[]
    >`SELECT job_id FROM mail.hydration_work WHERE mailbox_id = ${work.mailbox_id}::uuid`;
    expect(idle?.job_id).toBeNull();
    const retried = await requestMailboxHydration(sql, work.mailbox_id, { retry: true, resume: true });
    expect(await beginMailboxHydration(retried, "idle-recovery")).toEqual({ retryBodies: true, foregroundBodies: false });
    await finishMailboxHydration(retried, false, "idle-recovery");
  });

  test.each([false, true])("a real request overrides empty-pass quiet, including at completion (in-flight: %s)", async (inFlight) => {
    const work = await requestMailboxHydration(sql, await mailbox());
    await beginMailboxHydration(work, "empty");
    if (inFlight) await requestMailboxHydration(sql, work.mailbox_id, { retry: true });
    await finishMailboxHydration(work, false, "empty", { quietForMs: 15 * 60_000 });
    if (!inFlight) await requestMailboxHydration(sql, work.mailbox_id, { retry: true });
    const [next] = await sql<MailboxHydrationWork[]>`SELECT mailbox_id, job_id FROM mail.hydration_work
      WHERE mailbox_id = ${work.mailbox_id}::uuid`;
    if (!next) throw new Error("new request missing");
    expect(next.job_id).not.toBe(work.job_id);
    expect(await beginMailboxHydration(next, "new-request")).toEqual({ retryBodies: true, foregroundBodies: false });
    await finishMailboxHydration(next, false, "new-request");
  });

  test("empty-pass quiet uses the database clock when the process clock is skewed", async () => {
    const work = await requestMailboxHydration(sql, await mailbox());
    await beginMailboxHydration(work, "skewed-clock");
    const [before] = await sql<{ at: string }[]>`SELECT clock_timestamp()::text AS at`;
    if (!before) throw new Error("database clock unavailable");
    const clock = spyOn(Date, "now").mockReturnValue(Date.parse("2000-01-01T00:00:00Z"));
    try {
      await finishMailboxHydration(work, false, "skewed-clock", { quietForMs: 15 * 60_000 });
    } finally {
      clock.mockRestore();
    }
    const [row] = await sql<{ bounded: boolean }[]>`
      SELECT (probe->>'quietUntil')::timestamptz >= ${before.at}::timestamptz + interval '15 minutes'
        AND (probe->>'quietUntil')::timestamptz <= clock_timestamp() + interval '15 minutes' AS bounded
      FROM mail.hydration_work WHERE mailbox_id = ${work.mailbox_id}::uuid
    `;
    expect(row?.bounded).toBe(true);
  });

  test.each([false, true])("arrivals retain a deep retry cursor across the completion boundary (in-flight: %s)", async (inFlight) => {
    let work = await requestMailboxHydration(sql, await mailbox(), { retry: true });
    const probe = { retry: true, after: { date: "2026-01-01 10:00:00.123456+00", id: crypto.randomUUID() } };
    await beginMailboxHydration(work, "deep-scan");
    if (!inFlight) {
      await finishMailboxHydration(work, true, "deep-scan", { probe, retryBodies: true });
      const [next] = await sql<MailboxHydrationWork[]>`SELECT mailbox_id, job_id FROM mail.hydration_work
        WHERE mailbox_id = ${work.mailbox_id}::uuid`;
      if (!next) throw new Error("deep scan continuation missing");
      work = next;
    }
    await requestMailboxHydration(sql, work.mailbox_id, { foreground: true });
    if (inFlight) {
      await finishMailboxHydration(work, true, "deep-scan", { probe, retryBodies: true });
      const [next] = await sql<MailboxHydrationWork[]>`SELECT mailbox_id, job_id FROM mail.hydration_work
        WHERE mailbox_id = ${work.mailbox_id}::uuid`;
      if (!next) throw new Error("arrival continuation missing");
      work = next;
    }
    const begun = await beginMailboxHydration(work, "arrival");
    expect(begun?.probe).toMatchObject(probe);
    // The arrival has a separate top probe; it does not erase the retry position.
    expect(begun?.probe).toHaveProperty("arrivals", {});
    await finishMailboxHydration(work, false, "arrival");
  });

  test("rolling back the domain transaction rolls back the wake", async () => {
    const mailboxId = await mailbox();
    await expect(
      sql.begin(async (tx) => {
        await requestMailboxHydration(tx, mailboxId);
        throw new Error("Fixture rollback");
      }),
    ).rejects.toThrow("Fixture rollback");
    const rows = await sql`SELECT mailbox_id FROM mail.hydration_work WHERE mailbox_id = ${mailboxId}::uuid`;
    expect(rows).toHaveLength(0);
  });

  test("stopping publication leaves the generation due for a later process", async () => {
    const work = await requestMailboxHydration(sql, await mailbox());
    const attempted: string[] = [];
    await publishPendingHydrationWork(
      async (next) => {
        attempted.push(next.job_id);
      },
      work.mailbox_id,
      () => true,
    );
    expect(attempted).toEqual([]);
    const [pending] = await sql<{ published_at: Date | null }[]>`
      SELECT published_at FROM mail.hydration_work WHERE mailbox_id = ${work.mailbox_id}::uuid
    `;
    expect(pending?.published_at).toBeNull();
    await publishPendingHydrationWork(async (next) => {
      attempted.push(next.job_id);
    }, work.mailbox_id);
    expect(attempted).toEqual([work.job_id]);
  });

  test("a failed publication stays due and does not block the next mailbox; retries reuse the same generation", async () => {
    const first = await requestMailboxHydration(sql, await mailbox());
    const second = await requestMailboxHydration(sql, await mailbox());
    const attempted: string[] = [];
    for (const request of [first, second]) {
      await publishPendingHydrationWork(async (work) => {
        attempted.push(work.job_id);
        if (work.job_id === first.job_id) throw new Error("Fixture broker failure");
      }, request.mailbox_id);
    }
    expect(attempted).toContain(first.job_id);
    expect(attempted).toContain(second.job_id);
    const retried: string[] = [];
    for (const request of [first, second]) {
      await publishPendingHydrationWork(async (work) => {
        retried.push(work.job_id);
      }, request.mailbox_id);
    }
    expect(retried).toEqual([first.job_id]);
  });
});
