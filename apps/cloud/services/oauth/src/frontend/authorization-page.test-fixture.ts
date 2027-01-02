import { spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { type AuthContext, getLocale } from "@k2b/cloud/server";
import { withCoreStylesheet } from "@k2b/cloud/ssr/testing";
import type { MiddlewareHandler } from "hono";
import { createComponent } from "solid-js";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";

// Every page a person sees during an authorization, rendered as the full HTML document the SSR
// framework sends. Pages that need no database go through their real route handlers; the
// confirmation and consent states render their real components inside the same page shell.
const root = mkdtempSync(resolve(tmpdir(), "oauth-authorization-pages-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Hono } = await import("hono");
const { ssr } = await import("../config");
const { AuthorizationPage } = await import("./_components/AuthorizationPage");
const { MinimalLayout } = await import("@k2b/cloud/ssr");
const { ConsentDecision } = await import("./_components/ConsentDecision");
const { DeviceApproval } = await import("./_components/DeviceApproval");
const { KIND_MARKS } = await import("./_components/kind-marks");
const { default: devicePage } = await import("./device");
const { default: errorPage } = await import("./error");
const { default: logoutPage } = await import("./logout");
const { oauthMessages } = await import("./messages");

/** Synthetic data only. */
export const sample = {
  request: "11111111-1111-4111-8111-111111111111",
  code: "WDJB-MJHT",
  scopes: ["openid", "read", "write", "offline_access"],
  cli: { name: "Cloud CLI", clientId: "cloud-cli" },
  dynamic: { name: "Werkstatt-Notizen", clientId: "dyn_3f9c2a7e5b1d4c8a" },
  terminal: { name: "Drucker-Terminal", clientId: "drucker-terminal" },
  kiosk: { name: "Empfangs-Kiosk", clientId: "empfangs-kiosk" },
} as const;

// the connected page reads the application's registered name by its client ID
const { oauth } = await import("../service/oauth");
// Three registered applications: one an administrator set up for device sign-in, one that registered itself (with
// any name it likes), and the CLI. Only the first may be named on a page.
const registered: Record<string, object> = {
  [sample.cli.clientId]: { ...sample.cli, registrationKind: "first_party", isPublic: true, allowDeviceGrant: true },
  [sample.terminal.clientId]: { ...sample.terminal, registrationKind: "managed", isPublic: true, allowDeviceGrant: true },
  [sample.dynamic.clientId]: { ...sample.dynamic, registrationKind: "dynamic", isPublic: true, allowDeviceGrant: true },
  [sample.kiosk.clientId]: { ...sample.kiosk, registrationKind: "managed", isPublic: true, allowDeviceGrant: true },
};
spyOn(oauth.clients, "getByClientId").mockImplementation(async ({ clientId }) => (registered[clientId] ?? null) as never);
/** Device requests Ada approved, by the client each was for; any other request was not hers to name. */
/** Open device requests a person was refused for, by the client each is for; Ada may use the kiosk, not the terminal. */
export const refusedRequests = {
  terminal: "55555555-5555-4555-8555-555555555551",
  dynamic: "55555555-5555-4555-8555-555555555552",
  kiosk: "55555555-5555-4555-8555-555555555553",
} as const;
const refusedClients: Record<string, string> = {
  [refusedRequests.terminal]: sample.terminal.clientId,
  [refusedRequests.dynamic]: sample.dynamic.clientId,
  [refusedRequests.kiosk]: sample.kiosk.clientId,
};
spyOn(oauth.device, "getPending").mockImplementation(async (id) =>
  refusedClients[id] ? ({ id, clientId: refusedClients[id] } as never) : null,
);
spyOn(oauth.clients, "canAuthorizeUser").mockImplementation(async ({ client }) => client.clientId === sample.kiosk.clientId);
export const approvedRequests = {
  cli: "33333333-3333-4333-8333-333333333330",
  terminal: "33333333-3333-4333-8333-333333333331",
  dynamic: "33333333-3333-4333-8333-333333333332",
} as const;
spyOn(oauth.device, "approvedClientId").mockImplementation(async ({ id, userId }) =>
  userId !== "22222222-2222-4222-8222-222222222222"
    ? null
    : id === approvedRequests.cli
      ? sample.cli.clientId
      : id === approvedRequests.terminal
        ? sample.terminal.clientId
        : id === approvedRequests.dynamic
          ? sample.dynamic.clientId
          : null,
);

// Core's legal links, so the footer looks as it does in a running Cloud.
const legalApp = {
  id: "legal-probe",
  // it owns no address: the pages keep v2's own colour, as the page of an app the registry does not know
  routes: [] as string[],
  presentation: {
    baseLocale: "en",
    translations: {
      de: { legalLinks: { "/impressum": "Impressum", "/legal/privacy": "Datenschutz", "/legal/terms": "Nutzungsbedingungen" } },
    },
  },
  legalLinks: [
    { label: "Imprint", href: "/impressum" },
    { label: "Privacy", href: "/legal/privacy" },
    { label: "Terms", href: "/legal/terms" },
  ],
};

/** A signed-in web session, as the routes' auth middleware leaves it. */
const signedIn: MiddlewareHandler<AuthContext> = async (c, next) => {
  // middleware.runtime() would read the live registry; the footer only needs the legal links.
  c.set("runtime" as never, { apps: [legalApp] } as never);
  // the installation, as the settings middleware leaves it: its name stands on the Empfang plate
  c.set("settings" as never, { app: { name: "Werkstatt Cloud" } } as never);
  c.set("credentialKind", "session" as never);
  c.set("sessionKind", "web" as never);
  // a visitor who is not signed in (the error page is open to anyone)
  if (c.req.header("x-fixture-visitor") === "anonymous") {
    await next();
    return;
  }
  c.set("actor", {
    kind: "user",
    sessionKind: "web",
    user: { id: "22222222-2222-4222-8222-222222222222", uid: "ada", displayName: "Ada Renz" },
  } as never);
  c.set("accessSubject", { type: "user", userId: "22222222-2222-4222-8222-222222222222" });
  await next();
};

/** The mobile app's session, which may not grant access to another application. */
const appSession: MiddlewareHandler<AuthContext> = async (c, next) => {
  c.set("sessionKind", "app" as never);
  await next();
};

/** The sign-in that returns to the page; the real pages build it the same way. */
const reauthenticateHref = (path: string) => `/auth/login?${new URLSearchParams({ redirectTo: `${path}&reauthenticate=1` })}`;

const confirmPage = (reauthenticate: boolean) =>
  ssr<AuthContext>(
    async (c) => () =>
      // as device.tsx builds it: the asking application with its mark in the head, the account before the buttons
      createComponent(AuthorizationPage, {
        c,
        title: oauthMessages.resolve([getLocale(c)]).t.deviceTitle,
        heading: sample.cli.name,
        mark: KIND_MARKS.first_party,
        get children() {
          return createComponent(DeviceApproval, {
            person: "Ada Renz",
            view: {
              kind: "confirm",
              reauthenticateHref: reauthenticate ? reauthenticateHref(`/oauth/device?user_code=${sample.code}`) : null,
              request: sample.request,
              code: sample.code,
              client: { ...sample.cli, kind: "first_party" },
              scopes: [...sample.scopes],
            },
          });
        },
      }),
  );

const consentPage = (client: "dynamic" | "cli", reauthenticate: boolean) =>
  ssr<AuthContext>(async (c) => {
    c.get("page").title = oauthMessages.resolve([getLocale(c)]).t.authorizeApplication;
    return () =>
      // as consent.tsx builds it: the decision in the Empfang frame
      createComponent(MinimalLayout, {
        c,
        ui: "v2",
        reception: { width: "share" },
        get children() {
          return createComponent(ConsentDecision, {
            person: { name: "Ada Renz", uid: "ada" },
            view: {
              request: sample.request,
              firstParty: client === "cli",
              reauthenticateHref: reauthenticate ? reauthenticateHref(`/oauth/consent?request=${sample.request}`) : null,
              client: sample[client],
              resource: client === "cli" ? null : "https://cloud.werkstatt.example/api/mcp/v1",
              redirectHost: client === "cli" ? "127.0.0.1:53682" : "notizen.werkstatt.example",
              scopes: client === "cli" ? [...sample.scopes] : ["read", "write", "offline_access"],
            },
          });
        },
      });
  });

const pages = new Hono<AuthContext>()
  .use("*", signedIn)
  .use("/fixture/app-session/*", appSession)
  .get("/oauth/device", ...devicePage)
  .get("/fixture/app-session/oauth/device", ...devicePage)
  .get("/oauth/error", ...errorPage)
  .get("/oauth/logout", ...logoutPage)
  .get("/fixture/device-confirm", ...confirmPage(false))
  .get("/fixture/device-confirm-reauthenticate", ...confirmPage(true))
  .get("/fixture/consent", ...consentPage("dynamic", false))
  .get("/fixture/consent-cli", ...consentPage("cli", false))
  .get("/fixture/consent-reauthenticate", ...consentPage("dynamic", true));

/** Every authorization state by name, as the path a browser would open. */
export const authorizationStates = {
  entry: "/oauth/device",
  logout: "/oauth/logout?client_id=reference&post_logout_redirect_uri=https%3A%2F%2Fclient.example%2Fsigned-out",
  confirm: "/fixture/device-confirm",
  confirmReauthenticate: "/fixture/device-confirm-reauthenticate",
  consent: "/fixture/consent",
  consentCli: "/fixture/consent-cli",
  consentReauthenticate: "/fixture/consent-reauthenticate",
  // the device flow of the pictures is one: Cloud CLI asks, Ada confirms its code, Cloud CLI signs in
  approved: "/oauth/device?result=approved&request=33333333-3333-4333-8333-333333333330",
  denied: "/oauth/device?result=denied",
  expired: "/oauth/device?result=expired",
  blocked: "/fixture/app-session/oauth/device",
  error: "/oauth/error?error=account_not_allowed",
} as const;

export type AuthorizationState = keyof typeof authorizationStates;

/** The error page for an address a sender (or anyone) wrote, in one language. */
export const renderErrorPage = async (
  query: Record<string, string>,
  locale: "en" | "de",
  visitor: "signed-in" | "anonymous" = "signed-in",
) =>
  (
    await page(`https://cloud.test/oauth/error?${new URLSearchParams(query)}`, {
      headers: { "Accept-Language": locale, ...(visitor === "anonymous" ? { "x-fixture-visitor": "anonymous" } : {}) },
    })
  ).text();

/** The device page after a decision, for a request by its id. */
export const renderConnected = async (request: string, locale: "en" | "de") =>
  (
    await page(`https://cloud.test/oauth/device?${new URLSearchParams({ result: "approved", request })}`, {
      headers: { "Accept-Language": locale },
    })
  ).text();

/** The complete HTML document of one state in one language and theme. */
export const renderAuthorizationState = async (
  state: AuthorizationState,
  locale: "en" | "de",
  theme: "light" | "dark" = "light",
): Promise<string> => {
  const response = await page(`https://cloud.test${authorizationStates[state]}`, {
    headers: { "Accept-Language": locale, Cookie: `theme=${theme}` },
  });
  // A session that may not grant access gets its answer as 403.
  const status = state === "blocked" ? 403 : 200;
  if (response.status !== status) throw new Error(`${state} answered ${response.status}`);
  return response.text();
};

/**
 * One page as beside a current Core, which serves its v2.css, as every installation from the v2 visitor pages on does:
 * the pages link it alone and draw the v2 frame (tinted page, v2 footer), the state a person sees.
 */
function page(url: string, init: RequestInit) {
  return withCoreStylesheet(() => pages.request(url, init));
}
