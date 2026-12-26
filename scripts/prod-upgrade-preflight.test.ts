import { beforeAll, describe, expect, spyOn, test } from "bun:test";
import { chmod, cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import cloudPackage from "../packages/cloud/package.json";
import {
  assessComposeProject,
  assessFleetState,
  assessImages,
  type FleetResourceReport,
  findReleaseMismatches,
  isImmutableImage,
  main,
  parseArguments,
  parseFleetInventory,
} from "./prod-upgrade-preflight";

const scriptSource = await Bun.file(new URL("./prod-upgrade-preflight.ts", import.meta.url)).text();
const syncVersion = cloudPackage.dependencies["@k2b/sync"];
const app = {
  id: "core",
  name: "Core",
  icon: "cloud",
  description: "Core",
  baseUrl: "http://core:3000",
  routes: ["/"],
  runtime: { version: "1.2.3", release: "sha-aabbccd", syncVersion },
};
const report: FleetResourceReport = {
  appId: "core",
  result: {
    health: { state: "ready", connection: "connected", pendingResources: 0, driftedResources: 0 },
    resources: [{ namespace: "prod", kind: "job", id: "jobs", owner: "core", state: "ready", detail: { deadLetters: 0 } }],
  },
};
const assess = (overrides: Partial<Parameters<typeof assessFleetState>[0]> = {}) =>
  assessFleetState({
    apps: [app],
    reports: [report],
    expectedAppIds: ["core"],
    expectedRelease: "sha-aabbccd",
    expectedNamespace: "prod",
    ...overrides,
  });

describe("production v6 fleet preflight", () => {
  test("uses only the Core inventory and resource broker with no mutation commands", () => {
    expect(scriptSource).not.toMatch(/"(?:POST|PUT|DELETE|PATCH)"/);
    expect(scriptSource).not.toMatch(/"docker",\s*"compose"[^\n]+"(?:up|down|pull|stop|restart)"/);
    expect(scriptSource).toContain('"/api/admin/sync"');
    expect(scriptSource).not.toContain('"/api/apps"');
  });
  test("passes a complete ready fleet on the expected release and namespace", () => {
    expect(assess()).toEqual([]);
    expect(assess({ expectedRelease: "v1.2.3" })).toEqual([]);
  });
  test("missing app registration cannot produce a successful partial fleet report", () => {
    expect(assess({ expectedAppIds: ["core", "mail"] })).toContain("Expected app mail is missing from the live registry.");
    expect(assess({ apps: [], reports: [], expectedAppIds: [] })).toContain("Core reports no registered apps.");
    expect(assess({ reports: [] })).toContain("core has no Sync resource report.");
  });
  test("blocks an old-only fleet and unavailable app diagnostics", () => {
    expect(assess({ apps: [{ ...app, runtime: { ...app.runtime, syncVersion: "5.9.1" } }] })).toContain(
      `core does not report @k2b/sync ${syncVersion}.`,
    );
    expect(assess({ reports: [{ appId: "core", result: null, error: "HTTP 503" }] })).toContain("core: HTTP 503");
  });
  test("blocks disconnected health, drift, wrong namespace and dead letters", () => {
    const failures = assess({
      reports: [
        {
          appId: "core",
          result: {
            health: { state: "degraded", connection: "reconnecting", pendingResources: 1, driftedResources: 1 },
            resources: [{ namespace: "development", kind: "job", id: "jobs", owner: "core", state: "drifted", detail: { deadLetters: 2 } }],
          },
        },
      ],
    });
    expect(failures).toHaveLength(4);
    expect(failures.join(" ")).toContain("2 dead letters require review");
  });
  test("finds missing and unexpected runtime releases", () => {
    expect(findReleaseMismatches([app, { ...app, id: "old", runtime: undefined }], "sha-other")).toEqual([
      "core=sha-aabbccd",
      "old=unknown",
    ]);
    // An image names its version, a release tag the same version with a "v"; an app from before versions stays unknown.
    const unversioned = { ...app, id: "old", runtime: { release: "sha-aabbccd", syncVersion } };
    expect(findReleaseMismatches([app, unversioned], "v1.2.4")).toEqual(["core=v1.2.3", "old=unknown"]);
    expect(findReleaseMismatches(parseFleetInventory({ apps: [app] }), "v1.2.3")).toEqual([]);
  });
  test("accepts every immutable tag the deployment files and the guides name, and no moving one", async () => {
    const guides = await Promise.all(
      [
        "apps/cloud/deploy/.env.prod.example",
        "apps/cloud/docs/docs/en/operations/build-and-deploy.md",
        "apps/cloud/docs/docs/en/contributing/release-process.md",
      ].map((file) => Bun.file(new URL(`../${file}`, import.meta.url)).text()),
    );
    const documented = guides.map((text) =>
      [...text.matchAll(/\bCLOUD_IMAGE_TAG=([\w.-]+)/g)].map((match) => (match[1] ?? "").replace("X.Y.Z", "1.2.3")),
    );
    for (const tags of documented) expect(tags.length).toBeGreaterThan(0);
    const previous = process.env.CLOUD_IMAGE_TAG;
    const errors: unknown[] = [];
    const error = spyOn(console, "error").mockImplementation((message) => void errors.push(message));
    const refused = "CLOUD_IMAGE_TAG must be a release tag (vX.Y.Z) or an immutable sha-<commit> tag.";
    // Without the Core address the command stops right after the tag, before it touches Docker or the network.
    const connection = ["CLOUD_CORE_URL", "CLOUD_ADMIN_TOKEN", "SYNC_NAMESPACE"].map((name) => [name, process.env[name]] as const);
    try {
      for (const [name] of connection) process.env[name] = "";
      const answer = async (tag: string) => {
        process.env.CLOUD_IMAGE_TAG = tag;
        errors.length = 0;
        expect(await main([])).toBe(1);
        return errors[0];
      };
      for (const tag of [...documented.flat(), "v0.98.0", "sha-0123456789ab"]) expect([tag, await answer(tag)]).not.toEqual([tag, refused]);
      for (const tag of ["latest", "main", "v1", "v1.2", "0.98.0", "sha-xyz", "sha-0123456789ab-dirty"])
        expect([tag, await answer(tag)]).toEqual([tag, refused]);
    } finally {
      error.mockRestore();
      for (const [name, value] of [...connection, ["CLOUD_IMAGE_TAG", previous] as const])
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
  });
  test("compares Cloud's images only: Postgres and NATS of the same project have their own versions", () => {
    const infrastructure = ["postgres:18.1", "nats:2.12.2-alpine", "registry.example:5000/acme/inventory:7"];
    const release = [
      "ghcr.io/k2b-dev/cloud-core:v1.2.3",
      "ghcr.io/k2b-dev/cloud-app-mail:v1.2.3",
      "mirror.example:5000/cloud-gateway:v1.2.3",
    ];
    const images = [...release, ...infrastructure];
    expect(assessImages({ configured: images, running: images, expectedTag: "v1.2.3" })).toEqual([]);
    expect(assessImages({ configured: images, running: infrastructure, expectedTag: "v1.2.3" })).toEqual([
      "Production Compose has no running Cloud containers; live readiness is unverified.",
    ]);
    const old = "ghcr.io/k2b-dev/cloud-app-mail:v1.2.2";
    expect(assessImages({ configured: images, running: [release[0]!, old, "postgres:18.1"], expectedTag: "v1.2.3" })).toEqual([
      `Running Cloud containers do not use v1.2.3 or a digest: ${old}`,
      "Running Cloud containers use mixed image tags: v1.2.2, v1.2.3",
    ]);
    expect(assessImages({ configured: infrastructure, running: [], expectedTag: "v1.2.3" })[0]).toBe(
      "Production Compose rendered no Cloud images.",
    );
  });
  test("reads the production file of this checkout unless --compose files are given", async () => {
    const { composeFiles, projectOnly } = parseArguments([]);
    expect({ composeFiles, projectOnly }).toEqual({ composeFiles: ["apps/cloud/deploy/compose.prod.yml"], projectOnly: false });
    expect(await Bun.file(new URL(`../${composeFiles[0]}`, import.meta.url)).exists()).toBeTrue();
    expect(parseArguments(["--compose", "a.yml", "--project-only", "--compose=b.yml"])).toEqual({
      composeFiles: ["a.yml", "b.yml"],
      projectOnly: true,
    });
    expect(() => parseArguments(["--compose"])).toThrow("--compose requires a file path.");
    expect(() => parseArguments(["--up"])).toThrow("Unknown argument --up.");
  });
  test("accepts the expected tag or a digest as immutable image references", () => {
    expect(isImmutableImage("ghcr.io/k2b-dev/cloud-core:sha-aabbccd", "sha-aabbccd")).toBe(true);
    expect(isImmutableImage(`ghcr.io/k2b-dev/cloud-core@sha256:${"a".repeat(64)}`, "sha-aabbccd")).toBe(true);
    expect(isImmutableImage("ghcr.io/k2b-dev/cloud-core:sha-other", "sha-aabbccd")).toBe(false);
    expect(isImmutableImage("ghcr.io/k2b-dev/cloud-core:latest", "sha-aabbccd")).toBe(false);
  });
});

describe("the Compose project of an installation", () => {
  const route = "Host(`cloud.example.com`)";
  const container = (project: string, state = "running", image = "ghcr.io/k2b-dev/cloud-gateway:v1.2.3") => ({
    project,
    service: image.includes("cloud-gateway") ? "gateway" : "db",
    state,
    image,
    route: image.includes("cloud-gateway") ? route : "",
    folder: "/srv/cloud",
  });
  const assessProject = (overrides: Partial<Parameters<typeof assessComposeProject>[0]>) =>
    assessComposeProject({
      project: "deploy",
      named: false,
      envFile: "apps/cloud/deploy/.env",
      configuredVolumes: ["postgres"],
      containers: [],
      volumes: [],
      ...overrides,
    });
  const volumesOf = (...projects: string[]) => projects.map((project) => ({ project, volume: "postgres" }));

  test("stops when the name comes from the folder and Cloud is here under another one", () => {
    // The seven states in which an earlier version passed: the empty installation runs, stands, was removed or never ran.
    const states: [string, Partial<Parameters<typeof assessComposeProject>[0]>][] = [
      ["the known one runs", { containers: [container("cloud")] }],
      ["the known one stands", { containers: [container("cloud", "exited")] }],
      ["the known one was removed", { volumes: volumesOf("cloud") }],
      ["the known one stands, the empty one runs", { containers: [container("cloud", "exited"), container("deploy")] }],
      ["the known one was removed, the empty one runs", { containers: [container("deploy")], volumes: volumesOf("cloud", "deploy") }],
      ["both stand", { containers: [container("cloud", "exited"), container("deploy", "exited")], volumes: volumesOf("cloud", "deploy") }],
      ["both run, the gateway of the empty one stands", { containers: [container("cloud"), container("deploy", "exited")] }],
      ["both were removed", { volumes: volumesOf("cloud", "deploy") }],
      [
        "the known one was removed, the empty one never ran",
        { containers: [container("deploy", "created")], volumes: volumesOf("cloud", "deploy") },
      ],
      [
        "the known one was removed, other software has the name of the folder",
        { containers: [container("deploy", "running", "postgres:17")], volumes: volumesOf("cloud", "deploy") },
      ],
    ];
    for (const [state, input] of states) {
      const { failure } = assessProject(input);
      expect(failure, state).toContain('Nothing sets the name of this Compose project, so Compose takes "deploy" from the folder.');
      expect(failure, state).toContain('If your data is in "cloud", set COMPOSE_PROJECT_NAME=cloud in apps/cloud/deploy/.env and run');
    }
  });

  test("stops when the name is set, but only another project has an installation", () => {
    const wrong = (input: Partial<Parameters<typeof assessComposeProject>[0]>) =>
      assessProject({ project: "cluod", named: true, ...input });
    for (const input of [
      { containers: [container("cloud")] },
      { containers: [container("cloud", "exited"), container("cluod", "created")] },
      { volumes: volumesOf("cloud") },
    ]) {
      const { failure } = wrong(input);
      expect(failure).toContain('Starting "cluod" would create a second, empty installation');
      expect(failure).toContain('If your data is in "cloud", set COMPOSE_PROJECT_NAME=cloud in apps/cloud/deploy/.env and run');
    }
  });

  test("names what to set when several other projects or the current one can be right", () => {
    const { failure: several } = assessProject({ volumes: volumesOf("cloud", "old") });
    expect(several).toContain('If your data is in "cloud" or "old", set COMPOSE_PROJECT_NAME in apps/cloud/deploy/.env to that name');
    expect(several).toContain("If you want a separate installation, set a name of its own there");
    const { failure: both } = assessProject({ volumes: volumesOf("cloud", "deploy") });
    expect(both).toContain('If your data is in "deploy", set COMPOSE_PROJECT_NAME=deploy there.');
  });

  test("passes a set name that has an installation, and names the other one", () => {
    const kept = (input: Partial<Parameters<typeof assessComposeProject>[0]>) => assessProject({ project: "cloud", named: true, ...input });
    for (const input of [
      // After an `up` by mistake was put right, and beside other software with a volume of the same name.
      { containers: [container("cloud"), container("deploy", "exited")] },
      { containers: [container("deploy", "created")], volumes: volumesOf("cloud", "deploy") },
      { volumes: volumesOf("cloud", "deploy") },
    ]) {
      const { failure, note } = kept(input);
      expect(failure).toBeUndefined();
      expect(note).toContain('"deploy"');
      expect(note).toContain("If your data is there, do not start, but set COMPOSE_PROJECT_NAME=deploy in");
    }
    expect(kept({ volumes: volumesOf("cloud") })).toEqual({});
  });

  test("says so when the files name no volumes and it cannot tell", () => {
    const volumes = volumesOf("traefik");
    for (const named of [true, false]) {
      const { failure } = assessProject({ named, configuredVolumes: [], volumes });
      expect(failure).toContain('cannot tell whether the volumes of "traefik" belong');
      expect(failure).toContain('if "deploy" is your installation or a new one, start it without this check');
    }
    expect(assessProject({ configuredVolumes: [] })).toEqual({});
  });

  test("passes with a note when the files name no volumes, the name is not set and Cloud has containers", () => {
    const volumes = [{ project: "traefik", volume: "certs" }];
    for (const state of ["running", "exited"]) {
      const containers = [container("deploy", state)];
      const { failure, note } = assessProject({ configuredVolumes: [], volumes, containers });
      expect(failure).toBeUndefined();
      expect(note).toContain('Compose project "deploy" has Cloud containers here');
      expect(note).toContain('cannot tell whether the volumes of "traefik" belong');
      expect(note).toContain("Name every Compose file that you start with --compose.");
      // The name is set, the files name volumes of their own, or no other project has volumes.
      expect(assessProject({ configuredVolumes: [], volumes, containers, named: true })).toEqual({});
      expect(assessProject({ volumes, containers })).toEqual({});
      expect(assessProject({ configuredVolumes: [], volumes: volumesOf("deploy"), containers })).toEqual({});
    }
  });

  test("knows an installation with image names of its own", () => {
    const own = (project: string, service: string) => ({ ...container(project, "running", "registry.example.com/my:1"), service });
    expect(assessProject({ containers: [own("cloud", "app-core"), own("cloud", "gateway")] }).failure).toContain('as "cloud"');
    // A gateway without Core beside it is other software.
    expect(assessProject({ containers: [own("shop", "gateway")] })).toEqual({});
  });

  test("passes when the name was kept, for copied files, and on a new host", () => {
    for (const project of ["cloud", "my-copied-folder"])
      for (const state of ["running", "exited"])
        expect(assessProject({ project, containers: [container(project, state)], volumes: volumesOf(project) })).toEqual({});
    expect(assessProject({})).toEqual({});
    // Other software and Cloud's standalone sites are no installation.
    const notes = container("notes", "running", "ghcr.io/k2b-dev/cloud-notes:v1.2.3");
    expect(assessProject({ containers: [notes, container("db", "running", "postgres:17")] })).toEqual({});
  });

  test("reports two installations that serve the same address, and accepts two separate ones", () => {
    const other = container("cloud");
    expect(assessProject({ named: true, containers: [other, container("deploy")] }).failure).toContain(
      `Compose projects "deploy" and "cloud" both serve ${route}`,
    );
    const staging = { ...other, route: "Host(`staging.example.com`)" };
    for (const named of [true, false])
      for (const state of ["running", "exited"])
        expect(assessProject({ named, containers: [staging, container("deploy", state)], volumes: volumesOf("cloud", "deploy") })).toEqual(
          {},
        );
  });
});

// The real command and the real Compose decide which values count; only what is on the host is made up.
const composeCli =
  Boolean(process.env.CI) || Bun.spawnSync(["docker", "compose", "version"], { stdout: "ignore", stderr: "ignore" }).success;
describe.skipIf(!composeCli)("the command beside a real Compose", () => {
  const cloud = "COMPOSE_PROJECT_NAME=cloud\n";
  const own =
    "services: { app-core: { image: ghcr.io/k2b-dev/cloud-core:v1.2.3, env_file: ./core.env, volumes: [postgres:/data] } }\nvolumes: { postgres: {} }\n";
  type Case = {
    top?: string;
    deploy?: string;
    copy?: string;
    shell?: Record<string, string>;
    projects: string;
    file?: string;
    args?: string[];
  };

  // The first start loads Compose from the disk, which on a fresh runner can take longer than a test may.
  beforeAll(async () => {
    // `docker` waits for its plugin through a SIGTERM, so only SIGKILL ends a slow start in time for the message below.
    const child = Bun.spawn(["docker", "compose", "version"], {
      stdout: "ignore",
      stderr: "inherit",
      timeout: 30_000,
      killSignal: "SIGKILL",
    });
    if ((await child.exited) !== 0)
      throw new Error(
        `The first start of \`docker compose\`, which loads the program from the disk, ${child.signalCode ? "took more than 30 s" : "failed, see above"}.`,
      );
  }, 35_000);

  /** Runs the command in a checkout that has these `.env` files, next to a copy of the installation in another folder. */
  const preflight = async (input: Case) => {
    const parent = await mkdtemp(join(tmpdir(), "cloud-preflight-"));
    try {
      const checkout = join(parent, "checkout");
      const deploy = join(checkout, "apps/cloud/deploy");
      const copy = join(parent, "copy");
      const bin = join(parent, "bin");
      for (const folder of [deploy, copy, bin]) await mkdir(folder, { recursive: true });
      const source = join(import.meta.dir, "..");
      await cp(import.meta.dir, join(checkout, "scripts"), { recursive: true });
      await cp(join(source, "package.json"), join(checkout, "package.json"));
      for (const path of ["packages", "node_modules", "apps/cloud/services"]) await symlink(join(source, path), join(checkout, path));
      await writeFile(join(checkout, "shared.yml"), "services: { extra: { image: redis:8 } }\n");
      for (const folder of [deploy, copy]) {
        await writeFile(join(folder, "compose.prod.yml"), input.file ?? own);
        await writeFile(join(folder, "core.env"), "A=b\n");
        await writeFile(join(folder, "near.yml"), "services: { extra: { image: redis:8 } }\n");
      }
      for (const [folder, text] of [
        [checkout, input.top],
        [deploy, input.deploy],
        [copy, input.copy],
      ] as const)
        if (text !== undefined) await writeFile(join(folder, ".env"), text);
      await writeFile(
        join(bin, "docker"),
        `#!/bin/sh\ncase "$1" in\n  compose) exec "${Bun.which("docker")}" "$@" ;;\n  volume) for name in $PROJECTS; do printf '%s\\tpostgres\\n' "$name"; done ;;\nesac\n`,
      );
      await chmod(join(bin, "docker"), 0o755);
      const shell = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:COMPOSE_|CLOUD_|SYNC_NAMESPACE$)/.test(name)));
      const files = input.copy === undefined ? [] : ["--compose", join(copy, "compose.prod.yml")];
      const child = Bun.spawn([process.execPath, "run", "release:preflight", ...(input.args ?? ["--project-only"]), ...files], {
        cwd: checkout,
        env: { ...shell, ...input.shell, PATH: `${bin}:${process.env.PATH}`, PROJECTS: input.projects },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      const output = `${stdout}${stderr}`;
      return {
        project: /^Compose project: (.*)$/m.exec(output)?.[1],
        passed: code === 0,
        unnamed: output.includes("Nothing sets the name"),
      };
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  };
  const named = { project: "cloud", passed: true, unnamed: false };
  const fromFolder = { project: "deploy", passed: false, unnamed: true };
  const projects = "cloud deploy";

  test.each<[string, Case, Awaited<ReturnType<typeof preflight>>]>([
    [
      "a copy without a name beside a checkout with one",
      { deploy: cloud, copy: "CLOUD_HOST=a.example\n", projects: "cloud staging" },
      { project: "copy", passed: false, unnamed: true },
    ],
    [
      "a copy with a name of its own beside a checkout with another one",
      { deploy: cloud, copy: "COMPOSE_PROJECT_NAME=staging\n", projects: "staging" },
      { project: "staging", passed: true, unnamed: false },
    ],
    ["a name in the .env beside the files", { deploy: cloud, projects }, named],
    ["a name with a variable", { deploy: "A=clo\nCOMPOSE_PROJECT_NAME=${A}ud\n", projects }, named],
    ["a name in the shell", { shell: { COMPOSE_PROJECT_NAME: "cloud" }, projects }, named],
    ["a name in the Compose file", { file: `name: cloud\n${own}`, projects }, named],
    ["a name that is also the folder's", { file: `name: deploy\n${own}`, projects }, { project: "deploy", passed: true, unnamed: false }],
    ["a name only in the .env of the top folder", { top: cloud, projects }, fromFolder],
    ["an empty value before another line", { deploy: "COMPOSE_PROJECT_NAME=\nCLOUD_HOST=a.example\n", projects }, fromFolder],
    ["an empty value in quotes", { deploy: 'COMPOSE_PROJECT_NAME=""\n', projects }, fromFolder],
    ["an empty value in the shell", { deploy: cloud, shell: { COMPOSE_PROJECT_NAME: "" }, projects }, fromFolder],
    ...(["../../../shared.yml", "./near.yml"] as const).flatMap((path): [string, Case, typeof named][] => [
      [
        `a file that extends ${path}`,
        {
          deploy: cloud,
          file: `${own.replace("services: {", `services: { extra: { extends: { file: ${path}, service: extra } },`)}`,
          projects,
        },
        named,
      ],
      [`a file that includes ${path}`, { deploy: cloud, file: `include: ["${path}"]\n${own}`, projects }, named],
    ]),
  ])("%s", async (_, input, expected) => {
    expect(await preflight(input)).toEqual(expected);
  });

  test("replaces variables in the values of the .env, as Compose does", async () => {
    const asked: string[] = [];
    const core = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request) => {
        asked.push(`${new URL(request.url).pathname} ${request.headers.get("authorization")}`);
        return new Response(null, { status: 503 });
      },
    });
    try {
      const values = `CLOUD_HOST=127.0.0.1:${core.port}\nCLOUD_CORE_URL=http://\${CLOUD_HOST}\nCLOUD_ADMIN_TOKEN='a$b"c'\nSYNC_NAMESPACE=prod\nCLOUD_IMAGE_TAG=v1.2.3\n`;
      await preflight({ deploy: `${cloud}${values}`, projects: "cloud", args: [] });
      expect(asked).toEqual(['/api/admin/sync Bearer a$b"c']);
    } finally {
      await core.stop(true);
    }
  });
});
