import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import { redis, sql } from "../../runtime/clients";
import { announcements } from "./index";

const suite = suiteFor("database", "valkey");
const userId = crypto.randomUUID();
const now = new Date("2026-12-10T12:00:00.000Z");
const yesterday = "2026-12-09T12:00:00.000Z";
const refused = { ok: false, error: { status: 400, message: "expiresAt: Expiry date must be after publish date." } };
const data = { kind: "announcement", title: "Dates test", body: "Test", tone: "info" } as const;

suite("the dates of an announcement", () => {
  beforeAll(async () => {
    await sql`INSERT INTO auth.users (id,uid,provider,profile) VALUES (${userId},${userId},'local','user')`;
    setSystemTime(now);
  });
  afterAll(async () => {
    setSystemTime();
    await sql`DELETE FROM announcements.entries WHERE created_by=${userId}`;
    await sql`DELETE FROM auth.users WHERE id=${userId}`;
    await redis.del("appglobalcache:shared:announcements:v1");
  });

  test("an end that is over is refused at its field, with a start and without one", async () => {
    expect(await announcements.admin.create({ actorId: userId, data: { ...data, expiresAt: yesterday } })).toMatchObject(refused);
    expect(
      await announcements.admin.create({
        actorId: userId,
        data: { ...data, publishedAt: now.toISOString(), expiresAt: now.toISOString() },
      }),
    ).toMatchObject(refused);
    expect(await sql`SELECT id FROM announcements.entries WHERE created_by=${userId}`).toHaveLength(0);
  });

  test("a stored entry keeps its start for the check until another one is sent", async () => {
    const created = await announcements.admin.create({
      actorId: userId,
      data: { ...data, publishedAt: "2026-12-20T12:00:00.000Z", expiresAt: null },
    });
    if (!created.ok) throw new Error(created.error.message);
    const update = (change: { publishedAt?: string; expiresAt?: string }) =>
      announcements.admin.update({ id: created.data.id, actorId: userId, data: change });
    expect(await update({ expiresAt: "2026-12-15T12:00:00.000Z" })).toMatchObject(refused);
    expect(await update({ publishedAt: now.toISOString(), expiresAt: "2026-12-15T12:00:00.000Z" })).toMatchObject({
      ok: true,
      data: { publishedAt: now.toISOString(), expiresAt: "2026-12-15T12:00:00.000Z" },
    });
  });
});
