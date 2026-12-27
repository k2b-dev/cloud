import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { link, mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import { serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import { withAdminOAuth } from "../../../../../scripts/fixtures/admin-oauth";
import type { RestoredTree } from "../src/cli-tree-put";
import type { UploadSession } from "../src/contracts";
import { migrate } from "../src/migrate";
import { filesService as service } from "../src/service";
import { contentHash, listedTree, localTree, longName, type StorageMove, sorted, storageMove, type Tree } from "./storage-move-fixture";

const MIB = 1024 * 1024;
const minutes = (count: number) => count * 60_000;

suiteFor(
  "database",
  "nats",
  "valkey",
  "s3",
)("saving a storage to a folder and uploading it again", () => {
  let cloud: StorageMove;
  let folders = 0;
  const newFolder = (name: string) => join(cloud.directory, `${++folders}-${name}`);
  const get = (source: string, folder: string, ...flags: string[]) =>
    cloud.cld(["admin", "files", "get", source, folder, "--recursive", ...flags]);
  const put = (folder: string, target: string, ...flags: string[]) =>
    cloud.cld(["admin", "files", "put", folder, target, "--recursive", ...flags]);
  const retire = (kind: "users" | "groups", name: string) => service.retire(cloud.call(), { area: "cloud", kind, name, id: undefined });
  const baseOf = (kind: "users" | "groups", id: string) => `cloud:${kind}:${id}`;
  /** Fills a storage on the file server and returns what a save must bring back. */
  async function fill(place: string, entries: Record<string, string | Uint8Array | null>): Promise<Tree> {
    const tree: Tree = new Map();
    const paths = Object.keys(entries).sort();
    for (const path of paths) {
      const segments = path.split("/");
      for (let depth = 1; depth <= segments.length; depth++) {
        const folder = segments.slice(0, depth).join("/");
        if (tree.has(folder) || (depth === segments.length && entries[path] !== null)) continue;
        await cloud.root.mkdir(`${place}/${folder}`);
        tree.set(folder, null);
      }
    }
    const files = paths.filter((path) => entries[path] !== null);
    await Promise.all(
      Array.from({ length: 16 }, async () => {
        for (let path = files.shift(); path !== undefined; path = files.shift()) {
          const content = entries[path]!;
          const bytes = typeof content === "string" ? Buffer.from(content) : content;
          await cloud.root.put(`${place}/${path}`, new Blob([new Uint8Array(bytes)]));
          tree.set(path, contentHash(bytes));
        }
      }),
    );
    return tree;
  }
  const provision = (kind: "users" | "groups", identityId: string) => service.provision(cloud.call(), { area: "cloud", kind, identityId });
  /** A person with a filled storage on the file server. */
  async function filled(name: string, entries: Record<string, string | Uint8Array | null>) {
    await cloud.newStorage("filegate");
    const person = await cloud.person(name);
    await provision("users", person.user.id);
    return { person, tree: await fill(`${cloud.prefix}/users/${name}`, entries) };
  }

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
    cloud = await storageMove();
  }, 60_000);
  afterAll(async () => {
    await cloud?.stop();
    setSystemTime();
  }, 30_000);

  test(
    "a whole tree moves from the file server into object storage, also when both commands are stopped in the middle",
    async () => {
      const small = Object.fromEntries(
        Array.from({ length: 1_000 }, (_, index) => [`Viele kleine/${String(index).padStart(4, "0")}.txt`, `Zeile ${index}\n`]),
      );
      // Object storage cannot index a path of this length; the file server takes it.
      const deep = `Mitte/${Array.from({ length: 5 }, (_, index) => longName(`ordner-${index}`)).join("/")}`;
      const longFile = `${deep}/${longName("datei")}`;
      const longFolder = `${deep}/${longName("unterordner")}`;
      const large = Uint8Array.from({ length: 101 * MIB }, (_, index) => (index * 31 + (index >>> 16)) % 251);
      const { person, tree } = await filled("alice", {
        "Müller & Söhne/Überblick 2026 🚀.txt": "Grüße\n",
        "decomposed/u\u0308ber.txt": "zerlegt",
        "list.jsonl": "eine Datei der Ablage mit dem Namen der Liste",
        "leer.txt": "",
        "Leerer Ordner": null,
        "archiv/groß.bin": large,
        [`${deep}/kurz.txt`]: "passt noch",
        [longFile]: "zu lang",
        [`${longFolder}/a.txt`]: "a",
        [`${longFolder}/b.txt`]: "b",
        ...small,
      });
      await cloud.root.mkdir(`${cloud.prefix}/users/alice/trash`).catch(() => undefined);
      await cloud.root.put(`${cloud.prefix}/users/alice/trash/gone.txt`, new Blob(["im Papierkorb"]));
      const source = "cloud/users/alice:/";
      const folder = newFolder("alice");

      // The first save ends while the large file is on its way.
      const stopped = cloud.start(["admin", "files", "get", source, folder, "--recursive"]);
      const partial = await cloud.intercepting(
        async (request, url) => {
          if (url.pathname === "/held") {
            const body = new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(large.subarray(0, 8 * MIB));
                setTimeout(() => stopped.child.kill("SIGINT"), 200);
              },
            });
            return new Response(body, { headers: { "content-length": String(large.length) } });
          }
          if (url.pathname !== "/api/filesv2/admin/download" || !(await request.clone().text()).includes("groß.bin")) return undefined;
          return Response.json({ url: `${cloud.server.url.origin}/held`, method: "GET", expires: "2099-01-01T00:00:00Z" });
        },
        () => stopped.finished,
      );
      expect(partial.exitCode).not.toBe(0);
      expect(partial.stderr).toContain("Run the same command again to continue.");
      expect(await readdir(folder)).not.toContain("list.jsonl");
      // A folder without its list is not taken for a save.
      const early = await put(folder, source);
      expect(early.exitCode).not.toBe(0);
      expect(early.stderr).toContain("The save in this folder did not finish.");

      const saved = await get(source, folder);
      expect(saved).toMatchObject({ exitCode: 0 });
      expect(sorted(await localTree(join(folder, "files")))).toEqual(sorted(tree));
      const listed = await listedTree(folder);
      expect(listed.missing).toEqual([]);
      expect(sorted(listed.tree)).toEqual(sorted(tree));
      expect((await readdir(folder)).filter((name) => name !== ".work").sort()).toEqual(["files", "list.jsonl"]);
      // Without a change nothing is loaded again.
      cloud.requests.length = 0;
      const again = await get(source, folder, "--json");
      expect(JSON.parse(again.stdout)).toMatchObject({ files: 1_009, kept: 1_009, missing: [] });
      expect(cloud.requests.filter((request) => request.endsWith("/admin/download"))).toEqual([]);

      await retire("users", "alice");
      await cloud.newStorage("s3");
      // The first upload ends while four files are on their way, the second inside the large file.
      const interruptUpload = async (due: (url: URL, body: ArrayBuffer) => boolean, together: number) => {
        const run = cloud.start(["admin", "files", "put", folder, source, "--recursive"]);
        const release = Promise.withResolvers<void>();
        let waiting = 0;
        const result = await cloud.intercepting(
          async (request, url) => {
            if (request.method !== "PUT" || !due(url, await request.clone().arrayBuffer())) return undefined;
            if (++waiting === together) run.child.kill("SIGINT");
            await release.promise;
            return undefined;
          },
          async () => {
            const finished = await run.finished;
            release.resolve();
            return finished;
          },
        );
        expect(waiting).toBeGreaterThanOrEqual(together);
        expect(result.exitCode).not.toBe(0);
        expect(result.stderr).toContain("Run the same command again to continue.");
      };
      let parts = 0;
      await interruptUpload(() => ++parts > 40, 4);
      await interruptUpload((url, body) => body.byteLength > 1_000 && Number(url.searchParams.get("segment")) >= 3, 1);

      let segments = 0;
      const uploaded = await cloud.intercepting(
        async (request) => {
          if (request.method === "PUT" && Number(request.headers.get("content-length")) > 1_000) segments++;
          return undefined;
        },
        () => put(folder, source, "--json"),
      );
      const result: RestoredTree = JSON.parse(uploaded.stdout);
      expect(uploaded.exitCode).not.toBe(0);
      expect(result).toMatchObject({ backend: "s3", machine: false, files: 1_009, replaced: 0, extra: [] });
      // Only the two paths that object storage cannot hold are left, the folder once with what it holds back.
      expect(result.problems.map(({ path }) => path)).toEqual([longFile, longFolder].sort());
      for (const { reason } of result.problems) expect(reason).toContain("the path is too long for this storage");
      expect(result.problems.find(({ path }) => path === longFolder)!.reason).toContain("(2 files in it were not uploaded)");
      expect(result.uploaded + result.same).toBe(1_006);
      expect(result.same).toBeGreaterThan(0);
      // The large file went on where it was stopped.
      expect(segments).toBeGreaterThan(0);
      expect(segments * 8 * MIB).toBeLessThan(large.length);

      const complete = new Map([...tree].filter(([path]) => path !== longFile && !path.startsWith(longFolder)));
      const back = newFolder("alice-back");
      expect(await get(source, back)).toMatchObject({ exitCode: 0 });
      expect(sorted(await localTree(join(back, "files")))).toEqual(sorted(complete));
      // The owner sees the files; the history names the administrator for each of them.
      expect((await service.bases({ ...cloud.call(), actor: person })).items).toMatchObject([
        { id: baseOf("users", person.user.id), status: "existing" },
      ]);
      const history = await sql<{ actor: string; state: string; count: number }[]>`
        SELECT actor_user_id AS actor, state, count(*)::int AS count FROM filesv2.activity
        WHERE upload_id IS NOT NULL AND size IS NOT NULL AND state='done' GROUP BY 1,2`;
      expect([...history]).toEqual([{ actor: cloud.admin.user.id, state: "done", count: 1_006 }]);

      const repeated = await put(back, source);
      expect(repeated).toMatchObject({ exitCode: 0 });
      expect(repeated.stdout).toContain("0 uploaded, 0 replaced, 1006 there already.");
      expect(repeated.stdout).toContain("Every file and folder of the list is in the storage with the same content.");
    },
    minutes(6),
  );

  test(
    "a different file at the destination stays until --replace, and its content is then a version",
    async () => {
      const { person } = await filled("bob", { "a.txt": "aus der Sicherung", "gleich.txt": "gleich", "Ordner/tief.txt": "tief" });
      const folder = newFolder("bob");
      expect(await get("cloud/users/bob:/", folder)).toMatchObject({ exitCode: 0 });
      await retire("users", "bob");
      await cloud.newStorage("s3");
      // The storage is created by the upload, into a folder of its own that does not exist yet.
      const first = await put(folder, "cloud/users/bob:/Von früher/2026");
      expect(first).toMatchObject({ exitCode: 0 });
      expect(first.stdout).toContain("Created the storage: cloud/users/bob");
      const base = baseOf("users", person.user.id);
      const changed = Buffer.from("inzwischen geändert");
      const opened = await service.adminUpload(cloud.call(), {
        baseId: base,
        path: "Von früher/2026/a.txt",
        size: changed.length,
        onConflict: "overwrite",
        idempotencyKey: crypto.randomUUID(),
      });
      const part = `${cloud.server.url.origin}/api/filesv2/admin/files/uploads/${opened.id}/content?baseId=${base}&segment=0`;
      const headers = { authorization: `Bearer ${cloud.adminKey}` };
      expect((await fetch(part, { method: "PUT", headers, body: changed })).status).toBe(200);
      await service.adminCommitUpload(cloud.call(), { baseId: base, id: opened.id });

      const refused = await put(folder, "cloud/users/bob:/Von früher/2026");
      expect(refused.exitCode).not.toBe(0);
      expect(refused.stderr).toContain("a.txt: the storage holds a different file here, which was not replaced");
      expect(refused.stdout).toContain("0 uploaded, 0 replaced, 2 there already.");
      const german = await cloud.cld(["admin", "files", "put", folder, "cloud/users/bob:/Von früher/2026", "--recursive"], {
        locale: "de",
      });
      expect(german.stderr).toContain("in der Ablage liegt hier eine andere Datei, die nicht ersetzt wurde");

      const replaced = await put(folder, "cloud/users/bob:/Von früher/2026", "--replace", "--json");
      expect(replaced.exitCode).toBe(0);
      expect(JSON.parse(replaced.stdout)).toMatchObject({ uploaded: 0, replaced: 1, same: 2, problems: [] });
      const versions = await service.versions({ ...cloud.call(), actor: person }, { baseId: base, path: "Von früher/2026/a.txt" });
      expect(versions).toHaveLength(2);
      // Another folder of the storage is not part of the comparison; an entry beside the uploaded ones is shown and stays.
      const beside = await put(folder, "cloud/users/bob:/", "--json");
      expect(JSON.parse(beside.stdout)).toMatchObject({ uploaded: 3, extra: ["Von früher/"], problems: [] });
    },
    minutes(2),
  );

  test(
    "a save goes on after what it cannot read, never writes over anything here, and names both",
    async () => {
      await filled("carla", {
        "1.txt": "eins",
        "2 unlesbar.txt": "zwei",
        "3.txt": "drei",
        "gesperrt/innen.txt": "innen",
        "schon da.txt": "aus der Ablage",
        "Verweis/ziel.txt": "ziel",
        "Zwilling.txt": "zwilling",
        "zwilling.txt": "zwilling",
      });
      const folder = newFolder("carla");
      const outside = newFolder("outside");
      await mkdir(outside, { recursive: true });
      await mkdir(join(folder, "files"), { recursive: true });
      await writeFile(join(folder, "files", "schon da.txt"), "von hier");
      await symlink(outside, join(folder, "files", "Verweis"));
      // As on a disk that takes two names for the same: both lead to one local file.
      await writeFile(join(folder, "files", "Zwilling.txt"), "zwilling");
      await link(join(folder, "files", "Zwilling.txt"), join(folder, "files", "zwilling.txt"));
      const run = () =>
        cloud.intercepting(
          async (request, url) => {
            const locked = url.pathname === "/api/filesv2/admin/entries" && url.searchParams.get("path") === "gesperrt";
            const unread = url.pathname === "/api/filesv2/admin/download" && (await request.clone().text()).includes("2 unlesbar.txt");
            return locked || unread ? Response.json({ message: "The file is damaged.", code: "damaged" }, { status: 409 }) : undefined;
          },
          () => get("cloud/users/carla:/", folder, "--json"),
        );
      const saved = await run();
      expect(saved.exitCode).not.toBe(0);
      expect(saved.stderr).toContain("The save is incomplete: 5 entries are missing.");
      const missing: { path: string; reason: string }[] = JSON.parse(saved.stdout).missing;
      expect(Object.fromEntries(missing.map(({ path, reason }) => [path, reason]))).toEqual({
        "2 unlesbar.txt": "The file is damaged.",
        Verweis: "something else already lies at this place in the folder and was not replaced (the folder with everything in it)",
        gesperrt: "The file is damaged. (the folder with everything in it)",
        "schon da.txt": "the folder already holds a different file with this name, which was not replaced",
        "zwilling.txt": 'this computer takes the name for the same as "Zwilling.txt", which is saved already',
      });
      expect(await readFile(join(folder, "files", "schon da.txt"), "utf8")).toBe("von hier");
      expect(await readdir(outside)).toEqual([]);
      expect(await readFile(join(folder, "files", "3.txt"), "utf8")).toBe("drei");
      const listed = await listedTree(folder);
      expect(listed.missing.sort()).toEqual(missing.map(({ path }) => path).sort());
      expect([...listed.tree.keys()].sort()).toEqual(["1.txt", "3.txt", "Zwilling.txt"]);
      // Every run names them in the same order.
      expect(JSON.parse((await run()).stdout).missing).toEqual(missing);

      // An upload of this save sends what is there and still does not end as if it were whole.
      await retire("users", "carla");
      await cloud.newStorage("s3");
      const uploaded = await put(folder, "cloud/users/carla:/", "--json");
      expect(uploaded.exitCode).not.toBe(0);
      const result: RestoredTree = JSON.parse(uploaded.stdout);
      expect(result.uploaded).toBe(3);
      expect(result.problems.map(({ path }) => path)).toEqual(missing.map(({ path }) => path));
      expect(result.problems[0]!.reason).toStartWith("missing in the save:");
    },
    minutes(2),
  );

  test(
    "a folder that differs from its list is named before anything is sent",
    async () => {
      const { person } = await filled("dora", { "a.txt": "a", "b.txt": "b", "c.txt": "c", Leer: null });
      const folder = newFolder("dora");
      expect(await get("cloud/users/dora:/", folder)).toMatchObject({ exitCode: 0 });
      const files = join(folder, "files");
      await writeFile(join(files, "a.txt"), "x");
      await Bun.file(join(files, "b.txt")).delete();
      await writeFile(join(files, "neu.txt"), "neu");
      await symlink("/etc/hostname", join(files, "link.txt"));
      cloud.requests.length = 0;
      const refused = await put(folder, "cloud/users/dora:/", "--json");
      expect(refused.exitCode).not.toBe(0);
      expect(refused.stderr).toContain("The folder does not match its list. Nothing was uploaded.");
      expect(JSON.parse(refused.stdout).problems).toEqual([
        { path: "a.txt", reason: "its content differs from the list" },
        { path: "b.txt", reason: "it is in the list, but not in the folder" },
        { path: "link.txt", reason: "it is a link or a special file and is not followed" },
        { path: "neu.txt", reason: "it is not in the list" },
      ]);
      const list = await readFile(join(folder, "list.jsonl"), "utf8");
      const refusal = async (content: string | null, ...expected: string[]) => {
        const broken = newFolder("broken");
        await mkdir(join(broken, "files"), { recursive: true });
        if (content !== null) await writeFile(join(broken, "list.jsonl"), content);
        const result = await put(broken, "cloud/users/dora:/");
        expect(result.exitCode).not.toBe(0);
        for (const text of expected) expect(result.stderr).toContain(text);
      };
      await refusal(null, "This folder has no list.jsonl.");
      await refusal(list.trimEnd().split("\n").slice(0, -1).join("\n") + "\n", "The list is incomplete.");
      await refusal(list.slice(0, -5), "The list is");
      await refusal(list.replace('"path":"a.txt"', '"path":"../a.txt"'), "The list is damaged");
      const linux = await put(folder, `freeipa/users/${person.user.uid}:/`);
      expect(linux.stderr).toContain("Files under freeipa/ belong to Linux identities.");
      expect(cloud.requests).toEqual([]);
    },
    minutes(2),
  );

  test(
    "a group and a machine account move the same way, and machine storage is listed and retired like the others",
    async () => {
      await cloud.newStorage("filegate");
      const member = await cloud.person("emil");
      const team = await cloud.group("team", [member]);
      await provision("groups", team.id);
      const tree = await fill(`${cloud.prefix}/groups/team`, { "Protokolle/Mai.md": "# Mai", leer: null });
      const folder = newFolder("team");
      expect(await get("cloud/groups/team:/", folder)).toMatchObject({ exitCode: 0 });
      const list = (kind: string) => cloud.cld(["admin", "inventory", "--kind", kind, "--json"]);

      // The machine account has no storage yet, and the upload creates it on the file server.
      const account = await serviceAccounts.createStandalone({ name: "Scanner", kind: "standalone", createdBy: cloud.admin.user.id });
      if (!account.ok) throw new Error(account.error.code);
      const machine = `cloud/machines/${account.data.id}`;
      const created = await put(folder, `${machine}:/`);
      expect(created).toMatchObject({ exitCode: 0 });
      expect(created.stderr).toContain("Permissions on paths of a machine storage are not part of a save. Grant them again.");
      const active = JSON.parse((await list("machines")).stdout).items;
      expect(active).toMatchObject([{ address: machine, name: "Scanner", backend: "filegate", status: "existing" }]);
      const machineCopy = newFolder("machine");
      const machineSave = await get(`${machine}:/`, machineCopy);
      expect(machineSave).toMatchObject({ exitCode: 0 });
      expect(machineSave.stderr).toContain("Grant them again.");
      expect(sorted(await localTree(join(machineCopy, "files")))).toEqual(sorted(tree));
      const retired = await cloud.cld(["admin", "directories", "retire", machine, "--yes"]);
      expect(retired).toMatchObject({ exitCode: 0 });
      expect(JSON.parse((await list("machines")).stdout).items).toMatchObject([{ status: "retired", actions: { retire: false } }]);
      // The retired files stay where they are, so the same place takes no second storage.
      const occupied = await put(folder, `${machine}:/`);
      expect(occupied.exitCode).not.toBe(0);
      expect((await cloud.root.stat(`${cloud.prefix}/users/machine-${account.data.id}/Protokolle/Mai.md`)).size).toBe(5);

      await retire("groups", "team");
      await cloud.newStorage("s3");
      expect(await put(folder, "cloud/groups/team:/")).toMatchObject({ exitCode: 0 });
      const back = newFolder("team-back");
      expect(await get("cloud/groups/team:/", back)).toMatchObject({ exitCode: 0 });
      expect(sorted(await localTree(join(back, "files")))).toEqual(sorted(tree));
      const entries = await service.list({ ...cloud.call(), actor: member }, { baseId: baseOf("groups", team.id) });
      expect(entries.items.map((item) => item.path).sort()).toEqual(["Protokolle", "leer"]);
      // The retired storage and its record stay.
      expect([
        ...(await sql`SELECT lifecycle, root FROM filesv2.bases WHERE identity_id=${team.id}::uuid ORDER BY created_at`),
      ]).toMatchObject([
        { lifecycle: "retired", root: "cloud" },
        { lifecycle: "active", root: "s3:cloud" },
      ]);
      expect((await cloud.root.stat(`${cloud.prefix}/groups/team/Protokolle/Mai.md`)).size).toBe(5);
    },
    minutes(2),
  );

  test(
    "a folder with 10,000 files is read page by page and saved whole",
    async () => {
      await filled("frida", {});
      const total = 10_000;
      let pages = 0;
      const saved = await cloud.intercepting(
        async (request, url) => {
          if (url.pathname === "/api/filesv2/admin/entries") {
            const start = Number(url.searchParams.get("after") ?? 0);
            pages++;
            const items = Array.from({ length: Math.min(500, total - start) }, (_, index) => {
              const name = `${String(start + index).padStart(5, "0")}.txt`;
              return { name, path: name, directory: false, size: 5, modified: "2026-05-15T12:00:00Z", revision: name };
            });
            return Response.json({ items, next: start + 500 < total ? String(start + 500) : null });
          }
          if (url.pathname === "/api/filesv2/admin/download") {
            const { path } = JSON.parse(await request.text());
            return Response.json({
              url: `${cloud.server.url.origin}/fake/${path}`,
              method: "GET",
              expires: "2099-01-01T00:00:00Z",
            });
          }
          return url.pathname.startsWith("/fake/") ? new Response(url.pathname.slice(6, 11)) : undefined;
        },
        () => get("cloud/users/frida:/", newFolder("frida"), "--json"),
      );
      expect(saved.exitCode).toBe(0);
      expect(JSON.parse(saved.stdout)).toMatchObject({ files: total, bytes: total * 5, missing: [] });
      expect(pages).toBe(20);
    },
    minutes(2),
  );

  test(
    "every request of an upload needs an administrator with a key that may write, at the moment it is sent",
    async () => {
      const { person } = await filled("greta", { "vorhanden.txt": "alt" });
      const helper = await cloud.person("helper");
      const team = await cloud.group("greta-team", [person, helper]);
      await provision("groups", team.id);
      const base = baseOf("groups", team.id);
      const origin = `${cloud.server.url.origin}/api/filesv2`;
      const send = (token: string, method: string, path: string, body?: unknown) =>
        fetch(`${origin}${path}`, {
          method,
          headers: { authorization: `Bearer ${token}`, ...(body instanceof Uint8Array ? {} : { "content-type": "application/json" }) },
          body: body === undefined ? undefined : body instanceof Uint8Array ? new Uint8Array(body) : JSON.stringify(body),
        });
      const open = async (token: string, baseId = base, name = `${crypto.randomUUID()}.txt`) => {
        const response = await send(token, "POST", "/admin/files/uploads", {
          baseId,
          path: name,
          size: 3,
          onConflict: "error",
          idempotencyKey: crypto.randomUUID(),
        });
        return { status: response.status, session: (await response.json()) as UploadSession };
      };
      const content = new TextEncoder().encode("abc");
      /** Every kind of request, on an upload that an administrator opened and that has its bytes. */
      const kinds = (id: string, baseId = base) =>
        ({
          prepare: ["POST", "/admin/files/storage", { area: "cloud", kind: "groups", name: "greta-team" }],
          folders: ["POST", "/admin/files/folders", { baseId, paths: ["Neu"] }],
          checksums: ["POST", "/admin/files/checksums", { baseId, items: [{ path: "x", offset: 0, length: 0 }] }],
          open: [
            "POST",
            "/admin/files/uploads",
            { baseId, path: "open.txt", size: 3, onConflict: "error", idempotencyKey: crypto.randomUUID() },
          ],
          renew: ["POST", `/admin/files/uploads/${id}/lease`, { baseId }],
          status: ["GET", `/admin/files/uploads/${id}/content?baseId=${baseId}`],
          segments: ["GET", `/admin/files/uploads/${id}/content?baseId=${baseId}&segments=1`],
          part: ["PUT", `/admin/files/uploads/${id}/content?baseId=${baseId}&segment=0`, content],
          commit: ["POST", `/admin/files/uploads/${id}/commit`, { baseId }],
          abort: ["POST", `/admin/files/uploads/${id}/abort`, { baseId }],
        }) satisfies Record<string, [string, string, unknown?]>;
      const statuses = async (token: string, requests: ReturnType<typeof kinds>, only = Object.keys(requests)) => {
        const result: Record<string, number> = {};
        for (const [name, [method, path, body]] of Object.entries(requests))
          if (only.includes(name)) result[name] = (await send(token, method, path, body)).status;
        return result;
      };
      const all = (status: number) => Object.fromEntries(Object.keys(kinds("")).map((name) => [name, status]));
      const writes = ["prepare", "folders", "checksums", "open", "renew", "part", "commit", "abort"];
      const state = async (id: string) => (await sql<{ state: string }[]>`SELECT state FROM filesv2.uploads WHERE id=${id}`)[0]?.state;

      const mine = await open(cloud.adminKey);
      expect(mine.status).toBe(200);
      // The answer carries no address that would work without the role.
      expect(mine.session.url).toBeUndefined();
      const requests = kinds(mine.session.id);

      // A member of the group may write there as a person, and still sends none of these requests.
      const memberKey = await cloud.key(helper, ["admin"]);
      expect((await send(memberKey, "GET", `/bases/${base}/entries`)).status).toBe(200);
      const outsiderKey = await cloud.key(await cloud.person("outsider"), ["admin"]);
      const machine = await serviceAccounts.createStandalone({ name: "Machine", kind: "standalone", createdBy: cloud.admin.user.id });
      if (!machine.ok) throw new Error(machine.error.code);
      const machineKey = await serviceAccountCredentials.createStandaloneApiToken({
        serviceAccountId: machine.data.id,
        actor: cloud.admin.user,
        name: "Fixture",
        scopes: ["admin"],
      });
      if (!machineKey.ok) throw new Error(machineKey.error.code);
      for (const token of [memberKey, outsiderKey, machineKey.data.token]) expect(await statuses(token, requests)).toEqual(all(403));
      expect(await statuses("unknown", requests)).toEqual(all(401));
      const readKey = await cloud.key(cloud.admin, ["read"]);
      expect(await statuses(readKey, requests, writes)).toEqual(Object.fromEntries(writes.map((name) => [name, 403])));
      await withAdminOAuth(async ({ readHeaders }) => {
        const token = readHeaders.authorization!.slice("Bearer ".length);
        expect(await statuses(token, requests, writes)).toEqual(Object.fromEntries(writes.map((name) => [name, 403])));
      });
      expect(await state(mine.session.id)).toBe("open");

      // Another administrator cannot take over the upload.
      const second = await cloud.person("second-admin", true);
      const secondKey = await cloud.key(second, ["admin"]);
      const onSession = ["renew", "status", "segments", "part", "commit", "abort"];
      const refused = Object.fromEntries(onSession.map((name) => [name, 404]));
      expect(await statuses(secondKey, requests, onSession)).toEqual(refused);
      // Neither does the upload move to another storage.
      const elsewhere = baseOf("users", person.user.id);
      expect(await statuses(cloud.adminKey, kinds(mine.session.id, elsewhere), onSession)).toEqual(refused);

      // The way of a person does not reach it, and the administration does not reach the upload of a person.
      const asPerson = async (token: string, id: string) => [
        (await send(token, "POST", `/bases/${base}/uploads/${id}/lease`)).status,
        (await send(token, "POST", `/bases/${base}/uploads/${id}/commit`)).status,
      ];
      expect(await asPerson(cloud.adminKey, mine.session.id)).toEqual([404, 404]);
      await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${second.user.id}::uuid,${team.id}::uuid)`;
      const own = await service.upload(
        { ...cloud.call(), actor: second, accessSubject: { type: "user", userId: second.user.id } },
        { baseId: base, path: "eigene.txt", size: 3, onConflict: "error", idempotencyKey: crypto.randomUUID() },
      );
      expect(await statuses(secondKey, kinds(own.id), onSession)).toEqual(refused);

      // The role ends between two requests, and so does the upload.
      const theirs = await open(secondKey);
      expect(await statuses(secondKey, kinds(theirs.session.id), ["renew", "part"])).toEqual({ renew: 200, part: 200 });
      await sql`UPDATE auth.users SET admin=false WHERE id=${second.user.id}::uuid`;
      expect(await statuses(secondKey, kinds(theirs.session.id))).toEqual(all(403));
      expect(await state(theirs.session.id)).toBe("open");

      // Who may, may: the same upload ends for the administrator that opened it.
      expect(await statuses(cloud.adminKey, requests, ["renew", "part", "status", "segments", "commit"])).toEqual({
        renew: 200,
        part: 200,
        status: 200,
        segments: 200,
        commit: 200,
      });
      const [entry] = await sql<{ actor: string; action: string; state: string }[]>`
        SELECT actor_user_id AS actor, action, state FROM filesv2.activity WHERE upload_id=${mine.session.id}`;
      expect(entry).toMatchObject({ actor: cloud.admin.user.id, state: "done" });

      // Storage of Linux identities takes no upload of the administration.
      const linux = await send(cloud.adminKey, "POST", "/admin/files/storage", { area: "freeipa", kind: "users", name: "greta" });
      expect(linux.status).toBe(400);
      expect(await linux.json()).toMatchObject({ code: "admin_upload_linux" });
    },
    minutes(2),
  );

  test("an installation from before keeps its storages, and one account then has a retired and a current one", async () => {
    await sql`DROP INDEX filesv2.filesv2_bases_current_place, filesv2.filesv2_bases_current_identity`.simple();
    // The constraints of an earlier version hold only one row for each account.
    for (const { id } of await sql<{ id: string }[]>`SELECT id FROM filesv2.bases WHERE superseded_at IS NOT NULL`)
      await sql`UPDATE filesv2.bases SET identity_id=gen_random_uuid(), path=path || ${`-${id}`} WHERE id=${id}::uuid`;
    await sql`ALTER TABLE filesv2.bases ADD CONSTRAINT bases_area_kind_identity_id_key UNIQUE (area,kind,identity_id),
      ADD CONSTRAINT bases_root_path_key UNIQUE (root,path)`.simple();
    const before = await sql`SELECT * FROM filesv2.bases ORDER BY id`;
    await migrate();
    await migrate();
    expect(await sql`SELECT * FROM filesv2.bases ORDER BY id`).toEqual(before);
    expect(await sql`SELECT conname FROM pg_constraint WHERE conrelid='filesv2.bases'::regclass AND contype='u'`).toHaveLength(0);
    const again = await cloud.person("hanna");
    await cloud.newStorage("filegate");
    await provision("users", again.user.id);
    await retire("users", "hanna");
    await cloud.newStorage("s3");
    await service.prepareStorage(cloud.call(), { area: "cloud", kind: "users", name: "hanna" });
    expect([
      ...(await sql`SELECT lifecycle FROM filesv2.bases WHERE identity_id=${again.user.id}::uuid ORDER BY created_at`),
    ]).toMatchObject([{ lifecycle: "retired" }, { lifecycle: "active" }]);
  });
});
