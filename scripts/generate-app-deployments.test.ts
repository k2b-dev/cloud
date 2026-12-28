import { expect, test } from "bun:test";
import { renderAppDeployment, renderDevelopmentKeys } from "./generate-app-deployments";
import { appIds, devServiceName, releasedAppIds } from "./workspace";

test("production and dev templates wire only app key and Core origin into every application", async () => {
  for (const development of [false, true]) {
    const name = `compose.${development ? "dev" : "prod"}.yml`;
    const rendered = renderAppDeployment(await Bun.file(new URL(`./templates/${name}`, import.meta.url)).text(), development);
    expect(rendered).toContain(development ? "explicit oauth:issue grant" : "keys create oauth --grant oauth:issue");
    expect(rendered).toBe(await Bun.file(new URL(`../apps/cloud/${development ? "" : "deploy/"}${name}`, import.meta.url)).text());
    const parsed = Bun.YAML.parse(rendered) as {
      services: Record<
        string,
        { environment: Record<string, unknown>; secrets?: { source: string; target: string }[]; depends_on?: Record<string, unknown> }
      >;
      secrets: Record<string, { file: string }>;
    };
    for (const id of development ? appIds() : releasedAppIds()) {
      const service = parsed.services[devServiceName(id)]!;
      if (id === "core" || id === "gateway") {
        expect(service.environment.DATABASE_URL).toBeDefined();
        expect(service.environment.CLOUD_APP_KEY_FILE).toBeUndefined();
        continue;
      }
      const target = id === "runner" ? "/run/runner-key/source" : `${id}.key`;
      const mountedPath = (target: string) => (target.startsWith("/") ? target : `/run/secrets/${target}`);
      expect(service.environment.CLOUD_APP_KEY_FILE).toBe(mountedPath(target));
      expect(service.environment.CLOUD_CORE_INTERNAL_ORIGIN).toBe("http://app-core:3000");
      for (const key of ["DATABASE_URL", "REDIS_URL", "NATS_SERVERS", "APP_SECRET", "CLOUD_OAUTH_BROKER_SECRET"])
        expect(service.environment[key]).toBeUndefined();
      expect(service.secrets).toEqual([{ source: `${id}-app-key`, target }]);
      const mountedKey = service.secrets?.find((secret) => mountedPath(secret.target) === service.environment.CLOUD_APP_KEY_FILE);
      expect(mountedKey).toBeDefined();
      expect(parsed.secrets[mountedKey!.source]?.file).toBeDefined();
      expect(service.depends_on?.["app-core"]).toEqual(id === "runner" ? undefined : { condition: "service_healthy" });
      expect(parsed.secrets[`${id}-app-key`]?.file).toBe(`${development ? "../../.local/dev-app-keys" : "./secrets"}/${id}.key`);
    }
  }
});

test("the production file leaves out the service and the key of an application that is not released", async () => {
  const template = await Bun.file(new URL("./templates/compose.prod.yml", import.meta.url)).text();
  const released = appIds().filter((id) => id !== "quotes");
  const parse = (source: string) => Bun.YAML.parse(source) as { services: object; secrets: object };
  const without = parse(renderAppDeployment(template, false, released));
  expect(Object.keys(without.services).toSorted()).toEqual(released.map(devServiceName).toSorted());
  expect(Object.keys(without.secrets)).not.toContain("quotes-app-key");
  // Leaving the list of unreleased workspaces is all it takes: the template already holds every application.
  const complete = parse(renderAppDeployment(template, false, appIds()));
  expect(Object.keys(complete.services).toSorted()).toEqual(appIds().map(devServiceName).toSorted());
  expect(Object.keys(complete.secrets)).toContain("quotes-app-key");
});

test("app-owned development environment survives generation", async () => {
  const source = await Bun.file(new URL("./templates/compose.dev.yml", import.meta.url)).text();
  const rendered = renderAppDeployment(source, true);
  expect(rendered).not.toContain("CLOUD_CLI_CHROMIUM");
  expect(rendered).toContain("      NATS_ADMIN_NKEY_SEED_FILE: /run/secrets/nats-admin.seed");
  expect(() => renderAppDeployment(source.replace("      NATS_ADMIN_NKEY_SEED_FILE:", "      CLOUD_APP_KEY:"), true)).toThrow(
    "generator-owned",
  );
});

test("development key generation preserves explicit grants independently of app names", async () => {
  const existing = [
    {
      appId: "acme",
      keyId: "11111111-1111-4111-8111-111111111111",
      seed: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      grants: ["oauth:issue"],
    },
    { appId: "oauth", keyId: "22222222-2222-4222-8222-222222222222", seed: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE", grants: [] },
  ];
  const rendered = await renderDevelopmentKeys(["acme", "oauth", "new-app"], existing);
  const fixture = JSON.parse(rendered.fixtures);
  expect(fixture.keys.find((key: { appId: string }) => key.appId === "acme").grants).toEqual(["oauth:issue"]);
  expect(fixture.keys.find((key: { appId: string }) => key.appId === "oauth").grants).toEqual([]);
  expect(fixture.keys.find((key: { appId: string }) => key.appId === "new-app").grants).toEqual([]);
  const source = new Bun.Transpiler({ loader: "ts" }).transformSync(rendered.publicKeys);
  const module = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
  expect(module.DEVELOPMENT_APP_KEYS.find((key: { appId: string }) => key.appId === "acme").grants).toEqual(["oauth:issue"]);
  expect(module.DEVELOPMENT_APP_KEYS.find((key: { appId: string }) => key.appId === "oauth").grants).toEqual([]);
});

test("development key generation rejects unknown or duplicate fixture grants", async () => {
  for (const grants of [["oauth-issue"], ["oauth:issue", "oauth:issue"]])
    await expect(
      renderDevelopmentKeys(
        ["acme"],
        [{ appId: "acme", keyId: "11111111-1111-4111-8111-111111111111", seed: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", grants }],
      ),
    ).rejects.toThrow("Invalid development key grants for acme");
});

test("production Mail waits for application readiness before the next upgrade stage", async () => {
  const source = await Bun.file(new URL("./templates/compose.prod.yml", import.meta.url)).text();
  const parsed = Bun.YAML.parse(renderAppDeployment(source, false)) as {
    services: Record<string, { healthcheck?: { test: string[]; interval: string; timeout: string; retries: number } }>;
  };
  expect(parsed.services["app-mail"]?.healthcheck).toEqual(parsed.services["app-core"]?.healthcheck);
  expect(parsed.services["app-mail"]?.healthcheck?.test).toEqual([
    "CMD",
    "bun",
    "-e",
    'const response = await fetch("http://127.0.0.1:3000/_cloud/ready"); if (!response.ok) process.exit(1)',
  ]);
});
