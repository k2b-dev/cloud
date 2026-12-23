import { afterAll, beforeAll, expect, test } from "bun:test";
import { type ProcessSync, sql, startProcessSync } from "@k2b/cloud";
import { UserSchema } from "@k2b/cloud/contracts";
import { type RequestActor, resolveDisplayNames } from "@k2b/cloud/server";
import { accountIdentities, secrets } from "@k2b/cloud/services";
import { Filegate, FilegateError } from "@k2b/filegate";
import { suiteFor, testInfra } from "../../../scripts/fixtures/test-infra";
import { migrate as migrateAudit } from "../../core/src/migrate/core/audit";
import { migrateGroupLabels } from "../../core/src/migrate/core/group-labels";
import { migratePosix } from "../../core/src/migrate/core/posix";
import type { Configuration } from "../src/contracts";
import { bindings } from "../src/data/bases";
import { withRootLock } from "../src/data/operations";
import { migrate } from "../src/migrate";
import { createFilesService } from "../src/service";
import { connectFilegate } from "../src/service/filegate-facade";
import { testCall } from "./files-call";
import { assertPrivateDatabase, localFilegateToken } from "./private-database";
import { shownKey } from "./shown-key";

// These tests create and remove their own prefix in both roots.
const suite = suiteFor("database", "filegate", "nats");
suite("real Filegate directory lifecycle", () => {
  let processSync: ProcessSync | undefined;
  const prefix = `filesv2-test-${crypto.randomUUID()}`;
  const uid = 31001;
  const gid = 32001;
  let client: Filegate;
  let service: ReturnType<typeof createFilesService>;
  let admin: RequestActor;
  let ipaUser: RequestActor;
  let groupId: string;
  let configuration: Configuration & { token: string; tokenConfigured: boolean; unreadable: boolean };
  const name = (actor: RequestActor) => (actor.kind === "user" ? actor.user.uid : "");
  const id = (actor: RequestActor) => (actor.kind === "user" ? actor.user.id : "");
  const set = async (key: string, value: unknown) => {
    const encrypted = await secrets.encrypt(value);
    await sql`INSERT INTO settings.entries(key,value) VALUES(${key},${encrypted}) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`;
  };
  const createUser = async (username: string, provider: "local" | "ipa", isAdmin = false): Promise<RequestActor> => {
    const [row] = await sql<
      { id: string }[]
    >`INSERT INTO auth.users(uid,provider,profile,is_admin) VALUES(${username},${provider},'user',${isAdmin}) RETURNING id`;
    if (provider === "ipa") await sql`INSERT INTO auth.user_posix VALUES(${row!.id},'ipa',${uid},${gid})`;
    return {
      kind: "user",
      user: UserSchema.parse({
        id: row!.id,
        uid: username,
        provider,
        profile: "user",
        roles: isAdmin ? ["user", "admin"] : ["user"],
        givenname: "Test",
        sn: "",
        displayName: username,
        mail: null,
        avatarHash: null,
        accountExpires: null,
        lastLoginLocal: null,
        memberofGroup: [],
        memberofGroupIds: [],
        manages: [],
        managesGroupIds: [],
        ipa:
          provider === "local"
            ? null
            : {
                uidNumber: uid,
                phone: null,
                employeeType: null,
                mobile: null,
                address: { street: null, postalCode: null, city: null, state: null },
                passwordExpires: null,
                lastLoginIpa: null,
                syncedAt: null,
                sshPublicKeys: [],
                sshFingerprints: [],
              },
      }),
    };
  };
  beforeAll(async () => {
    processSync = await startProcessSync({ application: "filesv2" });
    await assertPrivateDatabase();
    const token = await localFilegateToken();
    client = new Filegate({ baseUrl: testInfra.filegate!, token });
    await sql`CREATE SCHEMA IF NOT EXISTS auth`.simple();
    await sql`CREATE SCHEMA IF NOT EXISTS settings`.simple();
    await sql`CREATE TABLE IF NOT EXISTS auth.users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),uid text,provider text,profile text,status text NOT NULL DEFAULT 'active',is_admin boolean,account_expires timestamptz)`.simple();
    await sql`CREATE TABLE IF NOT EXISTS auth.groups(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),name text,provider text,gid_number integer)`.simple();
    await migrateGroupLabels();
    await migratePosix();
    await sql`CREATE TABLE IF NOT EXISTS auth.user_groups_v2(user_id uuid REFERENCES auth.users(id),group_id uuid REFERENCES auth.groups(id))`.simple();
    await sql`CREATE TABLE IF NOT EXISTS auth.group_groups_v2(parent_group_id uuid,child_group_id uuid)`.simple();
    await sql`CREATE TABLE IF NOT EXISTS auth.ipa_user_effective_groups(user_id uuid,group_name text)`.simple();
    await sql`CREATE TABLE IF NOT EXISTS settings.entries(key text PRIMARY KEY,value text)`.simple();
    await sql`CREATE SCHEMA IF NOT EXISTS auth`.simple();
    await sql`CREATE TABLE IF NOT EXISTS auth.access(id uuid PRIMARY KEY DEFAULT gen_random_uuid())`.simple();
    await migrate();
    await migrateAudit();
    await sql`TRUNCATE filesv2.operations,filesv2.bases,filesv2.maintenance,auth.user_groups_v2,auth.user_posix,auth.users,auth.groups,settings.entries CASCADE`.simple();
    await set(
      "linux.identity_config",
      JSON.stringify({ enabled: true, rangeStart: 200000, rangeEnd: 200100, homeTemplate: "/home/{username}", loginShell: "/bin/bash" }),
    );
    await set("freeipa.enable", true);
    configuration = {
      activityRetentionDays: 365,
      url: testInfra.filegate!,
      token,
      tokenConfigured: true,
      unreadable: false,
      collabora: { url: "", internalUrl: "", wopiOrigin: "", documentFormat: "odf" },
      cloud: {
        enabled: true,
        root: "cloud",
        prefix,
        homes: "home",
        groups: "groups",
        archive: "archive",
        autoCreate: false,
        autoArchive: true,
      },
      freeipa: { autoCreate: false, enabled: true, root: "freeipa", prefix, homes: "home", groups: "groups", archive: "archive" },
    };
    for (const area of ["cloud", "freeipa"] as const) await client.root(area).mkdir(prefix, { ownership: { dirMode: "0755" } });
    admin = await createUser("files-lifecycle-admin", "local", true);
    ipaUser = await createUser("files-lifecycle-user", "ipa");
    const [group] = await sql<
      { id: string }[]
    >`INSERT INTO auth.groups(name,provider,gid_number) VALUES('files-lifecycle-group','ipa',${gid}) RETURNING id`;
    groupId = group!.id;
    // Upstream identity RPC is separately integration-tested by the platform.
    // Filegate, its POSIX filesystem, persistence, and actor checks are real here.
    const identities: typeof accountIdentities = {
      ...accountIdentities,
      async reconcile(actor, input) {
        if (input.provider !== "ipa") return accountIdentities.reconcile(actor, input);
        await accountIdentities.inventory(actor, { kind: "groups", provider: "local" });
        return {
          state: "present",
          identity: { id: null, name: input.name, uidNumber: input.kind === "users" ? uid : null, gidNumber: gid },
          eligible: true,
        };
      },
    };
    service = createFilesService({
      identities,
      displayNames: resolveDisplayNames,
      bindings,
      readConfiguration: async () => configuration,
      resetConfiguration: async () => {},
      writeConfiguration: async (value) => {
        configuration = { ...value, token: value.token || token, tokenConfigured: true, unreadable: false };
      },
      connect: () => connectFilegate(configuration),
      publicOrigin: async () => "http://localhost:3000",
      userById: async (userId) => (ipaUser.kind === "user" && ipaUser.user.id === userId ? ipaUser.user : null),
      transfer: fetch,
    });
  }, 30_000);
  afterAll(async () => {
    await processSync?.stop();
    if (client)
      for (const area of ["cloud", "freeipa"] as const) {
        try {
          await client.root(area).remove(prefix, true);
        } catch (error) {
          if (!(error instanceof FilegateError && error.status === 404)) throw error;
        }
      }
  });

  test("FreeIPA provision, inherited rights, private archive, restore and administrator deletion", async () => {
    const root = client.root("freeipa");
    const home = `${prefix}/home/${name(ipaUser)}`;
    const groupPath = `${prefix}/groups/files-lifecycle-group`;
    await service.provision(testCall(admin), { area: "freeipa", kind: "users", identityId: id(ipaUser) });
    await service.provision(testCall(admin), { area: "freeipa", kind: "groups", identityId: groupId });
    expect(await root.stat(home)).toMatchObject({ uid, gid, mode: "0700", directory: true });
    expect(await root.stat(groupPath)).toMatchObject({ gid, mode: "2770", directory: true });
    expect((await root.getACL(groupPath, "default")).entries).toContainEqual({ tag: "owningGroup", permissions: "rwx" });
    const file = await root.put(`${groupPath}/document.txt`, new Blob(["group document"]));
    expect(file.gid).toBe(gid);
    expect(Number.parseInt(file.mode, 8) & 0o777).toBe(0o660);
    expect(Number.parseInt((await root.mkdir(`${groupPath}/nested`)).mode, 8) & 0o2777).toBe(0o2770);

    const archive = await service.archive(testCall(admin), { area: "freeipa", kind: "groups", name: "files-lifecycle-group" });
    expect(archive.state).toBe("complete");
    const wrapper = archive.path.split("/").slice(0, -1).join("/");
    expect(Number.parseInt((await root.stat(wrapper)).mode, 8) & 0o777).toBe(0o700);
    expect((await root.stat(wrapper)).uid).toBe((await root.stat(prefix)).uid);
    expect(await root.stat(archive.path)).toMatchObject({ gid, mode: "2770" });
    const volume = process.env.FILESV2_TEST_FREEIPA_VOLUME;
    if (volume) {
      const readAsMember = Bun.spawnSync([
        "docker",
        "run",
        "--rm",
        "--user",
        `${uid}:${gid}`,
        "--mount",
        `type=volume,src=${volume},dst=/data,readonly`,
        "--entrypoint",
        "cat",
        "oven/bun:1.4.4-alpine",
        `/data/${archive.path}/document.txt`,
      ]);
      expect(readAsMember.exitCode).not.toBe(0);
      expect(readAsMember.stderr.toString()).toContain("Permission denied");
    }
    const entries = await service.adminList(testCall(admin), { area: "freeipa", archiveId: archive.id, path: "" });
    expect(entries.items.map((item) => item.name)).toContain("document.txt");
    const lease = await service.adminDownload(testCall(admin), { area: "freeipa", archiveId: archive.id, path: "document.txt" });
    expect(await (await fetch(lease.url)).text()).toBe("group document");
    await expect(service.adminList(testCall(ipaUser), { area: "freeipa", archiveId: archive.id, path: "" })).rejects.toThrow();
    await expect(service.restore(testCall(admin), archive.id, { confirmPath: "wrong" })).rejects.toThrow();
    await root.mkdir(groupPath);
    await expect(service.restore(testCall(admin), archive.id, { confirmPath: groupPath })).rejects.toThrow();
    await root.remove(groupPath);
    await service.restore(testCall(admin), archive.id, { confirmPath: groupPath });
    expect(await root.stat(groupPath)).toMatchObject({ gid, mode: "2770" });
    expect(await root.getACL(groupPath, "default")).toEqual(await root.getACL(`${groupPath}/nested`, "default"));

    await root.mkdir(`${home}/trash`);
    await root.put(`${home}/trash/removed.txt`, new Blob(["discarded"]));
    const baseId = `freeipa:users:${id(ipaUser)}`;
    expect((await service.list(testCall(ipaUser), { baseId })).items.some((item) => item.name === "trash")).toBe(false);
    const trash = await service.adminList(testCall(admin), { area: "freeipa", kind: "users", name: name(ipaUser), path: "trash" });
    expect(trash.items[0]?.name).toBe("removed.txt");
    await expect(
      service.adminDelete(testCall(admin), {
        area: "freeipa",
        kind: "users",
        name: name(ipaUser),
        path: "trash/removed.txt",
        locationKey: trash.locationKey,
        confirmPath: "wrong",
      }),
    ).rejects.toThrow();
    await service.adminDelete(testCall(admin), {
      area: "freeipa",
      kind: "users",
      name: name(ipaUser),
      path: "trash/removed.txt",
      locationKey: trash.locationKey,
      confirmPath: `${home}/trash/removed.txt`,
    });
    expect((await service.bases(testCall(ipaUser))).items.find((item) => item.id === baseId)?.status).toBe("existing");
    await service.deleteDirectory(testCall(admin), {
      area: "freeipa",
      kind: "groups",
      name: "files-lifecycle-group",
      locationKey: await shownKey(configuration, "freeipa", groupPath),
      confirmPath: groupPath,
    });
    await expect(root.stat(groupPath)).rejects.toThrow();
    const auditEvents = await sql<
      { action: string; outcome: string }[]
    >`SELECT action,outcome FROM audit.events WHERE actor_user_id=${id(admin)}::uuid`;
    for (const action of ["filesv2.archive", "filesv2.restore", "filesv2.delete"])
      expect(auditEvents).toContainEqual({ action, outcome: "allowed" });
  }, 60_000);

  // Keep both tabs, the shared root/base and all forty files. Bound each group of
  // five contested pairs separately so fixture work cannot overrun one test and
  // leak a still-running uploader into the editor/cleanup tests that follow.
  test.each([0, 5, 10, 15])(
    "two concurrent upload sequences commit five pairs starting at %i into one root and base",
    async (first) => {
      const baseId = `freeipa:users:${id(ipaUser)}`;
      const folder = `concurrent-uploads-${first}`;
      const root = client.root("freeipa");
      const target = `${prefix}/home/${name(ipaUser)}/${folder}`;
      await root.mkdir(target, { ownership: { uid, gid, dirMode: "0700" } });
      const failures: string[] = [];
      const uncommitted = new Set<string>();
      try {
        for (let index = first; index < first + 5; index++) {
          // This per-pair barrier finishes both transfers before starting either commit, so the two
          // commits contend for the root lock the way two tabs do.
          const pair = await Promise.all(
            [0, 1].map(async (tab) => {
              const blob = new Blob([`tab ${tab}, file ${index}`]);
              const upload = await service.upload(testCall(ipaUser), {
                baseId,
                path: `${folder}/tab-${tab}-${index}.txt`,
                size: blob.size,
                onConflict: "error",
                idempotencyKey: crypto.randomUUID(),
              });
              uncommitted.add(upload.id);
              if (!upload.url) throw new Error("Expected an open upload session");
              await client.directSession({ url: upload.url, expires: upload.expires, operations: ["write"] }).put(0, blob);
              return upload;
            }),
          );
          const settled = await Promise.allSettled(
            pair.map((upload) => service.commitUpload(testCall(ipaUser), { baseId, id: upload.id })),
          );
          settled.forEach((result, tab) => {
            if (result.status === "fulfilled") uncommitted.delete(pair[tab]!.id);
            else failures.push(`tab-${tab}-${index}: ${(result.reason as { code?: string }).code ?? String(result.reason)}`);
          });
        }
        expect(failures).toEqual([]);
        expect((await service.list(testCall(ipaUser), { baseId, path: folder })).items).toHaveLength(10);
        for (let index = first; index < first + 5; index++)
          for (const tab of [0, 1])
            expect(await (await root.contentRaw(`${target}/tab-${tab}-${index}.txt`)).text()).toBe(`tab ${tab}, file ${index}`);
      } finally {
        // Best effort, one at a time: Filegate bounds concurrent Unix executions, and the suite removes its prefix anyway.
        for (const uploadId of uncommitted) await service.abortUpload(testCall(ipaUser), { baseId, id: uploadId }).catch(() => undefined);
      }
    },
    60_000,
  );

  test("WOPI and Markdown publish through real Filegate with stale-save protection on unmanaged storage", async () => {
    configuration.collabora = { url: "http://localhost:9980", internalUrl: "", wopiOrigin: "", documentFormat: "odf" };
    const baseId = `freeipa:users:${id(ipaUser)}`;
    const target = `${prefix}/home/${name(ipaUser)}/Conflict.odt`;
    const root = client.root("freeipa");
    await root.put(target, new Blob(["original"]), { ownership: { uid, gid, mode: "0600" } });
    const launch = await service.editor(testCall(ipaUser), { baseId, path: "Conflict.odt", canWrite: true });
    if (launch.kind === "markdown") throw new Error("Expected office editor");
    const fileId = new URL(launch.action).searchParams.get("WOPISrc")!.split("/").at(-1)!;
    const timestamp = (await service.editorFileInfo(launch.token, fileId)).LastModifiedTime;
    const saves = await Promise.allSettled(
      ["writer one", "writer two"].map((value) =>
        service.editorSave(launch.token, fileId, { timestamp, read: async () => new Blob([value]) }),
      ),
    );
    expect(saves.filter((result) => result.status === "fulfilled" && "modified" in result.value)).toHaveLength(1);
    for (const result of saves) {
      if (result.status === "rejected") expect(result.reason).toMatchObject({ code: "operation_busy" });
      else if (!("modified" in result.value)) expect(result.value).toEqual({ conflict: true });
    }
    expect(await service.editorSave(launch.token, fileId, { timestamp, read: async () => new Blob(["stale retry"]) })).toEqual({
      conflict: true,
    });
    const current = await root.stat(target);
    const upload = await service.upload(testCall(ipaUser), {
      baseId,
      path: "Conflict.odt",
      size: 0,
      onConflict: "overwrite",
      idempotencyKey: crypto.randomUUID(),
      expectedRevision: `fs:${current.modified}:${current.size}`,
    });
    await withRootLock("freeipa", async () => {
      await expect(service.commitUpload(testCall(ipaUser), { baseId, id: upload.id })).rejects.toMatchObject({ code: "operation_busy" });
    });
    const saved = await service.editorSave(launch.token, fileId, { timestamp: null, read: async () => new Blob(["confirmed overwrite"]) });
    expect(saved).toHaveProperty("modified");
    await expect(service.commitUpload(testCall(ipaUser), { baseId, id: upload.id })).rejects.toMatchObject({ code: "write_conflict" });
    await service.abortUpload(testCall(ipaUser), { baseId, id: upload.id });
    expect(await (await root.contentRaw(target)).text()).toBe("confirmed overwrite");
    expect((await service.editorFileInfo(launch.token, fileId)).LastModifiedTime).toBe("modified" in saved ? saved.modified : "");
  }, 60_000);

  test("a video streams by range from its Files lease, as a browser plays and seeks it", async () => {
    const baseId = `freeipa:users:${id(ipaUser)}`;
    const video = new Uint8Array(await Bun.file(new URL("../../ui/test/media/portrait-180x320.webm", import.meta.url)).arrayBuffer());
    const total = video.byteLength;
    await client.root("freeipa").put(`${prefix}/home/${name(ipaUser)}/Reel.webm`, new Blob([video], { type: "video/webm" }), {
      ownership: { uid, gid, mode: "0600" },
    });
    const lease = await service.download(testCall(ipaUser), { baseId, path: "Reel.webm" });
    const origin = "http://localhost:3000";
    const get = (range?: string) =>
      fetch(lease.url, { headers: { Origin: origin, ...(range ? { Range: range } : {}) }, redirect: "error" });

    // One lease serves every request of a playback: the first open range, a seek, and the tail a player reads first.
    const first = await get("bytes=0-");
    expect(first.status).toBe(206);
    expect(first.headers.get("content-range")).toBe(`bytes 0-${total - 1}/${total}`);
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(video);
    const seek = await get("bytes=1000-1999");
    expect(seek.status).toBe(206);
    expect(seek.headers.get("content-range")).toBe(`bytes 1000-1999/${total}`);
    expect(seek.headers.get("content-length")).toBe("1000");
    expect(new Uint8Array(await seek.arrayBuffer())).toEqual(video.subarray(1000, 2000));
    const tail = await get("bytes=-100");
    expect(tail.status).toBe(206);
    expect(new Uint8Array(await tail.arrayBuffer())).toEqual(video.subarray(total - 100));
    // A browser on Cloud's origin may read the range headers it needs to play from another origin.
    expect(seek.headers.get("access-control-allow-origin")).toBe(origin);
    expect(seek.headers.get("access-control-expose-headers")?.toLowerCase()).toContain("content-range");
    const whole = await get();
    expect(whole.status).toBe(200);
    expect(whole.headers.get("accept-ranges")).toBe("bytes");
    expect((await whole.arrayBuffer()).byteLength).toBe(total);
  }, 30_000);

  test("search finds typos and folder names, ranks, highlights, filters and counts without the trash on Filegate 7.1", async () => {
    const root = client.root("cloud");
    const user = await createUser("files-search-local", "local");
    configuration.cloud.autoCreate = true;
    const base = (await service.bases(testCall(user))).items.find((item) => item.area === "cloud" && item.kind === "users")!;
    expect(base.status).toBe("existing");
    const home = `${prefix}/home/${name(user)}`;
    const files: [string, number][] = [
      ["Rechnungen/2026/Rechnung-2026-031.pdf", 300],
      ["Kunden/Bäckerei/Rechnung Oktober.pdf", 50],
      ["Buchhaltung/Rechnungseingang.xlsx", 20],
      ["Notizen/einkauf.txt", 10],
      ["trash/Alte Rechnung.pdf", 40],
    ];
    for (const [path, size] of files) {
      const parent = path.split("/").slice(0, -1).join("/");
      for (const folder of parent.split("/").map((_, index, parts) => parts.slice(0, index + 1).join("/")))
        await root.mkdir(`${home}/${folder}`).catch((error) => {
          if (!(error instanceof FilegateError && error.status === 409)) throw error;
        });
      await root.put(`${home}/${path}`, new Blob(["x".repeat(size)]));
    }
    const search = (input: Parameters<typeof service.search>[1] extends infer T ? Omit<T, "baseId"> : never) =>
      service.search(testCall(user), { baseId: base.id, ...input });

    // Defaults: typos, folder names and relevance; the shortest exact name comes first and the trash never shows.
    const found = await search({ q: "rechnung" });
    const paths = found.items.map((item) => item.path);
    expect(paths).toContain("Rechnungen");
    expect(paths).toContain("Kunden/Bäckerei/Rechnung Oktober.pdf");
    expect(paths.some((path) => path.startsWith("trash/"))).toBe(false);
    expect(found.items[0]?.name).toBe("Rechnungen");
    // The total counts the hits Files shows, without the one in the trash.
    expect(found.total).toBe(found.items.length);
    const hit = found.items.find((item) => item.path === "Kunden/Bäckerei/Rechnung Oktober.pdf")!;
    const marked = hit.highlight.map(([start, end]) => Array.from(hit.path).slice(start, end).join(""));
    expect(marked.map((part) => part.toLowerCase())).toContain("rechnung");

    // A missing letter still finds the invoices; exact matching does not.
    expect((await search({ q: "rechnug" })).items.map((item) => item.path)).toContain("Kunden/Bäckerei/Rechnung Oktober.pdf");
    expect((await search({ q: "rechnug", match: "exact" })).items).toEqual([]);
    // Folder words find the file below them; name matching alone does not.
    expect((await search({ q: "kunden oktober" })).items.map((item) => item.path)).toEqual(["Kunden/Bäckerei/Rechnung Oktober.pdf"]);
    expect((await search({ q: "kunden oktober", in: "name" })).items).toEqual([]);

    // Filters narrow before ranking, also without a query.
    expect((await search({ q: "rechnung", ext: "pdf" })).items.map((item) => item.name).sort()).toEqual([
      "Rechnung Oktober.pdf",
      "Rechnung-2026-031.pdf",
    ]);
    expect((await search({ q: "rechnung", minSize: 100 })).items.map((item) => item.name)).toEqual(["Rechnung-2026-031.pdf"]);
    expect((await search({ q: "rechnung", modifiedAfter: "2999-01-01T00:00:00Z" })).items).toEqual([]);
    const sheets = await search({ q: "", ext: "xlsx" });
    expect(sheets.items.map((item) => item.path)).toEqual(["Buchhaltung/Rechnungseingang.xlsx"]);
    expect(sheets.items[0]?.highlight).toEqual([]);
    await expect(search({ q: "" })).rejects.toMatchObject({ code: "invalid_input" });
    // A word that could match the trash folder's own name gets no total, so a count never reveals a hidden entry.
    const trashWord = await search({ q: "trash", ext: "pdf" });
    expect(trashWord.items).toEqual([]);
    expect(trashWord.total).toBeNull();
    // One entry type alone is a search too: every folder below, without the trash.
    const folders = (await search({ q: "", type: "directories" })).items.map((item) => item.path);
    expect(folders).toContain("Kunden/Bäckerei");
    expect(folders.some((path) => path.startsWith("trash"))).toBe(false);
  }, 60_000);

  test("automatic Cloud creation and archival preserve daemon ownership and suppress reprovisioning", async () => {
    const root = client.root("cloud");
    const user = await createUser("files-lifecycle-local", "local");
    configuration.cloud.autoCreate = true;
    const base = (await service.bases(testCall(user))).items.find((item) => item.area === "cloud" && item.kind === "users")!;
    expect(base.status).toBe("existing");
    const daemon = await root.stat(prefix);
    expect(await root.stat(`${prefix}/home/${name(user)}`)).toMatchObject({ uid: daemon.uid, gid: daemon.gid });
    await sql`DELETE FROM auth.users WHERE id=${id(user)}::uuid`;
    expect((await service.maintain()).archived).toBe(1);
    const archives = await service.archives(testCall(admin), { area: "cloud", q: name(user) });
    expect(archives.items).toHaveLength(1);
    expect(archives.items[0]?.state).toBe("archived");
    const replacement = await createUser(name(user), "local");
    expect((await service.bases(testCall(replacement))).items[0]?.status).toBe("conflict");
    await expect(
      service.restore(testCall(admin), archives.items[0]!.id, { confirmPath: `${prefix}/home/${name(user)}` }),
    ).rejects.toThrow();
  }, 30_000);
});
