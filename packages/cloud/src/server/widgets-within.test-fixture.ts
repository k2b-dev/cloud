// Core's real widget route behind `/api` with invented providers, one per app, for the contract of a server render
// that reads widgets within a budget (widgets-within.test.ts) and for the time Core's stream takes
// (widgets-within.integration.test.ts).

import { Hono, type MiddlewareHandler } from "hono";
import { generateKeyPair } from "jose";
import { person } from "../_internal/define-app.test-fixture";
import type { DashboardWidget } from "../_internal/registry";
import { createWidgetRoutes } from "../api/widgets";
import type { CapabilityCaller } from "../capabilities/server-invoke";
import type { AppRegistryEntry } from "../contracts/registry";
import { sql } from "../runtime/clients";
import type { signInvocationToken } from "../services/identity/invocation-token";
import { prepareFanoutIssuance } from "../services/identity/issue-invocation";
import type { withActiveIdentitySigner } from "../services/identity/key-ring";
import type { AuthContext } from ".";

export const user = person;
const authenticate: MiddlewareHandler<AuthContext> = async (c, next) => {
  c.set("actor", { kind: "user", user });
  c.set("accessSubject", { type: "user", userId: user.id });
  c.set("user", user);
  c.set("credentialKind", "session");
  c.set("credentialScopes", []);
  await next();
};
let signerKey: CryptoKey | undefined;
/** Makes the RS256 key Core signs with; call it in `beforeAll`, so no budget pays for it. */
export const prepareSigner = async () => {
  signerKey ??= (await generateKeyPair("RS256")).privateKey;
};
const withActiveSigner: typeof withActiveIdentitySigner = async (_purpose, callback) => {
  if (!signerKey) throw new Error("prepareSigner() first");
  return callback(
    { kid: "33333333-3333-4333-8333-333333333333", key: signerKey, issuer: "https://cloud.test", signUntil: new Date(Date.now() + 60_000) },
    sql,
  );
};

const widget = (appId: string, widgetId: string): DashboardWidget => ({
  appId,
  appName: appId,
  appIcon: "ti ti-box",
  widgetId,
  url: `http://app-${appId}:3000/`,
  title: widgetId,
  description: widgetId,
  sizes: ["small", "medium"],
  defaultSize: "medium",
  suggest: true,
  requiresRoles: [],
});
const WIDGETS = [widget("spaces", "today"), widget("weather", "current"), widget("quotes", "quote"), widget("notebooks", "recent")];

export type Provider = (signal: AbortSignal) => Promise<Response>;
/** Core's widget route behind `/api`, with one invented provider per app; `aborted` collects the providers Core gave up. */
export const core = (providers: Record<string, Provider>) => {
  const aborted: string[] = [];
  const routes = createWidgetRoutes({
    authenticate,
    withActiveSigner,
    signInvocation: async () => ({ token: "target-token" }) as Awaited<ReturnType<typeof signInvocationToken>>,
    prepareFanout: (params, options) =>
      prepareFanoutIssuance(params, {
        ...options,
        resolve: async () => ({
          actor: { kind: "user", user },
          accessSubject: { type: "user", userId: user.id },
          credentialKind: "session",
          scopes: [],
        }),
      }),
    listWidgets: async () => WIDGETS,
    listApps: async () =>
      WIDGETS.map(
        (entry): AppRegistryEntry => ({
          id: entry.appId,
          name: entry.appName,
          description: entry.description,
          icon: entry.appIcon,
          routes: [],
          baseUrl: "http://test.invalid",
        }),
      ),
    fetch: async (input, init) => {
      const appId = new URL(String(input)).hostname.replace(/^app-/, "");
      const signal = init?.signal ?? new AbortController().signal;
      // only a provider that has not answered yet counts as given up
      let settled = false;
      signal.addEventListener("abort", () => settled || aborted.push(appId), { once: true });
      return providers[appId]!(signal).finally(() => {
        settled = true;
      });
    },
  });
  const api = new Hono().route("/api", routes);
  const caller: CapabilityCaller = { authorization: "Bearer session", locale: "de", transport: async (request) => api.fetch(request) };
  return { api, caller, aborted };
};

export const answer =
  (title: string): Provider =>
  async () =>
    Response.json({ title, blocks: [] });
export const never: Provider = (signal) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
