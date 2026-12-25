#!/usr/bin/env bun
/**
 * dev:instance — a development stack of its own for this checkout, beside any other on the same Docker host.
 *
 * `start` writes `.env` with a Compose project name, a prefix for the container names and free host ports, so that
 * every `dev:*` command in this checkout works on that stack only. `check` compares the running applications with the
 * checkout. `remove` deletes exactly this project's containers, volumes, networks and built images.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";
import { prepareDevNats } from "../apps/cloud/services/gateway-ops/scripts/dev-nats";
import { prepareDevAppKeys } from "./dev-app-keys";
import {
  COMPOSE_FILE,
  compose,
  composeIn,
  composeUpAndWait,
  ensureInfra,
  helpFor,
  INFRA_COMPOSE_FILE,
  resolveApps,
  shortName,
} from "./dev-cli";
import { prepareDevClickhouse } from "./dev-clickhouse";
import { prepareDevFilegate } from "./dev-filegate";
import { prepareDevRsql } from "./dev-rsql";

const root = realpathSync(join(import.meta.dir, ".."));
const envFile = join(root, ".env");
const marker = "# Written by `bun run dev:instance start`. Delete the stack with `bun run dev:instance remove`.";
const hash = createHash("sha256").update(root).digest("hex");
const project = `verify-${hash.slice(0, 8)}`;

/** Host ports of one instance, in the order they are numbered inside its block of ten. */
const portKeys = [
  "CLOUD_DEV_PORT",
  "CLOUD_DEV_POSTGRES_PORT",
  "CLOUD_DEV_VALKEY_PORT",
  "CLOUD_DEV_TEST_VALKEY_PORT",
  "CLOUD_DEV_NATS_PORT",
  "CLOUD_DEV_NATS_MONITOR_PORT",
  "CLOUD_DEV_CLICKHOUSE_PORT",
  "CLOUD_DEV_FILEGATE_PORT",
  "CLOUD_DEV_GOTENBERG_PORT",
  "CLOUD_DEV_COLLABORA_PORT",
] as const;

/** What every person needs: the entry point, sign-in, and the page that sign-in leads to. */
const everyStart = ["gateway", "core", "dashboard"];

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

const free = (port: number): boolean => {
  try {
    Bun.listen({ hostname: "127.0.0.1", port, socket: { data() {} } }).stop(true);
    return true;
  } catch {
    return false;
  }
};

/** Writes `.env` for a new instance. The folder decides where the search starts, so two checkouts rarely want the same ports. */
const create = () => {
  const first = Number.parseInt(hash.slice(8, 14), 16) % 200;
  const block = Array.from({ length: 200 }, (_, index) => 20_000 + ((first + index) % 200) * 10).find((base) =>
    portKeys.every((_, offset) => free(base + offset)),
  );
  if (block === undefined) stop("No free block of ten ports between 20000 and 21999.");
  const lines = [
    marker,
    `COMPOSE_PROJECT_NAME=${project}`,
    `CLOUD_DEV_NAME_PREFIX=${project}-`,
    ...portKeys.map((key, offset) => `${key}=${block + offset}`),
    `APP_URL=http://localhost:${block}`,
  ];
  writeFileSync(envFile, `${lines.join("\n")}\n`, { flag: "wx" });
};

/** Hands this checkout's own `.env` to Compose, also when the caller's shell sets other values. Stops at any other `.env`. */
const load = () => {
  const text = readFileSync(envFile, "utf8");
  if (!text.startsWith(marker)) stop("This checkout has an .env of its own. Use another worktree or clone for an instance.");
  const values = Object.fromEntries([...text.matchAll(/^([A-Z_]+)=(.*)$/gm)].map((match) => [match[1]!, match[2]!]));
  if (values.COMPOSE_PROJECT_NAME !== project) stop(`.env belongs to the instance of another folder (${values.COMPOSE_PROJECT_NAME}).`);
  Object.assign(process.env, values);
};

const start = async (apps: string[]) => {
  if (!existsSync(envFile)) create();
  load();
  const services = await resolveApps([...new Set([...everyStart, ...apps])]);
  await ensureInfra();
  await composeUpAndWait(["--build"], services);
  console.log(`✓ ${services.map(shortName).join(", ")} ready at ${process.env.APP_URL}`);
};

