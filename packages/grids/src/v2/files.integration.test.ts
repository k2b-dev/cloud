import { afterAll, beforeAll, describe, expect } from "bun:test";
import { sql } from "@k2b/cloud";
import type { User } from "@k2b/cloud/contracts";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../scripts/fixtures/platform";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { testUuid } from "../integration-test-utils";
import type { BaseCaller } from "./access";
import { grantBaseAccess, revokeBaseAccess } from "./access";
import { testCaller } from "./access.test-fixture";
import { createBase, deleteBase } from "./bases";
import { FILE_CHUNK, readFile, uploadFile } from "./files";
import { createRecord, getRecord, updateRecord } from "./records";
import { addTable, changeFields } from "./tables";

// Files of Grids v2 on rsql: a file larger than one rsql request goes in blocks and comes back byte for byte through
// the record that names it; Write uploads, Read downloads; a download rechecks Read before each block.

const baseTest = testFor("database", "valkey", "rsql");

const person = (id: string, name: string): { user: User; caller: BaseCaller } => {
  const user: User = {
    id,
    uid: `v2-files-${id}`,
    roles: ["user"],
    provider: "local",
    profile: "user",
    givenname: name,
    sn: "Test",
    displayName: `${name} Test`,
    mail: null,
    avatarHash: null,
    accountExpires: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
    ipa: null,
  };
  return {
    user,
    get caller() {
      return { ...testCaller({ actor: { kind: "user", user }, accessSubject: { type: "user", userId: id } }), locale: "de" };
    },
  };
};

const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};

