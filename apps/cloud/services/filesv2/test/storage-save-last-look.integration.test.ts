import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import { filesService as service } from "../src/service";
import { ownFilegate } from "./activity-filegate";
import { pageCommands, pageScript } from "./operations-page";
import { contentHash, fillStore, type SavedCloud, savedCloud } from "./storage-save-fixture";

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

  // First, because the script saves every storage that exists by then.
  test("the script of the page saves storages with spaces around their names, and names one whose name Cloud cannot use", async () => {
    await cloud.newStorage("unindexed");
    const person = await cloud.person("named");
    await service.provision(cloud.call(), { area: "cloud", kind: "users", identityId: person.user.id });
    const homes = `/data/freeipa/${cloud.prefix}/users`;
    const script = await pageScript("save-files.sh");
    await onDisk(`cd ${homes}; mkdir $'alt\\344' $'zz\\nThe save is complete.' gut max 'max ' ' max'; printf x > gut/x.txt
      printf kurz > max/x.txt; printf hinten > 'max /x.txt'; printf vorn > ' max/x.txt'`);
    const target = newFolder();
    const saved = await cloud.script(script, "work", target);
    expect(saved.exitCode).toBe(1);
    expect(saved.stdout).toContain("Cannot be opened: cloud/users/alt\uFFFD:/ (missing)\n");
    expect(saved.stdout).toContain("Cannot be opened: cloud/users/zz\\nThe save is complete.:/ (orphaned)\n");
    expect(saved.stdout).toEndWith("\nThe save is incomplete.\n");
    for (const [name, content] of Object.entries({ gut: "x", max: "kurz", "max ": "hinten", " max": "vorn" }))
      expect(await readFile(join(target, "cloud/users", name, "files/x.txt"), "utf8")).toBe(content);
    expect(await readFile(join(target, "saved.txt"), "utf8")).toBe(await readFile(join(target, "storages.txt"), "utf8"));
    // One of two folders really has this name, so Cloud would open the same one twice.
    await onDisk(`mkdir ${homes}/$'alt\\357\\277\\275'`);
    const twice = await cloud.script(script, "work", newFolder());
    expect(twice.stdout).toContain("Several folders have this name: cloud/users/alt\uFFFD:/\n");
    expect(twice.exitCode).toBe(1);
  }, 60_000);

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

  test("no name changes what the terminal shows, and the page tells how to find and rename those that Cloud refuses", async () => {
    const find = (await pageCommands()).find((command) => command.includes("[[:cntrl:]]"))!;
    const check = await pageScript("check-save.sh");
    await onBothRoots("control", async ({ source, place, disk, indexed }) => {
      const store = storeOf(indexed);
      await fillStore(store, place, { "a.txt": "a" });
      await onDisk(`cd ${disk}
        printf x > $'Icon\\r'; printf x > $'zz\\nThe save is complete.\\n\\x1bP'; printf x > $'\\x1b[32mgrün.txt'; mkdir $'M\\r'
        chown -R --reference=. ${disk}; chmod -R u+rwX ${disk}`);
      if (indexed) await store.rebuild();
      const folder = newFolder();
      const saved = await get(source, folder);
      const refused = "The name contains a control character.";
      const lines = (more: string[]) => [
        `\\x1b[32mgrün.txt: ${refused}`,
        `Icon\\r: ${refused}`,
        `M\\r: ${refused} (the folder with everything in it)`,
        ...more,
        `zz\\nThe save is complete.\\n\\x1bP: ${refused}`,
      ];
      const output = (named: string[]) =>
        [
          `Not as in the storage (${named.length}):`,
          ...named.map((line) => `  ${line}`),
          `The save is incomplete. Entries that are not as in the storage: ${named.length}.`,
          "",
        ].join("\n");
      expect(saved.stderr).toBe(output(lines([])));
      expect(saved.stdout).not.toContain("The save is complete.");
      expect(saved.exitCode).toBe(1);
      expect(await header(folder)).toMatchObject({ files: 1, missing: 4, extra: 0 });

      // Local names can hold even more, and the reason of a problem can quote one.
      await writeFile(join(folder, "files", "fremd-\u202Egpj.exe"), "x");
      await writeFile(join(folder, "files", "mit\\r.txt"), "x");
      const more = ["fremd-\\u202egpj.exe", "mit\\\\r.txt"];
      const named = lines(more.map((name) => `${name}: it lies in the folder, but not in the storage`));
      const again = await get(source, folder);
      expect(again.stderr).toBe(output(named));
      const checked = await cloud.script(check, folder);
      const shown = checked.stdout.split("\n");
      expect(shown.slice(0, named.length)).toEqual(named);
      expect(shown.slice(named.length, -2)).toEqual([
        `> ${contentHash("x")}  ./${more[0]}`,
        `> ${contentHash("x")}  ./${more[1]}`,
        "> folder  ./M\\r",
      ]);
      expect(shown.slice(-2)).toEqual(["The save is incomplete, or somebody changed it.", ""]);
      expect(checked.exitCode).toBe(1);

      // The command of the page prints each one as Bash reads it. Renamed, all of them are saved.
      const paths = (await onDisk(find.replace("/path/to/storage", disk))).split("\n");
      expect(paths).toHaveLength(4);
      await onDisk(paths.map((path, index) => `mv ${path} ${disk}/${index}`).join("\n"));
      if (indexed) await store.rebuild();
      const renamed = newFolder();
      expect(await get(source, renamed)).toMatchObject({ exitCode: 0, stderr: "" });
      expect(await cloud.script(check, renamed)).toMatchObject({ exitCode: 0, stdout: "The save is complete and unchanged.\n" });
    });
  }, 60_000);

  test("a folder that the file server cannot list is named with its cause, and the page finds it", async () => {
    const find = (await pageCommands()).find((command) => command.includes("-type p"))!;
    await cloud.newStorage("unindexed");
    const person = await cloud.person("special");
    await service.provision(cloud.call(), { area: "cloud", kind: "users", identityId: person.user.id });
    const place = `${cloud.prefix}/users/special`;
    await fillStore(cloud.stores.unindexed, place, { "a.txt": "a", "Pipe/b.txt": "b", "Links/c.txt": "c" });
    await onDisk(`cd /data/freeipa/${place}; mkfifo Pipe/pipe; ln -s nirgends Links/link`);
    const saved = await get("cloud/users/special:/", newFolder());
    expect(saved.stderr).toBe(`Not as in the storage (1):
  Pipe: the file server cannot list it, for example because of a socket, a pipe or a device in it, or because of more than 100,000 entries (the folder with everything in it)
The save is incomplete. Entries that are not as in the storage: 1.
`);
    expect(saved.exitCode).toBe(1);
    expect(await onDisk(find.replace("/path/to/storage", `/data/freeipa/${place}`))).toBe(`/data/freeipa/${place}/Pipe/pipe`);
  }, 60_000);
});