/** What an app's container holds of the checkout: the files `Dockerfile.dev` copies and `compose.dev.yml` mounts. */
export const containerPaths = (app: string) => [
  ...["package.json", "bun.lock", "bunfig.toml", "patches", "scripts/ci-install.ts", "tsconfig.base.json", "styles.css"],
  "packages",
  `apps/cloud/services/${app}`,
  ...(app === "gateway-ops" ? ["apps/cloud/services/gateway"] : []),
];

/** Runs inside a container: names every listed file that differs from the checksum the checkout has. */
const compare = `for (const [file, sum] of await Bun.stdin.json()) {
  const copy = Bun.file("/app/" + file);
  if (!(await copy.exists()) || new Bun.CryptoHasher("sha256").update(await copy.bytes()).digest("hex") !== sum) console.log(file);
}`;

const check = async () => {
  const commit = (await $`git -C ${root} log -1 --format=${"%h %s"}`.text()).trim();
  const changed = (await $`git -C ${root} status --porcelain`.text()).trim();
  console.log(`${process.env.APP_URL}\n${commit}${changed ? " + uncommitted changes" : ""}`);
  const ids = (await compose(["ps", "--status", "running", "-q"]).text()).trim().split("\n").filter(Boolean);
  let apps = 0;
  let failed = 0;
  for (const id of ids) {
    const [container] = (await $`docker inspect ${id}`.json()) as { State: { StartedAt: string }; Config: { Env: string[] } }[];
    const app = container!.Config.Env.find((entry) => entry.startsWith("APP_ID="))?.slice("APP_ID=".length);
    if (!app) continue;
    apps++;
    const files = (await $`git -C ${root} ls-files -z -co --exclude-standard -- ${containerPaths(app)}`.text())
      .split("\0")
      .filter((file) => file && existsSync(join(root, file)));
    const sums = files.map((file) => [
      file,
      createHash("sha256")
        .update(readFileSync(join(root, file)))
        .digest("hex"),
    ]);
    const input = new Response(JSON.stringify(sums));
    const [other] = (await $`docker exec -i ${id} bun -e ${compare} < ${input}`.text()).split("\n");
    const newer = files.find((file) => statSync(join(root, file)).mtimeMs > Date.parse(container!.State.StartedAt));
    const problem = other
      ? `has another version of ${other}: run \`bun run dev:rebuild ${app}\``
      : newer
        ? `started before ${newer} changed: run \`bun run dev:restart ${app}\``
        : "";
    if (problem) failed++;
    console.log(`${problem ? "✗" : "✓"} ${app} ${problem || "runs this checkout"}`);
  }
  if (!apps) stop("No application runs. Start them with `bun run dev:instance start <app...>`.");
  process.exit(failed ? 1 : 0);
};

const remove = async () => {
  // Compose reads these files before it removes anything, also for a stack that never started.
  await Promise.all([prepareDevAppKeys(), prepareDevClickhouse(), prepareDevRsql(), prepareDevFilegate(), prepareDevNats()]);
  await $`docker ${composeIn(COMPOSE_FILE)} --profile extra --profile runner down --volumes --rmi local`;
  await $`docker ${composeIn(INFRA_COMPOSE_FILE)} down --volumes --remove-orphans`;
  // Every rebuild leaves the image it replaced behind, without a name but with the project's label.
  await $`docker image prune --force --filter ${`label=com.docker.compose.project=${project}`}`.quiet();
  rmSync(envFile);
  console.log(`✓ removed ${project}`);
};

if (import.meta.main) {
  const [verb, ...rest] = process.argv.slice(2);
  if (verb === "start") await start(rest);
  else if ((verb === "check" || verb === "remove") && !rest.length) {
    if (!existsSync(envFile)) stop("This checkout has no instance. Run `bun run dev:instance start <app...>` first.");
    load();
    await (verb === "check" ? check() : remove());
  } else {
    helpFor("bun run dev:instance start <app...> | check | remove", [
      "A development stack of its own for this checkout: project name, container names, ports, database and volumes.",
      `start   build and start the infrastructure, ${everyStart.join(", ")} and the named apps, and wait until they are ready`,
      "check   compare the running apps with this checkout",
      "remove  delete this stack with its volumes and built images",
    ]);
    process.exit(verb === "--help" ? 0 : 1);
  }
}
