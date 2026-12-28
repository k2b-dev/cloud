import { afterAll, expect, mock, setDefaultTimeout, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as hono from "hono";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { registerSsrTestPlugin } from "../../../../ui/test/ssr-test-plugin";

/**
 * Walks the routes that every application registers, so a new page or API of administration joins without a list.
 * Administration is what an administrator may open and another person may not, and everything below a path of
 * administration. Each route keeps the checks in front of its handler; the handler itself is replaced by a marker.
 */
if (testInfra.database && testInfra.nats && testInfra.valkey) {
  const database = await useMigratedDatabase("administration_routes");
  afterAll(() => database.drop());
}
await import("../../../../../scripts/fixtures/authorization-preload");
const { withAdminOAuth } = await import("../../../../../scripts/fixtures/admin-oauth");
const { uniqueCallerAddress } = await import("../../../../../scripts/fixtures/caller-address");
const { personalApiKeys } = await import("../../../../../scripts/fixtures/personal-api-keys");
const settings = await import("../../services/settings");

setDefaultTimeout(180_000);

const pages = mkdtempSync(join(tmpdir(), "administration-routes-"));
registerSsrTestPlugin({ dev: true, rootDir: pages });
afterAll(() => rmSync(pages, { recursive: true, force: true }));

type Headers = Record<string, string>;
type Route = { method: string; path: string; handler: hono.Handler };

/** An application hands the framework only its router's `fetch`; this finds the router, and with it the routes, again. */
const routers = new WeakMap<object, hono.Hono>();
class ListedHono extends hono.Hono {
  constructor(...options: ConstructorParameters<typeof hono.Hono>) {
    super(...options);
    routers.set(this.fetch, this);
  }
}
mock.module("hono", () => ({ ...hono, Hono: ListedHono }));

const services = resolve(import.meta.dir, "../../../../../apps/cloud/services");
/** Every service that declares an application; the gateway and the runner are none and have no pages for people. */
const applications = readdirSync(services)
  .filter((service) => {
    const config = join(services, service, "src/config.ts");
    return existsSync(config) && readFileSync(config, "utf8").includes("export const app = defineApp(");
  })
  .sort();

type Application = { start: (options: { fetch: object }) => Promise<unknown> };

/** Loads an application as its container does, up to the point where it would start. */
const loadRouter = async (service: string): Promise<hono.Hono> => {
  const { app } = (await import(join(services, service, "src/config.ts"))) as { app: Application };
  let router: hono.Hono | undefined;
  const start = spyOn(app, "start").mockImplementation(async ({ fetch }) => {
    router = routers.get(fetch);
    return {};
  });
  try {
    await import(join(services, service, "src/index.ts"));
  } finally {
    start.mockRestore();
  }
  if (!router) throw new Error(`${service} did not start with a router of its own`);
  return router;
};

const SAMPLES = ["11111111-1111-4111-8111-111111111111", "1", "a", "abc", "abcdef", "ABCDEF12", "test.key", "a.b", "x.png"];
const address = (path: string) =>
  path
    .replace(/:\w+(\{(?:[^{}]|\{[^{}]*\})+\})?\??/g, (_match, pattern: string | undefined) => {
      const allowed = pattern && new RegExp(`^(?:${pattern.slice(1, -1)})$`);
      return SAMPLES.find((sample) => !allowed || allowed.test(sample)) ?? "x";
    })
    .replaceAll("*", "x");

type Answer = { status: number; text: string };
const call = async (router: hono.Hono, method: string, path: string, headers: Headers): Promise<Answer> => {
  const body = ["GET", "HEAD"].includes(method) ? {} : { body: "{}" };
  const response = await router.fetch(
    new Request(`http://localhost${address(path)}`, {
      method,
      headers: { ...headers, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress() },
      ...body,
    }),
  );
  return { status: response.status, text: await response.text() };
};
/** A request that a check turned away; anything else, also an invalid parameter, came past every check of the person. */
const refused = ({ status }: Answer) => status === 401 || status === 403;

const administrationPath = /^\/(?:api\/(?:[^/]+\/)?)?admin(?:\/|$)/;
/** The scopes that `cld` asks for when somebody signs in. */
const CLI_SCOPES = "openid profile email offline_access read write";

let administrationRoutes = 0;

suiteFor(
  "database",
  "nats",
  "valkey",
)("administration needs the OAuth scope read or admin", () => {
  for (const service of applications) {
    test(`every page and API of ${service}`, async () => {
      const router = await loadRouter(service);
      await settings.set("security.rate_limit_per_second", 100_000);
      const last = new Map<string, Route>();
      for (const route of router.routes) if (route.method !== "ALL") last.set(`${route.method} ${route.path}`, route);
      const guarded = new hono.Hono();
      for (const route of router.routes)
        guarded.on(
          route.method,
          route.path,
          last.get(`${route.method} ${route.path}`) === route ? (c: hono.Context) => c.text("reached") : route.handler,
        );

      const wrong: string[] = [];
      await withAdminOAuth(async ({ userId, oauthHeaders, sessionHeaders }) =>
        withAdminOAuth(
          async (person) => {
            const session = sessionHeaders.cookie?.replace("session_token=", "");
            if (!session) throw new Error("Missing fixture sign-in");
            const signIn = await oauthHeaders("openid profile email");
            const readers = {
              "OAuth read": await oauthHeaders("read"),
              "OAuth of cld": await oauthHeaders(CLI_SCOPES),
              "OAuth admin": await oauthHeaders("admin"),
              "personal key": (await personalApiKeys(userId, session)).full,
            };
            const onlyWrite = await oauthHeaders("write");
            for (const [name, { method, path }] of last) {
              const asAdministrator = await call(guarded, method, path, sessionHeaders);
              const administration =
                administrationPath.test(path) ||
                (!refused(asAdministrator) && refused(await call(guarded, method, path, person.sessionHeaders)));
              // Scripts of a page are the same public files for everybody.
              if (!administration || path.includes("/_ssr/")) continue;
              administrationRoutes++;
              const answer = await call(guarded, method, path, signIn);
              if (!refused(answer)) {
                // Only an address that is gone or has moved may answer. With an ID in it, 404 can also mean an unknown ID.
                const { status } = await call(router, method, path, signIn);
                const gone = status === 404 || (status >= 300 && status < 400);
                if (!gone || path.includes(":")) wrong.push(`${name} answers ${status} without a scope`);
                continue;
              }
              if (method !== "GET") continue;
              if (!refused(await call(guarded, method, path, onlyWrite))) wrong.push(`${name} answers a program that may only write`);
              for (const [reader, headers] of Object.entries(readers)) {
                const read = await call(guarded, method, path, headers);
                if (refused(read) && !refused(asAdministrator)) wrong.push(`${name} refuses ${reader}: ${read.text.slice(0, 120)}`);
              }
            }
            // `.all()` also mounts checks, so these addresses are asked as they are.
            for (const path of new Set(router.routes.filter(({ method }) => method === "ALL").map((route) => route.path))) {
              if (!administrationPath.test(path)) continue;
              const { status } = await call(router, "GET", path, signIn);
              if (![301, 302, 303, 307, 308, 401, 403, 404].includes(status)) wrong.push(`ALL ${path} answers ${status} without a scope`);
            }
          },
          { admin: false },
        ),
      );
      expect(wrong).toEqual([]);
    });
  }

  test("the walk finds administration", () => {
    expect(administrationRoutes).toBeGreaterThan(0);
  });
});
