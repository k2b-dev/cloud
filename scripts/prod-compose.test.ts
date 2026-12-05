import { describe, expect, test } from "bun:test";
import { appIds } from "./workspace";

const compose = await Bun.file(new URL("../compose.prod.yml", import.meta.url)).text();

describe("production Compose release set", () => {
  test("isolates the OAuth broker secret to Core during the key-mode rollout in both stacks", async () => {
    for (const file of ["compose.dev.yml", "compose.prod.yml"]) {
      const source = await Bun.file(new URL(`../${file}`, import.meta.url)).text();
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
    expect(images).toHaveLength(appIds().length);
    expect(images.some((line) => line.includes("/cloud-app-filesv2:"))).toBeTrue();
    expect(images.some((line) => line.includes("/cloud-app-pulse:"))).toBeTrue();
    expect(images.every((line) => line.endsWith(":${CLOUD_IMAGE_TAG:?CLOUD_IMAGE_TAG is required}"))).toBeTrue();
    expect(images.some((line) => /:(?:latest|main)$/.test(line))).toBeFalse();
  });
  test.each(["app-pwa", "app-chat"])("starts the unreleased %s only with its profile", (name) => {
    const service = new RegExp(`^  ${name}:\\n((?: {4}.*\\n)*)`, "m").exec(compose)?.[1];
    expect(service).toContain('    profiles: ["unreleased"]\n');
  });
  // While app-pwa does not run, the shell hides the profile menu's App item and Security & devices hides pairing.
  test("keeps the hidden Cloud app out of the default development stack", async () => {
    const dev = await Bun.file(new URL("../compose.dev.yml", import.meta.url)).text();
    const service = /^ {2}app-pwa:\n((?: {4}.*\n)*)/m.exec(dev)?.[1];
    expect(service).toContain("    profiles: [extra]\n");
  });
});
