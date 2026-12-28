import { describe, expect, test } from "bun:test";
import { env } from "../packages/cloud/src/config/env";
import { releasedAppIds } from "./workspace";

const compose = await Bun.file(new URL("../apps/cloud/deploy/compose.prod.yml", import.meta.url)).text();

describe("production Compose release set", () => {
  test("isolates the OAuth broker secret to Core during the key-mode rollout in both stacks", async () => {
    for (const file of ["compose.dev.yml", "deploy/compose.prod.yml"]) {
      const source = await Bun.file(new URL(`../apps/cloud/${file}`, import.meta.url)).text();
      const receivers: string[] = [];
      let service = "";
      for (const line of source.split(/\r?\n/)) {
        const match = /^  ([a-z][a-z0-9-]*):$/.exec(line);
        if (match) service = match[1]!;
        if (line.includes("CLOUD_OAUTH_BROKER_SECRET:")) {
          expect(line.startsWith("      CLOUD_OAUTH_BROKER_SECRET:")).toBeTrue();
          receivers.push(service);
          if (file === "compose.dev.yml") expect(line).toMatch(/:-[a-f0-9]{64}\}/);
          else expect(line).toContain("${CLOUD_OAUTH_BROKER_SECRET:-}");
        }
      }
      expect(receivers).toEqual(["app-core"]);
      expect(source).not.toContain("CLOUD_OAUTH_APP_CREDENTIAL");
      expect(source).not.toContain("CLOUD_MAIL_APP_CREDENTIAL");
      expect(source).not.toMatch(/CLOUD_[A-Z]+_APP_CREDENTIAL/);
    }
  });
  test("finds every file in its own folder, which an operator can copy as a whole", async () => {
    const paths = [...compose.matchAll(/(?:file: |seccomp=|- )(\.{1,2}\/[^\s":]+)/g)].map((match) => match[1]!);
    expect(new Set(paths.filter((path) => !path.startsWith("./secrets/")))).toEqual(new Set(["./seccomp.json"]));
    expect(await Bun.file(new URL("../apps/cloud/deploy/seccomp.json", import.meta.url)).exists()).toBeTrue();
  });
  test("leaves the project name to the folder: a fixed one would give copied files a second, empty stack", async () => {
    expect(compose).not.toMatch(/^name:/m);
    const example = await Bun.file(new URL("../apps/cloud/deploy/.env.prod.example", import.meta.url)).text();
    expect(example).toMatch(/docker compose ls.*\n(?:#.*\n)*COMPOSE_PROJECT_NAME=cloud$/m);
  });
  test("preserves the gateway host admission and private ingress listener", () => {
    const gateway = compose.split("  gateway:\n")[1]?.split("  app-gateway-ops:")[0];
    expect(gateway).toContain('aliases: ["cloud-gateway-${CLOUD_HOST}"]');
    expect(gateway).toContain("APP_URL: https://${CLOUD_HOST}");
    expect(gateway).toContain("GATEWAY_INTERNAL_URL: http://cloud-gateway-${CLOUD_HOST}:3000");
    expect(gateway).toContain('expose: ["3001"]');
  });
  test("requires one immutable tag for every runtime image", () => {
    const images = compose
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith("image: ghcr.io/k2b-dev/cloud-"));
    expect(images).toHaveLength(releasedAppIds().length);
    expect(images.some((line) => line.includes("/cloud-app-filesv2:"))).toBeTrue();
    expect(images.some((line) => line.includes("/cloud-app-pulse:"))).toBeTrue();
    expect(images.every((line) => line.endsWith(":${CLOUD_IMAGE_TAG:?CLOUD_IMAGE_TAG is required}"))).toBeTrue();
    expect(images.some((line) => /:(?:latest|main)$/.test(line))).toBeFalse();
  });
  test("gives no variable a value that Cloud itself reports as deprecated", () => {
    const deprecated = new Set(
      Object.entries(env.$specs)
        .filter(([, spec]) => spec.doc.startsWith("Deprecated"))
        .map(([name]) => name),
    );
    expect(deprecated.size).toBeGreaterThan(0);
    // Passing an operator's own value through (`${NAME:-}`) is fine; a value of the template's own warns every operator.
    const own = compose.split(/\r?\n/).flatMap((line) => {
      const [, name, value] = /^ +([A-Z][A-Z0-9_]*): (.+)$/.exec(line) ?? [];
      return name && deprecated.has(name) && value !== `\${${name}:-}` ? [name] : [];
    });
    expect(own).toEqual([]);
  });
  test("sends operators to a page that exists for the services it leaves out", async () => {
    const header = compose.slice(0, compose.indexOf("x-shared-env:"));
    const pages = [...header.matchAll(/apps\/cloud\/docs\/docs\/en\/([\w/-]+)\.md/g)].map((match) => match[1]);
    expect(pages).toContain("operations/deployment-infrastructure");
    for (const page of pages) {
      expect(await Bun.file(new URL(`../apps/cloud/docs/docs/en/${page}.md`, import.meta.url)).exists()).toBeTrue();
      expect(header).toContain(`https://cloud.k2b.dev/en/docs/${page}`);
    }
    expect(header).not.toContain("README");
  });
  test.each(["app-pwa", "app-chat"])("starts the unreleased %s only with its profile", (name) => {
    const service = new RegExp(`^  ${name}:\\n((?: {4}.*\\n)*)`, "m").exec(compose)?.[1];
    expect(service).toContain('    profiles: ["unreleased"]\n');
  });
});
