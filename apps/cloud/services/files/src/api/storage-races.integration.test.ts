import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { inLockOrder } from "../../../../../../scripts/fixtures/lock-order";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { maintainStorages } from "../service/maintenance";
import {
  accessOf,
  activityOf,
  type Caller,
  createGroup,
  createPerson,
  createStorageOf,
  deletePerson,
  entryOf,
  leftovers,
  send,
} from "./storages.test-fixture";

if (testInfra.database && testInfra.nats && testInfra.valkey) {
  const database = await useMigratedDatabase("files_races");
  afterAll(() => database.drop());
}
await import("../../../../../../scripts/fixtures/authorization-preload");

setDefaultTimeout(60_000);
const suite = suiteFor("database", "nats", "valkey");

const LATER = 31 * 24 * 60 * 60 * 1000;
const sweep = () =>
  maintainStorages({ now: new Date(Date.now() + LATER), signal: new AbortController().signal, heartbeat: async () => {} });
const holdStorage = (id: string) => (holder: typeof sql) => holder`SELECT 1 FROM files.storages WHERE id = ${id}::uuid FOR UPDATE`;
const managers = async (id: string) => (await accessOf(id)).filter((entry) => entry.permission === "admin").length;

/** Every race runs several times and in both orders. */
const rounds = [0, 1, 2, 3];

