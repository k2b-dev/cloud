import { afterAll, beforeAll, expect, mock, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { sql } from "@k2b/cloud";
import type { User } from "@k2b/cloud/contracts";
import { oauthTokens, SETTINGS_MAP } from "@k2b/cloud/services";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import { installFirstPartyModules } from "../../../cli/test/fixtures/first-party";
import { useMailObjectStore } from "../test/fixtures/mail-object-store";
import api from "./api";
import { app } from "./config";
import { loadMailWriteBucket, storedBucket } from "./service/blob-objects";
import { storeReadableBlob } from "./service/message-blobs";

/**
 * The first steps of "Move Mail files to object storage" with the real `cld` command and the real Mail API. `cld` first
 * reads which settings Mail has from Core; only that answer is stood in for.
 */
suiteFor(
  "s3",
  "database",
  "nats",
  "valkey",
)("cld chooses the storage for Mail files", () => {
  useMailObjectStore();
  setDefaultTimeout(60_000);
  const cliEntry = new URL("../../../cli/src/index.ts", import.meta.url).pathname;
  const suffix = crypto.randomUUID().slice(0, 8);
  const other = storedBucket(crypto.randomUUID());
  const absent = crypto.randomUUID();
  const removed = crypto.randomUUID();
  const users: Record<string, User> = {};
  let cliHome = "";
  let serverUrl = "";
  let stop = () => {};

  const createUser = async (name: string, admin: boolean): Promise<User> => {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${`${name}-${suffix}`}, 'local', 'user', ${name}, ${admin}) RETURNING id
    `;
    return {
      id: row!.id,
      uid: `${name}-${suffix}`,
      roles: admin ? ["admin", "user"] : ["user"],
      provider: "local",
      profile: "user",
      givenname: name,
      sn: "Storage",
      displayName: name,
      mail: `${name}@example.test`,
      avatarHash: null,
      ipa: null,
      accountExpires: null,
      lastLoginLocal: null,
      memberofGroup: [],
      memberofGroupIds: [],
      manages: [],
      managesGroupIds: [],
    };
  };

  /** Each token is one `cld` profile. */
  const profiles = {
    operator: { user: "operator", scopes: ["read", "write", "admin"] },
    "read-only": { user: "operator", scopes: ["read"] },
    member: { user: "member", scopes: ["read", "write"] },
  };

  const cld = async (args: string[], options: { token?: keyof typeof profiles; locale?: string } = {}) => {
    const proc = Bun.spawn({
      cmd: [process.execPath, "run", cliEntry, "--server", serverUrl, "--token", options.token ?? "operator", ...args],
      cwd: cliHome,
      env: { ...process.env, CLD_LOCALE: options.locale ?? "en", HOME: cliHome, XDG_CONFIG_HOME: cliHome },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [exitCode, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    return { exitCode, stdout, stderr };
  };
  const choose = (value: unknown, options: Parameters<typeof cld>[1] & { extra?: string[] } = {}) =>
    cld(
      [
        "--json",
        "admin",
        "settings",
        "set",
        "mail.storage_bucket",
        "--app",
        "mail",
        "--value",
        JSON.stringify(value),
        "--yes",
        ...(options.extra ?? []),
      ],
      options,
    );
  const storage = async (operation: "objects" | "check") => {
    const result = await cld(["--json", "mail", "admin", "storage", operation]);
    if (result.exitCode !== 0) throw new Error(`cld mail admin storage ${operation} failed: ${result.stderr}`);
    return JSON.parse(result.stdout) as {
      bucket: string;
      activeBucket: string | null;
      supported: boolean;
      databaseOnly: number;
      both: number;
      objectsOnly: number;
    };
  };
  const refused = async (result: ReturnType<typeof cld>, message: string) => {
    const { exitCode, stderr } = await result;
    expect(exitCode).not.toBe(0);
    expect((JSON.parse(stderr) as { error: { message: string } }).error.message).toBe(message);
  };

  beforeAll(async () => {
    users.operator = await createUser("operator", true);
    users.member = await createUser("member", false);
    spyOn(oauthTokens, "verifyAccessToken").mockImplementation(async (token) => {
      const profile = profiles[token as keyof typeof profiles];
      return { kind: "user", payload: {}, user: users[profile.user]!, scopes: profile.scopes };
    });
    // The default access with buckets of their own: the test store, one that the store does not have, and one removed.
    await sql`INSERT INTO platform.storage_buckets (id, name, inherit_access, bucket, removed_at) VALUES
      (${other}::uuid, ${`Archive ${suffix}`}, true, ${process.env.CLOUD_TEST_S3_BUCKET!}, NULL),
      (${absent}::uuid, ${`Absent ${suffix}`}, true, ${`absent-${suffix}-test`}, NULL),
      (${removed}::uuid, ${`Removed ${suffix}`}, true, ${process.env.CLOUD_TEST_S3_BUCKET!}, now())`;

    const catalog = {
      settings: app.meta.settingKeys!.map((key) => ({
        key,
        kind: SETTINGS_MAP.get(key)!.kind,
        group: "mail",
        stored: "none",
        storedValuePresent: false,
        envBacked: false,
      })),
    };
    const server = Bun.serve({
      port: 0,
      fetch: (request) => {
        const url = new URL(request.url);
        if (url.pathname === "/api/me") return Response.json({ id: users.operator!.id });
        if (url.pathname === "/api/admin/core/settings/env/catalog") return Response.json(catalog);
        if (!url.pathname.startsWith("/api/mail")) return new Response("not found", { status: 404 });
        url.pathname = url.pathname.slice("/api/mail".length);
        return api.fetch(new Request(url, request));
      },
    });
    serverUrl = `http://127.0.0.1:${server.port}`;
    stop = () => server.stop(true);
    cliHome = await mkdtemp(join(tmpdir(), "cld-mail-storage-"));
    await installFirstPartyModules(cliHome, ["admin", "mail"]);
  });

  afterAll(async () => {
    stop();
    mock.restore();
    if (cliHome) await rm(cliHome, { recursive: true, force: true });
  });

  test("an administrator sets the bucket, reads it back and checks it, and nothing else happens", async () => {
    await storeReadableBlob(Readable.from([Buffer.from("A file from before the change")]));

    const saved = await choose(other);
    expect(saved.stderr).toBe("");
    expect(JSON.parse(saved.stdout)).toEqual({ saved: true });
    const unchanged = { activeBucket: null, databaseOnly: 1, both: 0, objectsOnly: 0 };
    expect(await storage("objects")).toMatchObject({ bucket: other, ...unchanged });
    expect(await storage("check")).toMatchObject({ bucket: other, supported: true, ...unchanged });

    const audit = await sql<{ actor_user_id: string; outcome: string }[]>`
      SELECT actor_user_id, outcome FROM audit.events WHERE action = 'settings.update' AND target_id = 'mail.storage_bucket'
    `;
    expect([...audit]).toEqual([{ actor_user_id: users.operator!.id, outcome: "allowed" }]);

    // The check works on the chosen bucket: it fails on one that the object store does not have.
    expect((await choose(absent)).exitCode).toBe(0);
    expect((await cld(["--json", "mail", "admin", "storage", "check"])).exitCode).not.toBe(0);

    // Spaces and capitals are the same ID, as for every storage bucket setting.
    expect((await choose(" Default ")).exitCode).toBe(0);
    expect((await storage("check")).bucket).toBe("default");
  });

  test("a value that names no connected bucket is refused with one sentence, and the old value stays", async () => {
    expect((await choose(other)).exitCode).toBe(0);
    const unknown = "No storage bucket has this ID, so give “default” or the ID of a connected storage bucket.";
    await refused(choose(crypto.randomUUID()), unknown);
    await refused(choose(`Archive ${suffix}`), unknown);
    await refused(
      choose(removed),
      "This storage bucket is disconnected, so reconnect it in Administration > Storage or choose another one.",
    );
    await refused(choose("  "), "The value is empty, so give “default” or the ID of a connected storage bucket.");
    for (const value of [42, null, [other]])
      await refused(choose(value), "The value must be text: “default” or the ID of a connected storage bucket.");
    await refused(
      choose(removed, { locale: "de" }),
      "Dieser Speicher-Bucket ist getrennt, verbinde ihn also unter Administration > Speicher neu oder wähle einen anderen.",
    );
    expect((await storage("objects")).bucket).toBe(other);
  });

  test("another person and a profile without the write scope cannot change it", async () => {
    expect((await choose(other)).exitCode).toBe(0);
    for (const token of ["member", "read-only"] as const) {
      expect((await choose("default", { token })).exitCode).not.toBe(0);
      // Ask the API that stores the value too: with a running Core, `cld` stops a member already at the catalog.
      const response = await fetch(`${serverUrl}/api/mail/admin/settings/mail.storage_bucket`, {
        method: "PUT",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ value: "default" }),
      });
      expect(response.status).toBe(403);
    }
    expect((await storage("objects")).bucket).toBe(other);
  });

  test("a stored value that cannot be read is replaced only on request", async () => {
    expect((await choose(other)).exitCode).toBe(0);
    await sql`UPDATE settings.entries SET value = 'written with another secret' WHERE key = 'mail.storage_bucket'`;
    expect((await choose("default")).exitCode).not.toBe(0);
    expect((await choose("default", { extra: ["--replace-unreadable"] })).exitCode).toBe(0);
    expect((await storage("objects")).bucket).toBe("default");
  });

  test("after activation another choice changes nothing about where Mail writes", async () => {
    expect((await choose(other)).exitCode).toBe(0);
    const activated = await cld(["--json", "mail", "admin", "storage", "activate", "--bucket", other, "--yes"]);
    expect(activated.stderr).toBe("");

    expect((await choose("default")).exitCode).toBe(0);
    expect(await storage("check")).toMatchObject({ bucket: "default", activeBucket: other, databaseOnly: 1, objectsOnly: 0 });
    expect((await cld(["mail", "admin", "storage", "activate", "--bucket", "default", "--yes"])).exitCode).not.toBe(0);
    // A restarted Mail process loads the bucket that activation recorded.
    expect(await loadMailWriteBucket()).toBe(other);
    const next = await storeReadableBlob(Readable.from([Buffer.from("A file from after the change")]));
    expect(next.object?.bucket).toBe(other);
  });
});
