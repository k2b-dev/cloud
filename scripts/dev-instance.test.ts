import { expect, test } from "bun:test";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { containerPaths } from "./dev-instance";

type Run = { code: number; stderr: string; projects: string[] };
type Checkout = { env: string; run: (...args: string[]) => Promise<Run>; project: () => Promise<string> };

/** Two checkouts whose `docker` only writes down which project it was asked to act on. */
const checkouts = async (parent: string): Promise<[Checkout, Checkout]> => {
  const docker = join(parent, "docker");
  await writeFile(
    docker,
    '#!/bin/sh\necho "$COMPOSE_PROJECT_NAME $*" >> "$DOCKER_LOG"\ncase "$*" in *"config --services"*) printf "gateway\\napp-core\\napp-dashboard\\n" ;; esac\n',
  );
  await chmod(docker, 0o755);
  const log = join(parent, "docker.log");
  const checkout = async (name: string): Promise<Checkout> => {
    const root = join(parent, name);
    await mkdir(join(root, "apps/cloud/services/gateway-ops/scripts"), { recursive: true });
    const nats = "apps/cloud/services/gateway-ops/scripts/dev-nats.ts";
    await cp(new URL(`../${nats}`, import.meta.url).pathname, join(root, nats));
    await cp(import.meta.dir, join(root, "scripts"), { recursive: true });
    for (const folder of ["packages", "node_modules"]) await symlink(join(import.meta.dir, "..", folder), join(root, folder));
    const run = async (...args: string[]) => {
      await writeFile(log, "");
      // Another project in the caller's shell must not win over the checkout's own.
      const env = { ...process.env, PATH: `${parent}:${process.env.PATH}`, DOCKER_LOG: log, COMPOSE_PROJECT_NAME: "someone-else" };
      const child = Bun.spawn([process.execPath, "scripts/dev-instance.ts", ...args], { cwd: root, env, stdout: "pipe", stderr: "pipe" });
      const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text(), new Response(child.stdout).text()]);
      const projects = [...new Set((await readFile(log, "utf8")).split("\n").flatMap((line) => line.split(" ")[0] || []))];
      return { code, stderr, projects };
    };
    const env = join(root, ".env");
    return { env, run, project: async () => /^COMPOSE_PROJECT_NAME=(.+)$/m.exec(await readFile(env, "utf8"))![1]! };
  };
  return Promise.all([checkout("first"), checkout("second")]);
};

test("an instance starts and removes only the stack of its own checkout", async () => {
  const parent = await mkdtemp(join(tmpdir(), "cloud-dev-instance-"));
  try {
    const [first, second] = await checkouts(parent);
    for (const checkout of [first, second]) {
      const started = await checkout.run("start");
      expect(started).toMatchObject({ code: 0, projects: [await checkout.project()] });
    }
    expect(await first.project()).not.toBe(await second.project());

    // An .env copied from another checkout names that checkout's stack.
    const own = await readFile(second.env, "utf8");
    await writeFile(second.env, await readFile(first.env, "utf8"));
    expect(await second.run("remove")).toMatchObject({ code: 1, projects: [], stderr: expect.stringContaining("another folder") });
    // A developer's own .env belongs to the everyday stack.
    await writeFile(second.env, "APP_URL=https://cloud.dev.example\n");
    for (const verb of ["start", "check", "remove"])
      expect(await second.run(verb)).toMatchObject({ code: 1, projects: [], stderr: expect.stringContaining("an .env of its own") });

    await writeFile(second.env, own);
    const project = await second.project();
    expect(await second.run("remove")).toMatchObject({ code: 0, projects: [project] });
    expect(await Bun.file(second.env).exists()).toBe(false);
    expect(await Bun.file(first.env).exists()).toBe(true);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}, 30_000);

test("check compares everything an app's container takes from the checkout", async () => {
  const root = join(import.meta.dir, "..");
  const copied = (await readFile(join(root, "apps/cloud/Dockerfile.dev"), "utf8"))
    .split("\n")
    .filter((line) => line.startsWith("COPY "))
    .flatMap((line) => line.split(/\s+/).slice(1, -1))
    // The workspace's package.json files only serve the install, whose result bun.lock names.
    .filter((path) => !path.startsWith("--") && !path.includes("*"));
  const { services } = Bun.YAML.parse(await readFile(join(root, "apps/cloud/compose.dev.yml"), "utf8")) as {
    services: Record<string, { volumes?: string[] }>;
  };
  // Every app has its own folder there. The CLI and Speedtest run elsewhere.
  const shared = copied.filter((path) => !["apps/cloud/services/", "apps/cloud/cli/", "apps/speedtest/"].includes(path));
  expect(shared).toContain("bun.lock");
  for (const [service, { volumes = [] }] of Object.entries(services)) {
    const app = service.replace(/^app-/, "");
    // Compose counts the paths from the folder of its file.
    const mounted = volumes.flatMap((volume) => {
      const source = /^(\.[^:]*):\/app\//.exec(volume)?.[1];
      return source ? [posix.join("apps/cloud", source)] : [];
    });
    // The runner holds its code in its image. Every app has at least its own source mounted.
    if (service !== "runner") expect(mounted).toContain(`apps/cloud/services/${app}/src`);
    const missed = [...shared, ...mounted].filter(
      (path) => !containerPaths(app).some((covered) => `${path}/`.replace("//", "/").startsWith(`${covered}/`)),
    );
    expect({ service, missed }).toEqual({ service, missed: [] });
  }
});
