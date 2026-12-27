import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import { filesService as service } from "../src/service";
import { ownFilegate } from "./activity-filegate";
import { fillStore, pageCommands, pageScript, type SavedCloud, savedCloud } from "./storage-save-fixture";

suiteFor(
  "database",
  "nats",
  "valkey",
)("the last look of a save at the real file server", () => {
  let cloud: SavedCloud;
  let onDisk: (script: string) => Promise<string>;
  let folders = 0;
  const get = (source: string, folder: string) => cloud.cld(["admin", "files", "get", source, folder, "--recursive"]);
  const header = async (folder: string) => JSON.parse((await readFile(join(folder, "list.jsonl"), "utf8")).split("\n", 1)[0]!);
  /** A storage of its own on each of the two roots, with its place there and on the disk of the file server. */
  const onBothRoots = async (
    name: string,
    run: (home: { source: string; place: string; disk: string; indexed: boolean }) => Promise<void>,
  ) => {
    for (const [target, root] of [
      ["filegate", "cloud"],
      ["unindexed", "freeipa"],
    ] as const) {
      await cloud.newStorage(target);
      const person = await cloud.person(`${name}-${root}`);
      await service.provision(cloud.call(), { area: "cloud", kind: "users", identityId: person.user.id });
      const place = `${cloud.prefix}/users/${person.user.uid}`;
      await run({ source: `cloud/users/${person.user.uid}:/`, place, disk: `/data/${root}/${place}`, indexed: root === "cloud" });
    }
  };
  const storeOf = (indexed: boolean) => (indexed ? cloud.stores.filegate : cloud.stores.unindexed);
  const newFolder = () => join(cloud.directory, `${++folders}-save`);

  useTestSettings({ "security.rate_limit_per_second": 10_000 });
  beforeAll(async () => {
    const [clock] = await sql<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    setSystemTime(clock!.now);
    cloud = await savedCloud(async () => {
      const server = await ownFilegate();
      onDisk = server.onDisk;
      return server;
    });
    await cloud.stores.unindexed.mkdir(cloud.prefix, { ownership: { dirMode: "0700" } });
  }, 60_000);
  afterAll(async () => {
    await cloud?.stop();
    setSystemTime();
  }, 30_000);

  test("names that are not UTF-8 are counted one by one, and the command of the page finds them", async () => {
    const find = (await pageCommands()).find((command) => command.includes("grep -zavx"))!;
    const check = await pageScript("check-save.sh");
    await onBothRoots("names", async ({ source, place, disk, indexed }) => {
      const store = storeOf(indexed);
      await fillStore(store, place, { "zwei/a.txt": "a", "viele/a.txt": "a", "einer/a.txt": "a" });
      // One name with a byte of Latin-1, and one that really holds the character that stands for such a byte.
      await onDisk(`cd ${disk}/zwei
        printf eins > $'Gr\\374n.txt'; printf zwei > $'Gr\\357\\277\\275n.txt'; touch -d 2019-03-01 Gr*
        cd ../viele; printf x > $'Gr\\344.txt'; printf x > $'Gr\\366.txt'; printf x > $'Gr\\374.txt'; mkdir $'M\\344' $'M\\374'
        cd ../einer; printf x > $'Gr\\374.txt'
        chown -R --reference=. ${disk}; chmod -R u+rwX ${disk}`);
      if (indexed) await store.rebuild();
      const two = newFolder();
      const first = await get(`${source}zwei`, two);
      expect(first.stderr).toContain("Not as in the storage (2):\n  Gr\uFFFDn.txt: 2 entries of the storage arrive under this name");
      expect(first.stderr).toContain("The save is incomplete. Entries that are not as in the storage: 2.");
      expect(first.stdout).not.toContain("The save is complete.");
      expect(first.exitCode).toBe(1);
      expect(await header(two)).toMatchObject({ files: 1, missing: 2, extra: 0 });
      expect(await readdir(join(two, "files"))).toEqual(["a.txt"]);
      expect((await cloud.script(check, two)).exitCode).toBe(1);

      const five = newFolder();
      const second = await get(`${source}viele`, five);
      expect(second.stderr).toContain("Not as in the storage (5):");
      expect(second.stderr).toContain("Gr\uFFFD.txt: 3 entries of the storage");
      expect(second.stderr).toContain("M\uFFFD: 2 entries of the storage");
      expect(second.exitCode).toBe(1);
      expect(await header(five)).toMatchObject({ files: 1, missing: 5, extra: 0 });
      expect((await onDisk(find.replace("/path/to/storage", `${disk}/viele`))).split("\n")).toHaveLength(5);

      // A single one is no pair, and the reason still says what is wrong with it.
      const single = await get(`${source}einer`, newFolder());
      expect(single.stderr).toContain("Not as in the storage (1):\n  Gr\uFFFD.txt: ");
      expect(single.stderr).toContain("probably because the name is not UTF-8");
      expect(single.exitCode).toBe(1);
    });
  }, 60_000);

  test("files that are deleted after their download are named by the same run, as by the next one", async () => {
    const check = await pageScript("check-save.sh");
    await onBothRoots("gone", async ({ source, place, indexed }) => {
      const store = storeOf(indexed);
      const names = Array.from({ length: 42 }, (_, index) => `${String(index).padStart(2, "0")}.txt`);
      await fillStore(store, place, Object.fromEntries(names.map((name) => [name, name])));
      const folder = newFolder();
      let downloads = 0;
      const saved = await cloud.intercepting(
        async (_request, url) => {
          if (url.pathname === "/api/filesv2/admin/download" && ++downloads === 25)
            for (const name of ["04.txt", "05.txt"]) await store.remove(`${place}/${name}`);
          return undefined;
        },
        () => get(source, folder),
      );
      const gone = ["04.txt", "05.txt"].map((name) => `  ${name}: it is no longer in the storage, but still in the folder\n`).join("");
      expect(saved.stderr).toContain(`Not as in the storage (2):\n${gone}`);
      expect(saved.stdout).not.toContain("The save is complete.");
      expect(saved.exitCode).toBe(1);
      expect(await header(folder)).toMatchObject({ files: 40, missing: 0, extra: 2 });
      expect((await cloud.script(check, folder)).exitCode).toBe(1);
      expect(await readFile(join(folder, "files", "04.txt"), "utf8")).toBe("04.txt");
      const next = await get(source, folder);
      expect(next.stderr).toContain(`Not as in the storage (2):\n${gone}`);
      expect(next.exitCode).toBe(1);
      expect(await header(folder)).toMatchObject({ files: 40, missing: 0, extra: 2 });
    });
  }, 60_000);
});
