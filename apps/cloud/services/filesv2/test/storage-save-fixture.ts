import { createHash } from "node:crypto";
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sql } from "@k2b/cloud";
import type { RequestActor } from "@k2b/cloud/server";
import { accounts, coreSettings, serviceAccountCredentials, serviceAccounts } from "@k2b/cloud/services";
import { Filegate, type RootClient } from "@k2b/filegate";
import { Hono } from "hono";
import { installFirstPartyModules } from "../../../cli/test/fixtures/first-party";
import api from "../src/api";
import { migrate } from "../src/migrate";
import { publicApi } from "../src/public";
import { filesService as service } from "../src/service";
import { S3_ROOT, S3RootClient } from "../src/service/s3-root";
import { activityFilegate } from "./activity-filegate";
import { testCall } from "./files-call";
import { assertPrivateDatabase } from "./private-database";

const repoRoot = resolve(import.meta.dir, "../../../../..");
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
type Person = Extract<RequestActor, { kind: "user" }>;
type Intercept = (request: Request, url: URL) => Response | undefined | Promise<Response | undefined>;
export type CommandResult = { exitCode: number; stdout: string; stderr: string };

/**
 * A Cloud with both stores and the real `cld` command beside it: Files answers over HTTP with its own accounts, keys,
 * database, file server and bucket, and a test can step in front of single requests.
 */
