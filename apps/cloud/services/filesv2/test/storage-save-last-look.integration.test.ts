import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import { filesService as service } from "../src/service";
import { ownFilegate } from "./activity-filegate";
import { pageCommands } from "./operations-page";
import { fillStore, type SavedCloud, savedCloud } from "./storage-save-fixture";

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

  test("storages with spaces around their names are saved each by itself, and the page names what the lists leave out", async () => {
    await cloud.newStorage("unindexed");
    const person = await cloud.person("named");
    await service.provision(cloud.call(), { area: "cloud", kind: "users", identityId: person.user.id });
    const homes = `/data/freeipa/${cloud.prefix}/users`;
    await cloud.person("unused");
    const colon = await cloud.group("Projekt: Alpha", [person]);
    await service.provision(cloud.call(), { area: "cloud", kind: "groups", identityId: colon.id });
    await fillStore(cloud.stores.unindexed, `${cloud.prefix}/groups/Projekt: Alpha`, { "plan.txt": "plan" });
    await onDisk(`cd ${homes}; mkdir max 'max ' ' max' unused 'back\\slash' $'one\\344' $'two\\344' $'two\\357\\277\\275'; ln -s max link
      printf kurz > max/x.txt; printf hinten > 'max /x.txt'; printf vorn > ' max/x.txt'; printf frei > unused/x.txt`);
    for (const [name, content] of Object.entries({ max: "kurz", "max ": "hinten", " max": "vorn", unused: "frei" })) {
      const folder = newFolder();
      expect(await get(`cloud/users/${name}:/`, folder)).toMatchObject({ exitCode: 0, stderr: "" });
      expect(await readFile(join(folder, "files/x.txt"), "utf8")).toBe(content);
    }

    // The page names the commands that list all storages, and the one that finds storages in none of the lists.
    const commands = await pageCommands();
    const lists = commands
      .find((command) => command.includes("admin inventory"))!
      .trimEnd()
      .split("\n");
    expect(lists).toHaveLength(7);
    const rows: { name: string; path?: string; status?: string; identityId?: string | null; baseId?: string | null }[] = [];
    const switchedOff: string[] = [];
    for (const line of lists) {
      const args = line.replace("cld --profile work filesv2 ", "").split(" ");
      // As the page says: on with `--after`, until there is no next page.
      for (let next: string | null = ""; next !== null; ) {
        const listed = await cloud.cld([...args, ...(next ? ["--after", next] : [])]);
        const page = listed.stdout ? JSON.parse(listed.stdout) : null;
        if (page?.issue === "area_disabled" || (listed.exitCode !== 0 && listed.stderr.includes("This storage area is disabled."))) {
          switchedOff.push(line);
          break;
        }
        expect(listed.exitCode).toBe(0);
        expect(page.issue ?? null).toBeNull();
        rows.push(...page.items);
        next = page.next;
      }
    }
    expect(switchedOff).toEqual(lists.filter((line) => line.includes("--storage freeipa")));
    const names = rows.map((row) => row.name);
    const row = (name: string) => rows.filter((item) => item.name === name);
    expect(row("named")).toMatchObject([{ status: "existing" }]);
    expect(row("unused")).toMatchObject([{ status: "unassigned" }]);
    for (const name of ["max", "max ", " max"]) expect(row(name)).toMatchObject([{ status: "orphaned" }]);
    // Names that are not UTF-8: one that Cloud cannot open, and two folders that arrive under the name of one.
    expect(row("one\uFFFD")).toMatchObject([{ status: "missing", identityId: null, baseId: null }]);
    expect(row("two\uFFFD")).toHaveLength(2);
    // No address holds a colon, and the `path` in the list leads to the folder that the operator copies.
    expect(await get("cloud/groups/Projekt: Alpha:/", newFolder())).toMatchObject({ exitCode: 1 });
    expect(row("Projekt: Alpha")).toMatchObject([{ status: "existing" }]);
    expect(await onDisk(`cat '/data/freeipa/${row("Projekt: Alpha")[0]!.path}/plan.txt'`)).toBe("plan");
    for (const name of ["back\\slash", "link"]) expect(names).not.toContain(name);
    const find = commands.find((command) => command.includes("-type l"))!;
    expect((await onDisk(find.replace("/path/to/storage", homes))).split("\n").sort()).toEqual([`${homes}/back\\slash`, `${homes}/link`]);
  }, 60_000);

  test("the command of the page for a later check names a changed and a missing file, and the page says what it cannot tell", async () => {
    const check = (await pageCommands()).find((command) => command.includes("sha256sum"))!;
    await cloud.newStorage("filegate");
    const person = await cloud.person("later");
    await service.provision(cloud.call(), { area: "cloud", kind: "users", identityId: person.user.id });
    const tree = {
      "Ordner/Überblick 🚀.txt": "Grüße",
      " a  b.txt": "x",
      "*c.txt": "c",
      "$(d) 'e'.txt": "d",
      "neu.txt": "alt",
      "weg.txt": "w",
      leer: null,
    };
    await fillStore(cloud.stores.filegate, `${cloud.prefix}/users/later`, tree);
    const folder = newFolder();
    expect(await get("cloud/users/later:/", folder)).toMatchObject({ exitCode: 0 });
    const later = async (save = folder) => {
      const child = Bun.spawn(["bash", "-c", check.replace("/path/to/save", save)], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      return { stdout, stderr, exitCode };
    };
    expect(await later()).toEqual({ stdout: "", stderr: "", exitCode: 0 });
    // An entry that is gone from the storage has no checksum in the list, so not even its damage is seen.
    await cloud.stores.filegate.remove(`${cloud.prefix}/users/later/weg.txt`);
    expect(await get("cloud/users/later:/", folder)).toMatchObject({ exitCode: 1 });
    expect(await header(folder)).toMatchObject({ missing: 0, extra: 1 });
    await writeFile(join(folder, "files/weg.txt"), "z");
    expect(await later()).toEqual({ stdout: "", stderr: "", exitCode: 0 });
    // An entry that was never saved: only the first line of the list says so.
    await cloud.stores.filegate.remove(`${cloud.prefix}/users/later/neu.txt`);
    await fillStore(cloud.stores.filegate, `${cloud.prefix}/users/later`, { "neu.txt": "anders" });
    expect(await get("cloud/users/later:/", folder)).toMatchObject({ exitCode: 1 });
    expect(await header(folder)).toMatchObject({ missing: 1, extra: 1 });
    expect(await later()).toEqual({ stdout: "", stderr: "", exitCode: 0 });
    // A complete save without files: the command has nothing to compare and fails.
    const nobody = await cloud.person("empty");
    await service.provision(cloud.call(), { area: "cloud", kind: "users", identityId: nobody.user.id });
    const empty = newFolder();
    expect(await get("cloud/users/empty:/", empty)).toMatchObject({ exitCode: 0 });
    expect(await header(empty)).toMatchObject({ files: 0, missing: 0, extra: 0 });
    const nothing = await later(empty);
    expect(nothing).toMatchObject({ stdout: "", exitCode: 1 });
    expect(nothing.stderr).toContain("no properly formatted checksum lines found");

    await writeFile(join(folder, "files/ a  b.txt"), "y");
    expect(await later()).toMatchObject({ stdout: " a  b.txt: FAILED\n", exitCode: 1 });
    await rm(join(folder, "files/*c.txt"));
    const both = await later();
    expect(both.exitCode).toBe(1);
    expect(both.stdout.trimEnd().split("\n").sort()).toEqual([" a  b.txt: FAILED", "*c.txt: FAILED open or read"]);
  }, 60_000);

  test("names that are not UTF-8 are counted one by one, and the command of the page finds them", async () => {
    const find = (await pageCommands()).find((command) => command.includes("grep -zavx"))!;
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
      expect(await readFile(join(folder, "files", "04.txt"), "utf8")).toBe("04.txt");
      const next = await get(source, folder);
      expect(next.stderr).toContain(`Not as in the storage (2):\n${gone}`);
      expect(next.exitCode).toBe(1);
      expect(await header(folder)).toMatchObject({ files: 40, missing: 0, extra: 2 });
    });
  }, 60_000);

  test("no name changes what the terminal shows, and the page tells how to find and rename those that Cloud refuses", async () => {
    const find = (await pageCommands()).find((command) => command.includes("[[:cntrl:]]"))!;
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

      // The command of the page prints each one as Bash reads it. Renamed, all of them are saved.
      const paths = (await onDisk(find.replace("/path/to/storage", disk))).split("\n");
      expect(paths).toHaveLength(4);
      await onDisk(paths.map((path, index) => `mv ${path} ${disk}/${index}`).join("\n"));
      if (indexed) {
        // The index still has the old names, so the save names them until it is rebuilt, as the page says.
        expect(await get(source, newFolder())).toMatchObject({ exitCode: 1 });
        await store.rebuild();
      }
      const renamed = newFolder();
      expect(await get(source, renamed)).toMatchObject({ exitCode: 0, stderr: "" });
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
