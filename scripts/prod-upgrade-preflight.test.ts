import { describe, expect, spyOn, test } from "bun:test";
import cloudPackage from "../packages/cloud/package.json";
import {
  assessFleetState,
  assessImages,
  type FleetResourceReport,
  findReleaseMismatches,
  isImmutableImage,
  main,
  parseComposeFiles,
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
        ".env.prod.example",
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
  test("reads compose.prod.yml unless --compose files are given", () => {
    expect(parseComposeFiles([])).toEqual(["compose.prod.yml"]);
    expect(parseComposeFiles(["--compose", "a.yml", "--compose=b.yml"])).toEqual(["a.yml", "b.yml"]);
    expect(() => parseComposeFiles(["--compose"])).toThrow("--compose requires a file path.");
    expect(() => parseComposeFiles(["--up"])).toThrow("Unknown argument --up.");
  });
  test("accepts the expected tag or a digest as immutable image references", () => {
    expect(isImmutableImage("ghcr.io/k2b-dev/cloud-core:sha-aabbccd", "sha-aabbccd")).toBe(true);
    expect(isImmutableImage(`ghcr.io/k2b-dev/cloud-core@sha256:${"a".repeat(64)}`, "sha-aabbccd")).toBe(true);
    expect(isImmutableImage("ghcr.io/k2b-dev/cloud-core:sha-other", "sha-aabbccd")).toBe(false);
    expect(isImmutableImage("ghcr.io/k2b-dev/cloud-core:latest", "sha-aabbccd")).toBe(false);
  });
});