suite("Two requests at the same moment", () => {
  test("a person gets one My files from two first requests", async () => {
    for (const round of rounds) {
      const person = await createPerson();
      const paths = round % 2 ? ["/storages", "/storages/personal"] : ["/storages/personal", "/storages"];
      const answers = await inLockOrder(
        (holder) => holder`SELECT 1 FROM auth.users WHERE id = ${person.id}::uuid FOR UPDATE`,
        paths.map((path) => () => send(person, "GET", path)),
      );
      const ids = answers.map(({ body }) => body.id ?? body.items[0].id);
      expect(ids[0]).toBe(ids[1]);
      const stored = await sql<{ id: string }[]>`SELECT id FROM files.storages WHERE owner_id = ${person.id}::uuid`;
      expect(stored.map((row) => row.id)).toEqual([ids[0]]);
      expect(await accessOf(ids[0])).toHaveLength(1);
    }
  });

  test("two managers who remove or lower each other, or leave, always leave one manager", async () => {
    const attacks: ((from: Caller, other: Caller, id: string) => Promise<{ status: number }>)[] = [
      async (from, other, id) => send(from, "DELETE", `/storages/${id}/access/${await entryOf(id, other)}`),
      async (from, other, id) => send(from, "PATCH", `/storages/${id}/access/${await entryOf(id, other)}`, { permission: "read" }),
      async (from, _other, id) => send(from, "DELETE", `/storages/${id}/access/${await entryOf(id, from)}`),
    ];
    for (const [index, attack] of attacks.entries()) {
      for (const counter of attacks.slice(index)) {
        for (const round of rounds) {
          const [first, second] = [await createPerson(), await createPerson()];
          const { id } = await createStorageOf(first, [{ principal: second.principal, permission: "admin" }]);
          const changes = [() => attack(first, second, id), () => counter(second, first, id)];
          const answers = await inLockOrder(holdStorage(id), round % 2 ? changes.reverse() : changes);
          expect(answers[0]!.status).toBe(200);
          // The second one lost Manage, or would leave the storage without a manager.
          expect([404, 403, 409]).toContain(answers[1]!.status);
          expect(await managers(id)).toBe(1);
        }
      }
    }
  });

  test("a manager who loses the permission while waiting is refused, also through a group", async () => {
    for (const _round of rounds) {
      const [first, second, member] = [await createPerson(), await createPerson(), await createPerson()];
      const team = await createGroup([member]);
      const { id } = await createStorageOf(first, [
        { principal: second.principal, permission: "admin" },
        { principal: team.principal, permission: "admin" },
      ]);
      const [, renamed] = await inLockOrder<{ status: number }>(holdStorage(id), [
        async () => send(first, "DELETE", `/storages/${id}/access/${await entryOf(id, second)}`),
        () => send(second, "PATCH", `/storages/${id}`, { name: "Too late" }),
      ]);
      expect(renamed!.status).toBe(404);
      const [deleted] = await inLockOrder(
        async (holder) => {
          await holdStorage(id)(holder);
          await holder`DELETE FROM auth.user_groups_v2 WHERE user_id = ${member.id}::uuid`;
        },
        [() => send(member, "DELETE", `/storages/${id}`)],
      );
      expect(deleted!.status).toBe(404);
      expect((await send(first, "GET", `/storages/${id}`)).body).toMatchObject({ name: "Shared work", deletedAt: null });
    }
  });

  test("an account whose sign-in ends while its change of a storage waits is refused", async () => {
    const owner = await createPerson();
    const { id } = await createStorageOf(owner);
    const { id: abandoned } = await createStorageOf(await createPerson());
    await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM files.storage_access WHERE storage_id = ${abandoned}::uuid)`;
    const [reader, successor] = [await createPerson(), await createPerson()];
    const shared = await send(owner, "POST", `/storages/${id}/access`, { principal: reader.principal, permission: "read" });
    const changes: Record<string, (caller: Caller) => ReturnType<typeof send>> = {
      rename: (caller) => send(caller, "PATCH", `/storages/${id}`, { name: "Too late" }),
      delete: (caller) => send(caller, "DELETE", `/storages/${id}`),
      share: (caller) => send(caller, "POST", `/storages/${id}/access`, { principal: successor.principal, permission: "read" }),
      "change access": (caller) => send(caller, "PATCH", `/storages/${id}/access/${shared.body.id}`, { permission: "write" }),
      "name a manager": (caller) => send(caller, "POST", `/admin/storages/${abandoned}/manager`, { principal: successor.principal }),
    };
    for (const [change, run] of Object.entries(changes)) {
      const manager = await createPerson("Mara Lind", { admin: true });
      expect((await send(owner, "POST", `/storages/${id}/access`, { principal: manager.principal, permission: "admin" })).status).toBe(201);
      const before = [await accessOf(id), await accessOf(abandoned)];
      const [answer] = await inLockOrder<{ status: number; body: any }>(
        async (holder) => {
          await holdStorage(id)(holder);
          await holdStorage(abandoned)(holder);
        },
        [
          () => run(manager),
          async () => {
            await sql`UPDATE auth.session_families SET revoked_at = now() WHERE user_id = ${manager.id}::uuid`;
            return { status: 0, body: {} };
          },
        ],
      );
      expect({ change, status: answer!.status, code: answer!.body.code }).toEqual({ change, status: 401, code: "SIGNED_OUT" });
      expect([await accessOf(id), await accessOf(abandoned)]).toEqual(before);
      expect((await send(owner, "GET", `/storages/${id}`)).body).toMatchObject({ name: "Shared work", deletedAt: null });
    }
  });

  test("deleting a storage and changing its access list happen one after the other", async () => {
    for (const round of rounds) {
      const [owner, guest] = [await createPerson(), await createPerson()];
      const { id } = await createStorageOf(owner);
      const remove = () => send(owner, "DELETE", `/storages/${id}`);
      const share = () => send(owner, "POST", `/storages/${id}/access`, { principal: guest.principal, permission: "read" });
      const answers = await inLockOrder(holdStorage(id), round % 2 ? [remove, share] : [share, remove]);
      expect(answers.map((answer) => answer.status)).toEqual(round % 2 ? [200, 409] : [201, 200]);
      expect(await accessOf(id)).toHaveLength(round % 2 ? 1 : 2);
    }
  });

  test("a storage is either brought back or removed for good", async () => {
    for (const round of rounds) {
      const owner = await createPerson();
      const { id } = await createStorageOf(owner);
      await send(owner, "DELETE", `/storages/${id}`);
      const restore = () => send(owner, "POST", `/storages/${id}/restore`);
      if (round % 2) {
        const [restored] = await inLockOrder<unknown>(holdStorage(id), [restore, sweep]);
        expect(restored).toMatchObject({ status: 200 });
        expect((await send(owner, "GET", `/storages/${id}`)).status).toBe(200);
      } else {
        // The removal holds the storage and waits for its entry; bringing it back waits for the storage.
        const [swept, restored] = await inLockOrder<unknown>(
          (holder) =>
            holder`SELECT 1 FROM auth.access WHERE id = (SELECT access_id FROM files.storage_access WHERE storage_id = ${id}::uuid) FOR UPDATE`,
          [sweep, restore],
        );
        expect(swept).toMatchObject({ failed: 0 });
        expect(restored).toMatchObject({ status: 404 });
        expect((await activityOf(id)).at(-1)).toMatchObject({ action: "storage.removed", actor_id: null });
      }
      expect(await leftovers()).toBe(0);
    }
  });

  test("My files of a deleted account is either handed over or removed for good", async () => {
    const admin = await createPerson("Ada Admin", { admin: true });
    for (const round of rounds) {
      const [former, heir] = [await createPerson(), await createPerson()];
      const { id } = (await send(former, "GET", "/storages/personal")).body;
      await deletePerson(former);
      await maintainStorages({ now: new Date(), signal: new AbortController().signal, heartbeat: async () => {} });
      const handOver = () => send(admin, "POST", `/admin/storages/${id}/handover`, { userId: heir.id, name: "Handed over" });
      if (round % 2) {
        const [handed] = await inLockOrder<unknown>(holdStorage(id), [handOver, sweep]);
        expect(handed).toMatchObject({ status: 200 });
        expect((await send(heir, "GET", `/storages/${id}`)).status).toBe(200);
      } else {
        const [swept, handed] = await inLockOrder<unknown>((holder) => holder`LOCK TABLE files.activity IN SHARE MODE`, [sweep, handOver]);
        expect(swept).toMatchObject({ failed: 0 });
        expect(handed).toMatchObject({ status: 404 });
      }
    }
  });

  test("two administrators name one manager", async () => {
    const admins = [await createPerson("Ada Admin", { admin: true }), await createPerson("Ben Admin", { admin: true })];
    for (const _round of rounds) {
      const [former, first, second] = [await createPerson(), await createPerson(), await createPerson()];
      const { id } = await createStorageOf(former);
      await deletePerson(former);
      const answers = await inLockOrder(holdStorage(id), [
        () => send(admins[0]!, "POST", `/admin/storages/${id}/manager`, { principal: first.principal }),
        () => send(admins[1]!, "POST", `/admin/storages/${id}/manager`, { principal: second.principal }),
      ]);
      expect(answers.map((answer) => answer.status)).toEqual([200, 409]);
      expect(await accessOf(id)).toMatchObject([{ user_id: first.id, permission: "admin" }]);
    }
  });

  test("deleting an account never waits for Files, and its storage stays", async () => {
    const person = await createPerson();
    const { id } = (await send(person, "GET", "/storages/personal")).body;
    const holder = await sql.reserve();
    try {
      await holder`BEGIN`;
      await holdStorage(id)(holder as unknown as typeof sql);
      await deletePerson(person);
      await holder`COMMIT`;
    } finally {
      holder.release();
    }
    const [storage] = await sql`SELECT owner_name FROM files.storages WHERE id = ${id}::uuid`;
    expect(storage).toMatchObject({ owner_name: person.name });
    expect(await leftovers()).toBe(0);
  });
});