describe("Grids v2 files", () => {
  const created: string[] = [];
  const anna = person(testUuid(), "Anna");
  const ben = person(testUuid(), "Ben");
  const carl = person(testUuid(), "Carl");
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;

  beforeAll(async () => {
    if (!testInfra.database || !testInfra.rsql) return;
    database = await useMigratedDatabase("grids_v2_files");
    clearProcessApplicationId();
    bindProcessApplicationId("grids");
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
    for (const { user } of [anna, ben, carl])
      await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, given_name, sn)
        VALUES (${user.id}::uuid, ${user.uid}, 'local', 'user', ${user.displayName}, ${user.givenname}, ${user.sn})`;
  }, 120_000);

  afterAll(async () => {
    if (!testInfra.database || !testInfra.rsql) return;
    for (const id of created) await deleteBase(id, anna.caller).catch(() => undefined);
    clearProcessApplicationId();
    await database?.drop();
  });

  baseTest("a file larger than one rsql request is stored in blocks and read back through its record", async () => {
    const base = must(await createBase({ name: "Belege" }, anna.caller));
    created.push(base.id);
    const version = must(await addTable(base.id, { version: base.schemaVersion, name: "Belege" }, anna.caller)).schemaVersion;
    must(
      await changeFields(
        base.id,
        "belege",
        {
          version,
          fields: [
            { id: "titel", name: "Titel", type: "text" },
            { id: "scan", name: "Scan", type: "file" },
          ],
        },
        anna.caller,
      ),
    );
    // 2.5 MiB: more than two rsql requests of 1 MiB, also after hex
    const bytes = Uint8Array.from({ length: 2.5 * 1024 * 1024 }, (_, index) => (index * 31 + (index >> 12)) % 256);
    const file = must(
      await uploadFile(
        base.id.toUpperCase(),
        { table: "belege", field: "scan", name: "scan.pdf", type: "application/pdf", body: new Response(bytes).body },
        anna.caller,
      ),
    );
    const record = must(await createRecord(base.id.toUpperCase(), "belege", { titel: "Taxi", scan: file.ref }, anna.caller)).record;
    const grant = must(
      await grantBaseAccess({ baseId: base.id, principal: { type: "user", userId: ben.user.id }, permission: "read", caller: anna.caller }),
    );

    // A reader reads it and cannot store one; a file already stored is not stored again.
    const read = must(await readFile(base.id, { table: "belege", record: String(record.id), field: "scan" }, ben.caller));
    expect([read.name, read.type, read.size]).toEqual(["scan.pdf", "application/pdf", bytes.byteLength]);
    expect(new Uint8Array(await new Response(read.stream()).arrayBuffer())).toEqual(bytes);
    // a reader is refused before a byte of the body is read
    let touched = false;
    // no queue of its own (highWaterMark 0): the stream is pulled only when someone reads it
    const body = new ReadableStream<Uint8Array>(
      {
        pull() {
          touched = true;
        },
      },
      { highWaterMark: 0 },
    );
    const denied = await uploadFile(base.id, { table: "belege", field: "scan", name: "x", type: "", body }, ben.caller);
    expect(touched).toBe(false);
    expect(denied.ok ? 200 : denied.error.status).toBe(403);
    expect(must(await getRecord(base.id, "belege", String(record.id), ben.caller)).record.scan).toBe(file.ref);

    // The upload's claim was redeemed by the record that set the file: another record cannot take its hash.
    const copied = await createRecord(base.id, "belege", { titel: "Kopie", scan: file.ref }, anna.caller);
    expect(copied.ok ? 200 : [copied.error.status, copied.error.code]).toEqual([403, "FILE_UNCLAIMED"]);
    // The record keeps its file when it changes something else.
    must(
      await updateRecord(
        base.id,
        "belege",
        String(record.id),
        { revision: Number(record.revision), values: { titel: "Taxi 2", scan: file.ref } },
        anna.caller,
      ),
    );
    // Without Read the file does not exist for the caller.
    const hidden = await readFile(base.id, { table: "belege", record: String(record.id), field: "scan" }, carl.caller);
    expect(hidden.ok ? 200 : hidden.error.status).toBe(404);

    // A record write sets only a file of its base.
    const foreign = await createRecord(base.id, "belege", { scan: `file:${"0".repeat(64)}:fremd.pdf` }, anna.caller);
    expect(foreign.ok ? 200 : [foreign.error.status, foreign.error.code]).toEqual([400, "FILE_MISSING"]);

    // Larger than the installation takes (grids.max_file_size_mb, 10 by default): refused before the base sees it.
    const large = await uploadFile(
      base.id,
      { table: "belege", field: "scan", name: "gross.bin", type: "", body: new Response(new Uint8Array(10 * 1024 * 1024 + 1)).body },
      anna.caller,
    );
    expect(large.ok ? 200 : [large.error.status, large.error.code]).toEqual([413, "FILE_TOO_LARGE"]);

    const input = { table: "belege", record: String(record.id), field: "scan" };
    const meter = await meterSql();
    try {
      const upload = await meter.during(async () => {
        must(
          await uploadFile(base.id, { ...input, name: "test.pdf", type: "application/pdf", body: new Response(bytes).body }, anna.caller),
        );
      });
      expect(upload).toHaveLength(2);
      const downloaded = await meter.during(async () => {
        const file = must(await readFile(base.id, input, ben.caller));
        expect((await new Response(file.stream()).arrayBuffer()).byteLength).toBe(bytes.length);
      });
      expect(downloaded).toHaveLength(1 + Math.ceil(bytes.length / FILE_CHUNK));
    } finally {
      await meter.close();
    }
    const reader = must(await readFile(base.id, input, ben.caller))
      .stream()
      .getReader();
    const caller = ben.caller;
    if (!("authority" in caller) || caller.authority.accessSubject.type !== "user") throw new Error("Expected a user");
    const pending = readFile(base.id, input, caller);
    caller.authority.accessSubject.userId = anna.user.id;
    const redirected = must(await pending)
      .stream()
      .getReader();
    expect((await reader.read()).done).toBe(false);
    expect((await redirected.read()).done).toBe(false);
    must(await revokeBaseAccess({ baseId: base.id, accessId: grant.id, caller: anna.caller }));
    await expect(reader.read()).rejects.toThrow("File access revoked");
    await expect(redirected.read()).rejects.toThrow("File access revoked");
  });
});
