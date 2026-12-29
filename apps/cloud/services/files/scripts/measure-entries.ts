#!/usr/bin/env bun
/**
 * Measures files and folders at the sizes they are built for, with generated names. Needs only PostgreSQL. Creates a
 * database of its own on the test server and drops it at the end.
 */
import { loadavg } from "node:os";
import { sql } from "@k2b/cloud";
import type { RequestAuthority } from "@k2b/cloud/server";
import { accounts } from "@k2b/cloud/services";
import { ok } from "@k2b/stdlib";
import { useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { MAX_COPIED_ENTRIES, MAX_MOVED_ENTRIES } from "../src/contracts";
import type { StorageCaller } from "../src/permissions";
import { storagesService } from "../src/service";
import { changeEntry, copyEntry, createFolder, getEntry, listEntries } from "../src/service/entries";

const HELP = `Usage: CLOUD_TEST_DATABASE_URL=... bun apps/cloud/services/files/scripts/measure-entries.ts [--runs <n>]

Prints one line for each measurement: the time of every run in milliseconds. For a move to another storage it also
prints the longest time that other requests took meanwhile, in the storage the folder leaves and in the one it goes to.

  --runs <n>   how often each measurement runs (default 3)
  --help       this text`;

const args = process.argv.slice(2);
if (args.includes("--help")) {
  console.log(HELP);
  process.exit(0);
}
const runs = args[0] === "--runs" ? Number(args[1]) : 3;
if (!Number.isInteger(runs) || runs < 1 || args.length > 2 || (args.length > 0 && args[0] !== "--runs")) {
  console.error(HELP);
  process.exit(2);
}

type Outcome<T> = { ok: true; data: T } | { ok: false; error: { message: string } };
const must = async <T>(work: Promise<Outcome<T>>): Promise<T> => {
  const result = await work;
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};
const timed = async (work: () => Promise<unknown>) => {
  const start = performance.now();
  await work();
  return performance.now() - start;
};
const load = () => loadavg()[0]?.toFixed(1);
const report = (name: string, times: readonly number[], note = "") =>
  console.log(`${name}: ${times.map((time) => time.toFixed(time < 100 ? 1 : 0)).join(" / ")} ms (load ${load()})${note}`);
const measure = async (name: string, work: (run: number) => Promise<unknown>) => {
  const times: number[] = [];
  for (let run = 0; run < runs; run++) times.push(await timed(() => work(run)));
  report(name, times);
};

/** Folders of 1,000 files each in a folder, the folders included in the count. */
const fill = (storage: string, parent: string, entries: number, perFolder = 1000, name = "folder") => sql`
  WITH folder AS (SELECT gen_random_uuid() AS id, number FROM generate_series(1, ceil(${entries}::float8 / ${perFolder + 1})::int) number),
  folders AS (
    INSERT INTO files.entries (id, storage_id, parent_id, name) SELECT id, ${storage}::uuid, ${parent}::uuid, ${`${name} `} || number FROM folder
  ),
  file AS (
    SELECT gen_random_uuid() AS id, gen_random_uuid() AS version_id, folder.id AS parent_id, position FROM folder
    CROSS JOIN LATERAL generate_series(1, least(${perFolder}::int, ${entries}::int - (folder.number - 1) * ${perFolder + 1} - 1)) position
  ),
  files AS (
    INSERT INTO files.entries (id, storage_id, parent_id, name, version_id)
    SELECT id, ${storage}::uuid, parent_id, 'generated file ' || position || '.txt', version_id FROM file
  )
  INSERT INTO files.versions (entry_id, id, content_id, size, fingerprint)
  SELECT id, version_id, gen_random_uuid(), position, sha256(position::text::bytea) FROM file`;

const database = await useMigratedDatabase("files_measure");
try {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name) VALUES ('measured', 'local', 'user', 'Measured Person') RETURNING id`;
  const user = await accounts.users.get({ id: row!.id });
  if (!user) throw new Error("The person was not created");
  const authority: RequestAuthority = {
    actor: { kind: "user", user },
    accessSubject: { type: "user", userId: user.id },
    credentialKind: "session",
    scopes: [],
  };
  // Nobody signs in here, so the last question to the platform, two short statements for each change, is not in the times.
  const caller: StorageCaller = { authority, locale: "en", stillAdmitted: async () => ok() };
  const newStorage = async (name: string) => (await must(storagesService.create(caller, { name, icon: "folders", access: [] }))).id;
  const newFolder = async (parent: string, name: string) => (await must(createFolder(caller, parent, { name }))).id;
  const analyze = () => sql`ANALYZE files.entries, files.versions, files.storages, files.activity`;

  const storage = await newStorage("Large");
  const [large, wide, wider] = [await newFolder(storage, "Large"), await newFolder(storage, "1,000"), await newFolder(storage, "10,000")];
  await fill(storage, large, 99_000);
  // One folder inside, which holds all the files.
  await fill(storage, wide, 1001);
  await fill(storage, wider, 10_001, 10_000);
  await analyze();

  const pages = async (folder: string, each?: (folder: string) => Promise<void>) => {
    let cursor: string | undefined;
    do {
      const page = await must(listEntries(caller, folder, { limit: 200, cursor }));
      if (each) for (const entry of page.items) if (entry.type === "folder") await each(entry.id);
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
  };
  for (const [size, outer] of [
    ["1,000", wide],
    ["10,000", wider],
  ] as const) {
    const [inner] = (await must(listEntries(caller, outer, { limit: 1 }))).items;
    await measure(`List a folder with ${size} entries, first page of 200`, () => must(listEntries(caller, inner!.id, { limit: 200 })));
    await measure(`List a folder with ${size} entries, all pages`, () => pages(inner!.id));
  }
  await measure("Rename a folder with 99,000 entries in it", (run) => must(changeEntry(caller, large, { name: `Large ${run}` })));
  const [nested, shelves] = [
    await newFolder(storage, "Nested"),
    [await newFolder(storage, "Shelf 1"), await newFolder(storage, "Shelf 2")],
  ];
  await sql`
    INSERT INTO files.entries (id, storage_id, parent_id, name)
    SELECT gen_random_uuid(), ${storage}::uuid, ${nested}::uuid, 'folder ' || number FROM generate_series(1, 20000) number`;
  await analyze();
  await measure("Move a folder with 20,000 subfolders within its storage", (run) =>
    must(changeEntry(caller, nested, { folderId: shelves[run % 2] })),
  );
  const walk = (folder: string): Promise<void> => pages(folder, walk);
  await measure("Read a whole tree of 99,000 entries, page by page", () => walk(large));
  const counted: StorageCaller = {
    ...caller,
    authority: { ...authority, actor: { kind: "user", user: { ...user, roles: [...user.roles, "admin"] } } },
  };
  await measure("Count the files of a storage with 130,000 entries", () => must(storagesService.administration.usage(counted, storage)));

  await fill(storage, large, MAX_COPIED_ENTRIES - 99_001, 1000, "last folder");
  await analyze();
  const copies = await newStorage("Copies");
  await measure(`Copy a folder with ${MAX_COPIED_ENTRIES.toLocaleString("en")} entries`, (run) =>
    must(copyEntry(caller, large, { folderId: copies, name: `Copy ${run}` })),
  );

  const [left, right] = [await newStorage("Left"), await newStorage("Right")];
  const moving = await newFolder(left, "Moving");
  await fill(left, moving, MAX_MOVED_ENTRIES - 1);
  await analyze();
  const places = { "it leaves": left, "it goes to": right };
  /** Asks again and again until the move is over. Returns the longest time one request took. */
  const others = async (work: () => Promise<unknown>, running: () => boolean) => {
    let longest = 0;
    while (running()) longest = Math.max(longest, await timed(work));
    return longest;
  };
  const times: number[] = [];
  const waits = new Map<string, number[]>();
  for (let run = 0; run < runs; run++) {
    const [from, to] = run % 2 === 0 ? [left, right] : [right, left];
    places["it leaves"] = from;
    places["it goes to"] = to;
    let running = true;
    const probes = Object.entries(places).flatMap(([place, id]) => {
      let number = 0;
      return [
        [`create a folder in the storage ${place}`, () => must(createFolder(caller, id, { name: `during ${run} ${number++}` }))],
        [`list the storage ${place}`, () => must(listEntries(caller, id, { limit: 200 }))],
      ] as const;
    });
    const waiting = probes.map(async ([name, work]) => {
      const longest = await others(work, () => running);
      waits.set(name, [...(waits.get(name) ?? []), longest]);
    });
    times.push(
      await timed(async () => {
        await must(changeEntry(caller, moving, { folderId: to }));
        running = false;
      }),
    );
    await Promise.all(waiting);
    if ((await must(getEntry(caller, moving))).storageId !== to) throw new Error("The folder did not move");
  }
  report(`Move a folder with ${MAX_MOVED_ENTRIES.toLocaleString("en")} entries to another storage`, times);
  for (const [name, longest] of waits) report(`  longest wait of others to ${name}`, longest);
} finally {
  await sql.close();
  await database.drop();
}
