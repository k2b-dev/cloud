import { describe, expect, spyOn, test } from "bun:test";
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
      for (const [name] of connection) delete process.env[name];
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
    assessComposeProject({ project: "deploy", configuredVolumes: ["postgres"], containers: [], volumes: [], ...overrides });

  test("stops before a second, empty installation and names the one that is there", () => {
    const [failure, ...more] = assessProject({ containers: [container("cloud")] });
    expect(more).toEqual([]);
    expect(failure).toContain('Starting "deploy" would create a second, empty installation');
    expect(failure).toContain('as "cloud"');
    expect(failure).toContain("set COMPOSE_PROJECT_NAME to its name in the .env");
    // Stopped containers are an installation too, and an `up` that failed under the new name is none.
    expect(assessProject({ containers: [container("cloud", "exited")] })).toEqual([failure!]);
    expect(assessProject({ containers: [container("cloud"), container("deploy", "created")] })).toEqual([failure!]);
  });

  test("finds an installation by its volumes after docker compose down", () => {
    const volumes = [
      { project: "cloud", volume: "postgres" },
      { project: "wiki", volume: "data" },
    ];
    expect(assessProject({ volumes })[0]).toContain('"cloud" already has the volumes postgres of these files');
    expect(assessProject({ volumes: [volumes[1]!] })).toEqual([]);
  });

  test("says so when the files name no volumes and it cannot tell", () => {
    const volumes = [{ project: "cloud", volume: "postgres" }];
    expect(assessProject({ configuredVolumes: [], volumes })[0]).toContain('cannot tell whether the volumes of "cloud" belong');
    expect(assessProject({ configuredVolumes: [] })).toEqual([]);
    expect(assessProject({ configuredVolumes: [], volumes, project: "cloud", containers: [container("cloud")] })).toEqual([]);
  });

  test("knows an installation with image names of its own", () => {
    const own = (project: string, service: string) => ({ ...container(project, "running", "registry.example.com/my:1"), service });
    expect(assessProject({ containers: [own("cloud", "app-core"), own("cloud", "gateway")] })[0]).toContain('as "cloud"');
    // A gateway without Core beside it is other software.
    expect(assessProject({ containers: [own("shop", "gateway")] })).toEqual([]);
  });

  test("does not take a second installation that was started and stopped for the known one", () => {
    const volumes = ["cloud", "deploy"].map((project) => ({ project, volume: "postgres" }));
    for (const state of ["exited", "restarting"]) {
      const [failure] = assessProject({ containers: [container("cloud"), container("deploy", state)], volumes });
      expect(failure).toContain('"deploy" was started here before and does not run now, but Cloud also runs or ran here as "cloud"');
      expect(failure).toContain('If your data is in "cloud", set COMPOSE_PROJECT_NAME');
    }
  });

  test("does not call the volumes of the known installation empty after docker compose down", () => {
    const volumes = ["cloud", "wiki"].map((project) => ({ project, volume: "postgres" }));
    expect(assessProject({ project: "cloud", volumes })).toEqual([]);
    // Beside another installation nobody but the operator knows which one is meant.
    const [failure] = assessProject({ project: "cloud", volumes, containers: [container("staging")] });
    expect(failure).not.toContain("empty installation beside it");
    expect(failure).toContain('If "cloud" is the installation you want, start it without this check.');
  });

  test("passes when the name was kept, for copied files, and on a new host", () => {
    for (const project of ["cloud", "my-copied-folder"])
      for (const state of ["running", "exited"])
        expect(assessProject({ project, containers: [container(project, state)], volumes: [{ project, volume: "postgres" }] })).toEqual([]);
    expect(assessProject({})).toEqual([]);
    // Other software and Cloud's standalone sites are no installation.
    const notes = container("notes", "running", "ghcr.io/k2b-dev/cloud-notes:v1.2.3");
    expect(assessProject({ containers: [notes, container("db", "running", "postgres:17")] })).toEqual([]);
  });

  test("reports two installations that serve the same address, and accepts two separate ones", () => {
    const other = container("cloud");
    expect(assessProject({ containers: [other, container("deploy")] })[0]).toContain(
      `Compose projects "deploy" and "cloud" both serve ${route}`,
    );
    expect(assessProject({ containers: [{ ...other, route: "Host(`staging.example.com`)" }, container("deploy")] })).toEqual([]);
    expect(
      assessProject({
        containers: [
          { ...other, route: "" },
          { ...container("deploy"), route: "" },
        ],
      }),
    ).toEqual([]);
  });
});
