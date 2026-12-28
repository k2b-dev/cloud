import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import "../../../../../scripts/fixtures/authorization-preload";
import { filesService as service } from "../src/service";
import { pageScript } from "./operations-page";
import { fillStore, localTree, type SavedCloud, savedCloud, sorted } from "./storage-save-fixture";

suiteFor(
  "database",
  "nats",
  "valkey",
)("saving storages of a Cloud that is in use", () => {
  let cloud: SavedCloud;
  let folders = 0;
  const newFolder = (name: string) => join(cloud.directory, `${++folders}-${name}`);
  const get = (source: string, folder: string) => cloud.cld(["admin", "files", "get", source, folder, "--recursive"]);
  const provision = (kind: "users" | "groups", identityId: string) => service.provision(cloud.call(), { area: "cloud", kind, identityId });
  const place = (kind: "users" | "groups", name: string) => `${cloud.prefix}/${kind}/${name}`;

  useTestSettings({ "security.rate_limit_per_second": 10_000 });
  beforeAll(async () => {
    const [clock] = await sql<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    setSystemTime(clock!.now);
    cloud = await savedCloud();
  }, 60_000);
  afterAll(async () => {
    await cloud?.stop();
    setSystemTime();
  }, 30_000);

  test("the scripts of the operations page save every storage, know an archived one, and fail only for a real gap", async () => {
    const [saveFiles, checkSave] = await Promise.all([pageScript("save-files.sh"), pageScript("check-save.sh")]);
    const quiet = await cloud.person("quiet");
    const left = await cloud.person("left");
    await cloud.person("without-storage");
    const team = await cloud.group("crew", []);
    for (const person of [quiet, left]) {
      await provision("users", person.user.id);
      const tree = { "Ordner/Überblick 🚀.txt": "Grüße", "a b.txt": "x", leer: null };
      await fillStore(cloud.stores.filegate, place("users", person.user.uid), tree);
      await service.archive(cloud.call(), { area: "cloud", kind: "users", name: person.user.uid });
    }
    await provision("groups", team.id);
    await fillStore(cloud.stores.filegate, place("groups", "crew"), { "plan.txt": "Plan", "x/y.txt": "y" });
    await sql`DELETE FROM auth.users WHERE id=${left.user.id}::uuid`;
    const target = newFolder("all");
    const saved = await cloud.script(saveFiles, "work", target);
    expect(saved.stdout).toEndWith(
      "== Not saved, or not completely:\nSwitched off: freeipa\n== Storages listed: 3, saved completely: 3\nThe save is complete.\n",
    );
    expect(saved.exitCode).toBe(0);
    const storages = (await readFile(join(target, "storages.txt"), "utf8"))
      .trimEnd()
      .split("\n")
      .map((address) => address.replace(/:\/$/, ""));
    expect(storages.map((address) => address.replace(/archive\/.*/, "archive"))).toEqual([
      "cloud/archive",
      "cloud/archive",
      "cloud/groups/crew",
    ]);

    // The later check agrees, until something in the folder is different.
    const crew = join(target, "cloud/groups/crew");
    for (const address of storages)
      expect(await cloud.script(checkSave, join(target, address))).toEqual({
        exitCode: 0,
        stdout: "The save is complete and unchanged.\n",
        stderr: "",
      });
    await writeFile(join(crew, "files/plan.txt"), "anders");
    await writeFile(join(crew, "files/fremd.txt"), "fremd");
    await rm(join(crew, "files/x/y.txt"));
    const check = await cloud.script(checkSave, crew);
    expect(check.exitCode).toBe(1);
    expect(check.stdout).toEndWith("\nThe save is incomplete, or somebody changed it.\n");
    for (const path of ["./plan.txt", "./fremd.txt", "./x/y.txt"]) expect(check.stdout).toContain(path);

    // Without its archive, nothing holds what this account kept.
    await sql`UPDATE filesv2.operations SET state='deleted' WHERE action='archive' AND name='quiet'`;
    const lost = await cloud.script(saveFiles, "work", newFolder("lost"));
    expect(lost.stdout).toContain("Cannot be opened: cloud/users/quiet:/ (retired)\n");
    expect(lost.stdout).toEndWith("\nThe save is incomplete.\n");
    expect(lost.exitCode).toBe(1);
    await sql`UPDATE filesv2.operations SET state='complete' WHERE action='archive' AND name='quiet'`;
  }, 60_000);

  test("large folders are saved in one run while others write on the same file server", async () => {
    const [busy, other, plain] = [await cloud.person("busy"), await cloud.person("other"), await cloud.person("plain")];
    await provision("users", busy.user.id);
    await provision("users", other.user.id);
    const numbered = (folder: string, count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, index) => [`${folder}${String(index).padStart(3, "0")}.txt`, `${index}`]));
    const tree = await fillStore(cloud.stores.filegate, place("users", "busy"), { ...numbered("", 130), ...numbered("Ordner/", 400) });
    // Without a number a page has 50 entries, as before; nobody gets more than 1,000.
    const page = async (limit: string) => {
      const query = new URLSearchParams({ area: "cloud", kind: "users", name: "busy", path: "Ordner", ...(limit ? { limit } : {}) });
      const headers = { authorization: `Bearer ${cloud.adminKey}` };
      const response = await fetch(`${cloud.server.url.origin}/api/filesv2/admin/entries?${query}`, { headers });
      return response.ok ? (await response.json()).items.length : response.status;
    };
    expect(await Promise.all(["", "7", "1000", "1001", "0"].map(page))).toEqual([50, 7, 400, 400, 400]);
    let writes = 0;
    const write = () => cloud.stores.filegate.put(`${place("users", "other")}/${++writes}.txt`, new Blob(["x"]));
    /** Pages of 50, so that these folders have several; `during` runs after each page that has a next one. */
    const smallPages = (during: (page: number) => Promise<unknown>) => {
      let pages = 0;
      return async (request: Request, url: URL) => {
        if (url.pathname !== "/api/filesv2/admin/entries") return undefined;
        const page = new URL(url);
        page.searchParams.set("limit", "50");
        const response = await fetchCloud(new Request(page, request));
        if ((await response.clone().json()).next) await during(++pages);
        return response;
      };
    };
    const { fetch: fetchCloud } = cloud;
    const folder = newFolder("busy");
    // Somebody writes the whole time, so that listings of both folders break off in both looks. The pages set the pace and
    // not a clock: a folder here has at most eight pages, and one listing in a few comes to its end on any machine.
    const saved = await cloud.intercepting(
      smallPages(async (page) => (page === 1 || page % 9 === 0 ? write() : undefined)),
      () => get("cloud/users/busy:/", folder),
    );
    expect(saved.stderr).toBe("");
    expect(saved.exitCode).toBe(0);
    expect(writes).toBeGreaterThan(2);
    expect(sorted(await localTree(join(folder, "files")))).toEqual(sorted(tree));

    // Somebody writes after every page: the listing never ends. The command says so, and so does the folder alone.
    const never = newFolder("never");
    const partial = await cloud.intercepting(smallPages(write), () => get("cloud/users/busy:/", never));
    expect(partial.exitCode).toBe(1);
    expect(partial.stderr).toContain(
      "/: the file server broke off the listing again and again, as it does when anybody changes files there",
    );
    expect(partial.stderr).not.toContain("it was added while");
    expect(partial.stdout).not.toContain("The save is complete.");
    const check = await cloud.script(await pageScript("check-save.sh"), never);
    expect(check.stdout).toContain("/: the file server broke off the listing");
    expect(check.exitCode).toBe(1);

    // Without an index the file server keeps a listing for one minute, so no download may lie between two of its pages.
    await cloud.stores.unindexed.mkdir(cloud.prefix, { ownership: { dirMode: "0700" } });
    await cloud.newStorage("unindexed");
    try {
      await provision("users", plain.user.id);
      const files = await fillStore(cloud.stores.unindexed, place("users", "plain"), numbered("", 130));
      cloud.requests.length = 0;
      const slow = newFolder("plain");
      expect(
        await cloud.intercepting(
          smallPages(async () => undefined),
          () => get("cloud/users/plain:/", slow),
        ),
      ).toMatchObject({ exitCode: 0 });
      expect(sorted(await localTree(join(slow, "files")))).toEqual(sorted(files));
      const kinds = cloud.requests.filter((request) => request.includes("/admin/")).map((request) => request.split("/").at(-1));
      const [pages, loads] = [["entries", "entries", "entries"], Array(130).fill("download")];
      expect(kinds).toEqual([...pages, ...loads, ...pages]);
    } finally {
      await cloud.newStorage("filegate");
    }
  }, 60_000);
});
