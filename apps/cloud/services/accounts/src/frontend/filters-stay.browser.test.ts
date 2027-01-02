import { afterAll, beforeAll, setDefaultTimeout, spyOn } from "bun:test";
import { resolve } from "node:path";
import type { User } from "@k2b/cloud/contracts";
import * as server from "@k2b/cloud/server";
import { accountsAppService, audit, coreSettings, linuxIdentities, notificationBatches } from "@k2b/cloud/services";
import { Hono } from "hono";
import { launchHookMs } from "../../../../../../packages/ui/test/browser";
import { filtersStay } from "../../../../../../scripts/fixtures/filters-stay";
import {
  installSsrTransform,
  type PageSwapApp,
  type PageSwapEnvironment,
  startPageSwapApp,
} from "../../../../../../scripts/fixtures/page-swap-app";
import { DELETED, REMINDERS } from "./activity/render-fixture";
import { AUDIT_EVENTS, auditPage } from "./audit/render-fixture";
import { batch } from "./notifications/render-fixture";

// These pages write the new filter into their own state and then ask the server. The way back to the start of the list,
// or the notice about a part of the address that did not apply, goes with the filter; the filters stay where they are.

setDefaultTimeout(60_000);
const appRoot = resolve(import.meta.dir, "../..");
installSsrTransform(appRoot);
const { default: groups } = await import("./groups/page");
const { default: activity } = await import("./activity/page");

/** The services answer with an error while this is set. */
let down = false;
const answer = async <T>(value: T) => {
  if (down) throw new Error("the database is away");
  return value;
};
/** As many entries as fill the window, each with an id of its own. */
const many = <T extends { id: unknown }>(entries: readonly T[]) =>
  Array.from({ length: 40 }, (_, index) => ({
    ...entries[index % entries.length]!,
    id: `77777777-7777-4777-8777-${String(index).padStart(12, "0")}`,
  }));
const list = <T>(items: T[], page = 1) => ({ items, page, perPage: 100, total: 240, hasNext: true });
const spies = [
  spyOn(coreSettings, "get").mockResolvedValue(false),
  spyOn(linuxIdentities, "configuration").mockRejectedValue(new Error("not read by a person without the admin role")),
  spyOn(accountsAppService.accountRequest, "countPending").mockResolvedValue(0),
  spyOn(accountsAppService.group, "list").mockImplementation((config) =>
    answer(
      list(
        Array.from({ length: 40 }, (_, index) => ({
          id: `33333333-3333-4333-8333-${String(index).padStart(12, "0")}`,
          name: `team-${index}`,
          provider: "local" as const,
          description: null,
          gidnumber: null,
          personalOwner: null,
        })),
        config?.pagination?.page,
      ),
    ),
  ),
  spyOn(accountsAppService.lifecycle.reminders, "list").mockImplementation(({ page }) => answer(list(many(REMINDERS), page))),
  spyOn(accountsAppService.lifecycle.deletedAccounts, "list").mockImplementation(({ page }) => answer(list(many(DELETED), page))),
  spyOn(notificationBatches, "list").mockImplementation(({ page } = {}) =>
    answer(list(many(Array.from({ length: 12 }, (_, index) => batch(index))), page)),
  ),
  spyOn(server, "resolveDisplayNames").mockResolvedValue([]),
  spyOn(audit, "browse").mockImplementation(() =>
    answer(
      auditPage({ items: Array.from({ length: 40 }, (_, index) => ({ ...AUDIT_EVENTS[index % AUDIT_EVENTS.length]!, id: index + 1 })) }),
    ),
  ),
];

const activityPath = "/app/accounts/activity";
const groupsPath = "/app/accounts/groups";
let app: PageSwapApp;
beforeAll(async () => {
  const routes = new Hono<PageSwapEnvironment>()
    .use("*", async (c, next) => {
      const person = c.get("user")!;
      // the groups open for a member, the activity for an administrator
      const user: User = { ...person, roles: c.req.path === groupsPath ? ["user"] : ["user", "admin"] };
      c.set("user", user);
      c.set("actor", { kind: "user", user });
      c.set("credentialKind", "session");
      await next();
    })
    .get(groupsPath, ...groups)
    .get(activityPath, ...activity);
  app = await startPageSwapApp({
    appRoot,
    componentRoots: [resolve(appRoot, "src/frontend")],
    stylesheet: resolve(appRoot, "src/styles/app.css"),
    app: {
      id: "accounts",
      name: "Accounts",
      icon: "ti ti-users-group",
      description: "Accounts",
      routes: ["/app/accounts"],
      nav: { href: "/app/accounts", section: "primary" },
    },
    routes,
    failurePath: "/app/accounts/offline",
  });
}, launchHookMs + 30_000);
afterAll(async () => {
  for (const spy of spies) spy.mockRestore();
  await app?.close();
});

const fromStart = "text=Show from the start";
const failure = "could not be loaded";
filtersStay(
  () => app,
  {
    Groups: { address: `${groupsPath}?scope=all&page=2`, field: "Managed by", option: "Local", goes: fromStart },
    "Audit log": { address: `${activityPath}?outcome=unknown`, field: "Outcome", option: "Allowed", goes: "text=outcome=unknown", failure },
    Notifications: { address: `${activityPath}?kind=notifications&page=2`, field: "Status", option: "Completed", goes: fromStart, failure },
    Reminders: { address: `${activityPath}?kind=reminders&page=2`, field: "Status", option: "Sent", goes: fromStart, failure },
    "Deleted accounts": {
      address: `${activityPath}?kind=deleted&page=2`,
      field: "Reason",
      option: "Manual deletion",
      goes: fromStart,
      failure,
    },
  },
  (away) => {
    down = away;
  },
);