export async function savedCloud(fileServerOf: () => ReturnType<typeof activityFilegate> = activityFilegate) {
  await assertPrivateDatabase();
  await migrate();
  const prefix = `storage-save-${Bun.randomUUIDv7()}`;
  const directory = await mkdtemp(join(tmpdir(), "files-storage-save-"));
  const plugins = join(directory, "plugins");
  await installFirstPartyModules(plugins, ["filesv2"]);
  const gateway = await fileServerOf();
  const fileServer = new Filegate({ baseUrl: gateway.url, token: gateway.token, transferBaseUrl: gateway.url });
  const root: RootClient = fileServer.root("cloud");
  const unindexed: RootClient = fileServer.root("freeipa");
  await root.mkdir(prefix, { ownership: { dirMode: "0700" } });
  let nextUnixId = 200_100;
  const person = async (uid: string, admin = false): Promise<Person> => {
    const number = nextUnixId++;
    const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,provider,profile,admin,display_name)
      VALUES(${uid},'local','user',${admin},${uid}) RETURNING id`;
    const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups(cn,name,provider,gid_number)
      VALUES(${`local:${uid}-private`},${`${uid}-private`},'local',${number}) RETURNING id`;
    await sql`INSERT INTO auth.personal_groups(group_id,owner_id,group_name,gid_number)
      VALUES(${group!.id}::uuid,${user!.id}::uuid,${`${uid}-private`},${number})`;
    await sql`INSERT INTO auth.user_posix(user_id,managed_by,uid_number,primary_gid_number,primary_group_id,home_directory,login_shell)
      VALUES(${user!.id}::uuid,'local',${number},${number},${group!.id}::uuid,${`/home/${uid}`},'/bin/bash')`;
    const stored = await accounts.users.get({ id: user!.id });
    if (!stored) throw new Error("Missing person fixture");
    return { kind: "user", user: stored };
  };
  const group = async (name: string, members: Person[]) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.groups(cn,name,provider,gid_number)
      VALUES(${`local:${name}`},${name},'local',${nextUnixId++}) RETURNING id`;
    for (const member of members)
      await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${member.user.id}::uuid,${row!.id}::uuid)`;
    return { id: row!.id, name };
  };
  const keyHolders = new Map<string, string>();
  const key = async (owner: Person, scopes: string[]) => {
    let holder = keyHolders.get(owner.user.id);
    if (!holder) {
      const account = await serviceAccounts.createUserDelegated({ name: `Keys of ${owner.user.uid}`, delegatedUserId: owner.user.id });
      if (!account.ok) throw new Error(account.error.code);
      holder = account.data.id;
      keyHolders.set(owner.user.id, holder);
    }
    const created = await serviceAccountCredentials.createApiToken({ serviceAccountId: holder, name: "Fixture", scopes });
    if (!created.ok) throw new Error(created.error.message);
    return created.data.token;
  };
  await coreSettings.set(
    "linux.identity_config",
    JSON.stringify({ enabled: true, rangeStart: 200_000, rangeEnd: 201_000, homeTemplate: "/home/{username}", loginShell: "/bin/bash" }),
  );
  const admin = await person("save-admin", true);
  const adminKey = await key(admin, ["admin"]);

  let intercept: Intercept | undefined;
  const requests: string[] = [];
  const routes = new Hono().route("/api/filesv2", api).route("/share/filesv2", publicApi);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 60,
    maxRequestBodySize: 64 * 1024 * 1024,
    async fetch(request, bun) {
      const url = new URL(request.url);
      requests.push(`${request.method} ${url.pathname}`);
      return (await intercept?.(request, url)) ?? routes.fetch(request, bun);
    },
  });
  await coreSettings.set("app.url", server.url.origin);
  const call = () => testCall(admin);
  const area = { enabled: true, prefix, homes: "users", groups: "groups", archive: "archive", autoCreate: false };
  /** The operator's choice of where new storage goes. `unindexed` is the root that the file server reads anew for each listing. */
  const newStorage = (target: "filegate" | "s3" | "unindexed") =>
    service.saveConfiguration(call(), {
      url: gateway.url,
      token: gateway.token,
      activityRetentionDays: 365,
      cloud: {
        ...area,
        root: target === "unindexed" ? "freeipa" : "cloud",
        autoArchive: false,
        newStorage: target === "s3" ? "s3" : "filegate",
      },
      freeipa: { ...area, enabled: false, root: "freeipa" },
      collabora: { url: "", internalUrl: "", wopiOrigin: "", documentFormat: "odf" },
    });
  await newStorage("filegate");

  const environment = (locale = "en") => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      CLD_CONFIG: join(directory, `config-${Bun.randomUUIDv7()}.json`),
      CLD_LOCALE: locale,
      XDG_CONFIG_HOME: plugins,
    };
    delete env.CLD_TOKEN;
    delete env.CLD_SERVER;
    return env;
  };
  const start = (args: string[], options: { token?: string; locale?: string } = {}) => {
    const child = Bun.spawn({
      cmd: [
        process.execPath,
        "--no-env-file",
        "run",
        "apps/cloud/cli/src/index.ts",
        "--server",
        server.url.origin,
        "--token",
        options.token ?? adminKey,
        "filesv2",
        ...args,
      ],
      cwd: repoRoot,
      env: environment(options.locale),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const finished: Promise<CommandResult> = Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]).then(([exitCode, stdout, stderr]) => ({ exitCode, stdout, stderr }));
    return { child, finished };
  };
  const cld = (args: string[], options?: { token?: string; locale?: string }) => start(args, options).finished;
  return {
    admin,
    adminKey,
    call,
    cld,
    directory,
    group,
    key,
    newStorage,
    person,
    prefix,
    /** Files itself, for a test that changes a request before it arrives. */
    fetch: (request: Request) => Promise.resolve(routes.fetch(request)),
    requests,
    /** The two stores themselves, past every check of Files. */
    stores: { filegate: root, unindexed, s3: new S3RootClient(S3_ROOT) },
    /** Runs a script of the documentation, with the real `cld` for its profile `work`. */
    async script(source: string, ...args: string[]): Promise<CommandResult> {
      const bin = await mkdtemp(join(directory, "bin-"));
      await writeFile(join(bin, "script.sh"), source);
      const command = `${process.execPath} --no-env-file run apps/cloud/cli/src/index.ts --server ${server.url.origin} --token ${adminKey}`;
      await writeFile(
        join(bin, "cld"),
        `#!/bin/sh\n[ "$1 $2" = "--profile work" ] || exit 9\nshift 2\ncd ${repoRoot} && exec ${command} "$@"\n`,
      );
      await chmod(join(bin, "cld"), 0o755);
      const child = Bun.spawn({
        cmd: ["bash", join(bin, "script.sh"), ...args],
        env: { ...environment(), PATH: `${bin}:${process.env.PATH}` },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      return { exitCode, stdout, stderr };
    },
    server,
    start,
    /** Runs `during` while `handler` sees every request first. */
    async intercepting<T>(handler: Intercept, during: () => Promise<T>): Promise<T> {
      intercept = handler;
      try {
        return await during();
      } finally {
        intercept = undefined;
      }
    },
    async stop() {
      await server.stop(true);
      await root.remove(prefix, true).catch(() => undefined);
      await unindexed.remove(prefix, true).catch(() => undefined);
      await gateway.stop();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
export type SavedCloud = Awaited<ReturnType<typeof savedCloud>>;

/** A tree by path: the SHA-256 of a file, null for a folder. */
export type Tree = Map<string, string | null>;
export const contentHash = (content: string | Uint8Array) => sha256(typeof content === "string" ? Buffer.from(content) : content);
/** Fills a folder of a store and returns what a save must bring back. */
export async function fillStore(
  store: Pick<RootClient, "mkdir" | "put">,
  place: string,
  entries: Record<string, string | Uint8Array | null>,
): Promise<Tree> {
  const tree: Tree = new Map();
  const paths = Object.keys(entries).sort();
  for (const path of paths) {
    const segments = path.split("/");
    for (let depth = 1; depth <= segments.length; depth++) {
      const folder = segments.slice(0, depth).join("/");
      if (tree.has(folder) || (depth === segments.length && entries[path] !== null)) continue;
      await store.mkdir(`${place}/${folder}`);
      tree.set(folder, null);
    }
  }
  const files = paths.filter((path) => entries[path] !== null);
  await Promise.all(
    Array.from({ length: 16 }, async () => {
      for (let path = files.shift(); path !== undefined; path = files.shift()) {
        const content = entries[path]!;
        const bytes = typeof content === "string" ? Buffer.from(content) : content;
        await store.put(`${place}/${path}`, new Blob([new Uint8Array(bytes)]));
        tree.set(path, contentHash(bytes));
      }
    }),
  );
  return tree;
}

export async function localTree(folder: string): Promise<Tree> {
  const tree: Tree = new Map();
  const walk = async (path: string) => {
    for (const entry of await readdir(join(folder, path), { withFileTypes: true })) {
      const child = path ? `${path}/${entry.name}` : entry.name;
      tree.set(child, entry.isDirectory() ? null : sha256(await readFile(join(folder, child))));
      if (entry.isDirectory()) await walk(child);
    }
  };
  await walk("");
  return tree;
}
/** The commands on the operations page, block by block. */
export async function pageCommands(): Promise<string[]> {
  const page = await readFile(join(repoRoot, "apps/cloud/docs/docs/en/operations/files-save-before-update.md"), "utf8");
  return [...page.matchAll(/^```bash\n([\s\S]*?)^```/gm)].map((block) => block[1]!);
}
/** The script on the operations page whose first lines name it. */
export async function pageScript(name: string): Promise<string> {
  const found = (await pageCommands()).filter((text) => text.includes(`# Usage: ./${name} `));
  if (found.length !== 1) throw new Error(`The page has ${found.length} scripts named ${name}`);
  return found[0]!;
}
/** The list of a save, read without the command's own reader. */
export async function listedTree(folder: string): Promise<{ tree: Tree; missing: string[] }> {
  const lines = (await readFile(join(folder, "list.jsonl"), "utf8")).trimEnd().split("\n").slice(1);
  const tree: Tree = new Map();
  const missing: string[] = [];
  for (const line of lines) {
    const entry: { type: string; path: string; sha256?: string } = JSON.parse(line);
    if (entry.type === "missing") missing.push(entry.path);
    else tree.set(entry.path, entry.sha256 ?? null);
  }
  return { tree, missing };
}
export const sorted = (tree: Tree) => [...tree].sort(([a], [b]) => (a < b ? -1 : 1));
