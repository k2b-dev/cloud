import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import { type PermissionLevel, serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { withAdminOAuth } from "../../../../../scripts/fixtures/admin-oauth";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import type { ActivityPage } from "../src/activity-contracts";
import type { SavedTree } from "../src/cli-tree-get";
import { filesService as service } from "../src/service";
import { contentHash, fillStore, listedTree, localTree, type SavedCloud, savedCloud, sorted } from "./storage-save-fixture";

const MIB = 1024 * 1024;
/** One transparent pixel, enough for a preview. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

suiteFor(
  "database",
  "nats",
  "valkey",
  "s3",
)("saving a whole storage to a folder", () => {
  let cloud: SavedCloud;
  let folders = 0;
  const newFolder = (name: string) => join(cloud.directory, `${++folders}-${name}`);
  const get = (source: string, folder: string, ...flags: string[]) =>
    cloud.cld(["admin", "files", "get", source, folder, "--recursive", ...flags]);
  const provision = (kind: "users" | "groups", identityId: string) => service.provision(cloud.call(), { area: "cloud", kind, identityId });
  const place = (kind: "users" | "groups", name: string) => `${cloud.prefix}/${kind}/${name}`;
  /** A machine account with a storage of its own, which always lies on the file server. */
  async function machine(name: string) {
    const account = await serviceAccounts.createStandalone({ name, kind: "standalone", createdBy: cloud.admin.user.id });
    if (!account.ok) throw new Error(account.error.code);
    const storage = await service.createMachineStorage(cloud.call(), { ownerId: account.data.id, area: "cloud" });
    return { id: account.data.id, storageId: storage.id, baseId: storage.baseId, place: place("users", `machine-${account.data.id}`) };
  }
  async function machineKey(serviceAccountId: string, scopes: string[]) {
    const created = await serviceAccountCredentials.createStandaloneApiToken({
      serviceAccountId,
      actor: cloud.admin.user,
      name: "Fixture",
      scopes,
    });
    if (!created.ok) throw new Error(created.error.message);
    return created.data.token;
  }
  const send = (token: string | null, method: string, path: string, body?: unknown) =>
    fetch(`${cloud.server.url.origin}/api/filesv2${path}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  useTestSettings({
    "storage.endpoint": process.env.CLOUD_TEST_S3_ENDPOINT,
    "storage.region": process.env.CLOUD_TEST_S3_REGION,
    "storage.bucket": process.env.CLOUD_TEST_S3_BUCKET,
    "storage.access_key_id": process.env.CLOUD_TEST_S3_ACCESS_KEY_ID,
    "storage.secret_access_key": process.env.CLOUD_TEST_S3_SECRET_ACCESS_KEY,
    "storage.max_object_bytes": 256 * MIB,
    "security.rate_limit_per_second": 10_000,
  });
  beforeAll(async () => {
    const [clock] = await sql<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    setSystemTime(clock!.now);
    cloud = await savedCloud();
  }, 60_000);
  afterAll(async () => {
    await cloud?.stop();
    setSystemTime();
  }, 30_000);

  const downloads = async () => {
    const rows = await sql<{ actor: string; count: number }[]>`
      SELECT actor_user_id AS actor, count(*)::int AS count FROM filesv2.activity
      WHERE action='admin.read' AND state='done' AND detail->>'operation'='download' GROUP BY 1`;
    expect(rows.every((row) => row.actor === cloud.admin.user.id)).toBe(true);
    return rows[0]?.count ?? 0;
  };

  test("a storage with 1,000 small files and one of more than 100 MiB comes back byte for byte from the file server", async () => {
    const person = await cloud.person("alice");
    await provision("users", person.user.id);
    const large = Uint8Array.from({ length: 101 * MIB }, (_, index) => (index * 31 + (index >>> 16)) % 251);
    const tree = await fillStore(cloud.stores.filegate, place("users", "alice"), {
      "Müller & Söhne/Überblick 2026 🚀.txt": "Grüße\n",
      "zerlegt/u\u0308ber.txt": "zerlegt",
      "list.jsonl": "eine Datei der Ablage mit dem Namen der Liste",
      "leer.txt": "",
      "Leerer Ordner": null,
      "archiv/groß.bin": large,
      ...Object.fromEntries(
        Array.from({ length: 1_000 }, (_, index) => [`Viele kleine/${String(index).padStart(4, "0")}.txt`, `Zeile ${index}\n`]),
      ),
    });
    const folder = newFolder("alice");
    const before = await downloads();
    const saved = await get("cloud/users/alice:/", folder);
    expect(saved).toMatchObject({ exitCode: 0 });
    expect(saved.stdout.trimEnd().split("\n").at(-1)).toBe("The save is complete.");
    expect(sorted(await localTree(join(folder, "files")))).toEqual(sorted(tree));
    const listed = await listedTree(folder);
    expect(listed.missing).toEqual([]);
    expect(sorted(listed.tree)).toEqual(sorted(tree));
    expect((await readdir(folder)).sort()).toEqual(["files", "list.jsonl"]);
    // One request for each file, and each of them stands in the history with the administrator.
    expect((await downloads()) - before).toBe(1_005);
    // Every save says what the file server never lists, on the screen and in the folder.
    expect(saved.stdout).toContain("Never saved and never named, because the file server does not list them: symbolic links,");
    const [header] = (await readFile(join(folder, "list.jsonl"), "utf8")).split("\n", 1);
    expect(JSON.parse(header!).neverListed).toContain("symbolic links");
    // The dates are the ones of the file server.
    for (const path of ["leer.txt", "Leerer Ordner", "Viele kleine/0007.txt"]) {
      const { modified } = await cloud.stores.filegate.stat(`${place("users", "alice")}/${path}`);
      expect((await stat(join(folder, "files", path))).mtime.getTime()).toBe(new Date(modified).getTime());
    }
  }, 60_000);

  test("an interrupted save goes on, also inside a large file, and ends with the list of one that ran through", async () => {
    const team = await cloud.group("team", []);
    await cloud.newStorage("s3");
    await provision("groups", team.id);
    await cloud.newStorage("filegate");
    const large = Uint8Array.from({ length: 9 * MIB }, (_, index) => (index * 7) % 253);
    const tree = await fillStore(cloud.stores.s3, place("groups", "team"), {
      "a/Protokoll März.md": "# März 🚀",
      "b/groß.bin": large,
      "c/leer.txt": "",
      "d/Leerer Ordner": null,
      ...Object.fromEntries(Array.from({ length: 60 }, (_, index) => [`e/${index}.txt`, `${index}`])),
    });
    const source = "cloud/groups/team:/";
    const folder = newFolder("team");
    const stopped = cloud.start(["admin", "files", "get", source, folder, "--recursive"]);
    const partial = await cloud.intercepting(
      async (request, url) => {
        if (url.pathname === "/held") {
          const body = new ReadableStream<Uint8Array>({
            start: (controller) => controller.enqueue(large.subarray(0, 4 * MIB)),
            // The command took the first part, so it is inside the file now.
            pull: () => void stopped.child.kill("SIGINT"),
          });
          return new Response(body, { headers: { "content-length": String(large.length) } });
        }
        if (url.pathname !== "/api/filesv2/admin/download" || !(await request.clone().text()).includes("groß.bin")) return undefined;
        return Response.json({ url: `${cloud.server.url.origin}/held`, method: "GET", expires: "2099-01-01T00:00:00Z" });
      },
      () => stopped.finished,
    );
    expect(partial.exitCode).toBe(1);
    expect(partial.stderr).toContain("The save was stopped before the end. It is incomplete. Run the same command again to continue.");
    expect(await readdir(folder)).not.toContain("list.jsonl");

    expect(await get(source, folder)).toMatchObject({ exitCode: 0 });
    expect(sorted(await localTree(join(folder, "files")))).toEqual(sorted(tree));
    const whole = newFolder("team-whole");
    expect(await get(source, whole)).toMatchObject({ exitCode: 0 });
    expect(await readFile(join(folder, "list.jsonl"), "utf8")).toBe(await readFile(join(whole, "list.jsonl"), "utf8"));
    // What is complete is not loaded again.
    cloud.requests.length = 0;
    const again: SavedTree = JSON.parse((await get(source, folder, "--json")).stdout);
    expect(again).toMatchObject({ files: 63, folders: 6, kept: 63, problems: [] });
    expect(new Set(cloud.requests)).toEqual(new Set(["GET /api/filesv2/admin/entries"]));
  }, 60_000);

  test("a machine account and an archive are saved too, the inventory names both, and the history names who did it", async () => {
    const scanner = await machine("Scanner");
    const tree = await fillStore(cloud.stores.filegate, scanner.place, { "Eingang/Rechnung Nr. 1.txt": "Rechnung", "Eingang/Neu": null });
    const listed = JSON.parse((await cloud.cld(["admin", "inventory", "--kind", "machines", "--json"])).stdout);
    const address = `cloud/machines/${scanner.id}`;
    expect(listed).toMatchObject({ items: [{ address, name: "Scanner", state: "active", baseId: scanner.baseId }], next: null });
    const table = await cloud.cld(["admin", "inventory", "--kind", "machines"], { locale: "de" });
    expect(table.stdout).toContain(address);
    expect(table.stdout).toContain("Adresse");
    const folder = newFolder("scanner");
    expect(await get(`${address}:/`, folder)).toMatchObject({ exitCode: 0 });
    expect(sorted(await localTree(join(folder, "files")))).toEqual(sorted(tree));
    const response = await send(cloud.adminKey, "GET", `/activity?baseId=${encodeURIComponent(scanner.baseId)}`);
    const page: ActivityPage = await response.json();
    const downloads = page.items.filter((item) => item.before.visibility === "full" && item.before.path?.endsWith(".txt"));
    expect(downloads).toMatchObject([
      {
        action: "admin.read",
        state: "done",
        actor: { userId: cloud.admin.user.id },
        before: { path: `${scanner.place}/Eingang/Rechnung Nr. 1.txt` },
      },
    ]);

    const former = await cloud.person("former");
    await provision("users", former.user.id);
    const old = await fillStore(cloud.stores.filegate, place("users", "former"), { "alt.txt": "alt", "x/y.txt": "y" });
    const archived = await service.archive(cloud.call(), { area: "cloud", kind: "users", name: "former" });
    expect(archived.state).toBe("complete");
    const archives = JSON.parse((await cloud.cld(["admin", "archives", "list", "--json"])).stdout);
    const copy = newFolder("archive");
    expect(await get(`cloud/archive/${archives.items.find((item: { name: string }) => item.name === "former").id}:/`, copy)).toMatchObject({
      exitCode: 0,
    });
    expect(sorted(await localTree(join(copy, "files")))).toEqual(sorted(old));
  }, 60_000);

  test("what cannot be read is named last, and the command ends with an error in every form of output", async () => {
    const person = await cloud.person("carla");
    await provision("users", person.user.id);
    await fillStore(cloud.stores.filegate, place("users", "carla"), {
      "1.txt": "eins",
      "2.txt": "zwei",
      "trash/alt.txt": "alt",
      "x/3.txt": "drei",
    });
    const damaged = (during: () => ReturnType<typeof get>) =>
      cloud.intercepting(
        async (request, url) =>
          url.pathname === "/api/filesv2/admin/download" && (await request.clone().text()).includes("2.txt")
            ? Response.json({ message: "The file is damaged.", code: "damaged" }, { status: 409 })
            : undefined,
        during,
      );
    const folder = newFolder("carla");
    const text = await damaged(() => get("cloud/users/carla:/", folder));
    expect(text.exitCode).toBe(1);
    expect(text.stderr).toContain("Not as in the storage (1):\n  2.txt: The file is damaged.\n");
    expect(text.stderr.trimEnd().split("\n").at(-1)).toContain("The save is incomplete. Entries that are not as in the storage: 1.");
    expect(text.stdout).toContain("The trash of this storage is not part of the save.");
    expect(text.stdout).not.toContain("The save is complete.");
    const json = await damaged(() => get("cloud/users/carla:/", folder, "--json"));
    expect(json.exitCode).toBe(1);
    const expected = { files: 2, folders: 1, kept: 2, trashLeftOut: true, problems: [{ path: "2.txt", reason: "The file is damaged." }] };
    expect(JSON.parse(json.stdout)).toMatchObject(expected);
    const german = await damaged(() => cloud.cld(["admin", "files", "get", "cloud/users/carla:/", folder, "-r"], { locale: "de" }));
    expect(german.stderr).toContain("Die Sicherung ist unvollständig. Einträge, die nicht wie in der Ablage sind: 1.");
    expect((await listedTree(folder)).missing).toEqual(["2.txt"]);
    expect(await get("cloud/users/carla:/", folder)).toMatchObject({ exitCode: 0 });
  }, 60_000);

  test("only an administrator reads, asked anew for each request, and machine storage opens for nothing else", async () => {
    const owner = await machine("Owner");
    await fillStore(cloud.stores.filegate, owner.place, { "geheim.txt": "geheim", "Ordner/x.txt": "x", "bild.png": PNG });
    const member = await cloud.person("member");
    const outsider = await cloud.person("outsider");
    const shared = await cloud.group("shared", [member]);
    await provision("groups", shared.id);
    await fillStore(cloud.stores.filegate, place("groups", "shared"), { "geheim.txt": "geheim" });
    const grant = (
      principal: { type: "user"; userId: string } | { type: "service_account"; serviceAccountId: string },
      permission: Exclude<PermissionLevel, "none">,
    ) => service.grantStorage(cloud.call(), owner.storageId, { principal, path: "", permission });
    await grant({ type: "user", userId: member.user.id }, "admin");
    await grant({ type: "service_account", serviceAccountId: owner.id }, "admin");

    const storages = {
      machine: { area: "cloud", kind: "users", name: `machine-${owner.id}` },
      group: { area: "cloud", kind: "groups", name: "shared" },
    } as const;
    /** The two requests of a save, for both storages. */
    const reads = async (token: string | null) => {
      const statuses: number[] = [];
      for (const locator of Object.values(storages)) {
        statuses.push((await send(token, "GET", `/admin/entries?${new URLSearchParams({ ...locator, path: "" })}`)).status);
        statuses.push((await send(token, "POST", "/admin/download", { ...locator, path: "geheim.txt" })).status);
      }
      return statuses;
    };
    const all = (status: number) => [status, status, status, status];
    const recorded = async () =>
      (await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM filesv2.activity WHERE action='admin.read'`)[0]!.count;
    const before = await recorded();

    // Whoever may write to a storage, or owns it, still does not read it this way.
    const memberKey = await cloud.key(member, ["admin"]);
    const ownerKey = await machineKey(owner.id, ["admin"]);
    const visible = `/bases/${encodeURIComponent(owner.baseId)}/entries`;
    expect((await send(memberKey, "GET", visible)).status).toBe(200);
    expect((await send(ownerKey, "GET", visible)).status).toBe(200);
    expect(await reads(await cloud.key(outsider, ["admin"]))).toEqual(all(403));
    expect(await reads(memberKey)).toEqual(all(403));
    expect(await reads(ownerKey)).toEqual(all(403));
    expect(await reads(await machineKey((await machine("Other")).id, ["admin"]))).toEqual(all(403));
    // A key of an administrator that is meant for another application fetches no file.
    const foreignKey = await cloud.key(cloud.admin, ["mail:admin"]);
    for (const locator of Object.values(storages))
      expect((await send(foreignKey, "POST", "/admin/download", { ...locator, path: "geheim.txt" })).status).toBe(403);
    expect(await reads("unknown")).toEqual(all(401));
    expect(await reads(null)).toEqual(all(401));
    await withAdminOAuth(async ({ oauthHeaders }) => {
      const token = async (scope: string) => (await oauthHeaders(scope)).authorization!.slice("Bearer ".length);
      expect(await reads(await token("openid"))).toEqual(all(403));
    });
    const [clock] = await sql<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    setSystemTime(clock!.now);
    // A refused request leaves no trace of a read.
    expect(await recorded()).toBe(before);

    // The role ends between two requests of the same key.
    const second = await cloud.person("second-admin", true);
    const secondKey = await cloud.key(second, ["read"]);
    expect(await reads(secondKey)).toEqual(all(200));
    await sql`UPDATE auth.users SET admin=false WHERE id=${second.user.id}::uuid`;
    expect(await reads(secondKey)).toEqual(all(403));
    const run = newFolder("second");
    const third = await cloud.person("third-admin", true);
    const thirdKey = await cloud.key(third, ["read"]);
    const interrupted = await cloud.intercepting(
      async (_request, url) => {
        // The page was read as administrator; the files are asked for as an ordinary person.
        if (url.pathname === "/api/filesv2/admin/download") await sql`UPDATE auth.users SET admin=false WHERE id=${third.user.id}::uuid`;
        return undefined;
      },
      () => cloud.cld(["admin", "files", "get", `cloud/machines/${owner.id}:/`, run, "-r"], { token: thirdKey }),
    );
    expect(interrupted.exitCode).toBe(1);
    expect(interrupted.stderr).toContain("It is incomplete.");
    expect(sorted(await localTree(join(run, "files"))).filter(([, hash]) => hash !== null)).toEqual([]);

    // Nothing else opened: the administration changes nothing in machine storage, and offers it to nobody.
    const machinePath = owner.place;
    const { locationKey } = await service.adminList(cloud.call(), { ...storages.machine, path: "" });
    const key = { ...storages.machine, locationKey };
    const refusedAs = async (method: string, path: string, body: unknown) => {
      const response = await send(cloud.adminKey, method, path, body);
      return [response.status, (await response.json()).code];
    };
    const owned = [409, "machine_storage_owned"];
    const file = { ...key, path: "geheim.txt", confirmPath: `${machinePath}/geheim.txt` };
    expect(await refusedAs("DELETE", "/admin/entries", file)).toEqual(owned);
    expect(await refusedAs("DELETE", "/admin/versions", { ...file, id: "1" })).toEqual(owned);
    expect(await refusedAs("POST", "/admin/directories/archive", key)).toEqual(owned);
    expect(await refusedAs("POST", "/admin/directories/retire", key)).toEqual(owned);
    expect(await refusedAs("POST", "/admin/directories/delete", { ...key, confirmPath: machinePath })).toEqual(owned);
    // As a person the administrator has no more than before. The person with a grant sends the same requests afterwards,
    // so none of them was refused for its form.
    const base = `/bases/${encodeURIComponent(owner.baseId)}`;
    const { revision } = await cloud.stores.filegate.stat(`${machinePath}/bild.png`);
    const requests: [string, string, unknown?][] = [
      ["GET", `${base}/entries`],
      ["POST", `${base}/download`, { path: "geheim.txt" }],
      ["POST", `${base}/thumbnail`, { path: "bild.png" }],
      ["GET", `${base}/preview?${new URLSearchParams({ path: "bild.png", rev: revision, size: "small" })}`],
      ["GET", `${base}/versions?path=geheim.txt`],
      ["POST", `${base}/directories`, { path: "Neu" }],
      ["POST", `${base}/shares`, { kind: "download", paths: ["geheim.txt"], title: "Link" }],
      ["POST", `${base}/rename`, { path: "geheim.txt", name: "neu.txt" }],
      ["POST", `${base}/delete`, { paths: ["neu.txt"] }],
    ];
    const answersTo = async (token: string) => {
      const answers: string[] = [];
      for (const [method, path, body] of requests) {
        const response = await send(token, method, path, body);
        // Deleting answers for each file. This Cloud has no preview service, so who may see a preview gets a 500 instead.
        const allowed = path.endsWith("/delete") ? (await response.json()).results[0].ok : ![403, 404].includes(response.status);
        answers.push(`${method} ${path.slice(base.length).split("?")[0]}: ${allowed ? "allowed" : "refused"}`);
      }
      return answers;
    };
    expect(await answersTo(cloud.adminKey)).toEqual(
      requests.map(([method, path]) => `${method} ${path.slice(base.length).split("?")[0]}: refused`),
    );
    expect((await cloud.stores.filegate.list(machinePath)).items.map((node) => node.path)).toEqual(
      [`${machinePath}/bild.png`, `${machinePath}/geheim.txt`, `${machinePath}/Ordner`].sort(),
    );
    expect(contentHash(new Uint8Array(await (await cloud.stores.filegate.contentRaw(`${machinePath}/geheim.txt`)).arrayBuffer()))).toBe(
      contentHash("geheim"),
    );
    expect((await answersTo(memberKey)).filter((answer) => !answer.endsWith("allowed"))).toEqual([]);
  }, 60_000);
});
