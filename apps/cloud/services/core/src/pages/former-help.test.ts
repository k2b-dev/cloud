import { expect, spyOn, test } from "bun:test";
import type { RuntimeAppMeta, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import type { RuntimeContext } from "@k2b/cloud/ssr";
import { Hono } from "hono";
import { ssr } from "../config";
import { redirectFormerHelp } from "./former-help";

const person: User = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "mmuster",
  roles: ["user", "local", "local/user"],
  provider: "local",
  profile: "user",
  givenname: "Mia",
  sn: "Muster",
  displayName: "Mia Muster",
  mail: "mia.muster@example.test",
  avatarHash: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
  ipa: null,
};

const inventory: RuntimeAppMeta = {
  id: "inventory",
  name: "Inventory",
  icon: "ti ti-box",
  description: "",
  routes: ["/inventory"],
  nav: { href: "/inventory?view=all", section: "primary" },
};
const serverFor = (app: RuntimeAppMeta, admin = false) =>
  new Hono<AuthContext & { Variables: { runtime: RuntimeContext } }>()
    .use("*", async (c, next) => {
      c.set("runtime", { apps: [app] });
      c.set("user", admin ? { ...person, roles: [...person.roles, "admin"] } : person);
      await next();
    })
    .get("/help/apps/:appId", redirectFormerHelp)
    .get("/help/apps/:appId/:topic", redirectFormerHelp);

test("old Help overview and article bookmarks redirect to the app navigation destination", async () => {
  const server = serverFor(inventory);
  for (const suffix of ["", "/getting-started"]) {
    const response = await server.request(`/help/apps/inventory${suffix}`);
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/inventory?view=all");
  }
});

test("unknown, hidden, unauthorized and unsafe destinations return the same not-found response", async () => {
  const notFound = spyOn(ssr, "error").mockImplementation(async (c, status) => c.text("Not found", status));
  try {
    const cases: { app: RuntimeAppMeta; id: string }[] = [
      { app: inventory, id: "missing" },
      { app: { ...inventory, access: { kind: "roles" as const, roles: ["admin"] } }, id: inventory.id },
      { app: { ...inventory, nav: { ...inventory.nav!, section: "hidden" as const } }, id: inventory.id },
      ...["//outside.example/path", "https://outside.example/path"].map((href) => ({
        app: { ...inventory, nav: { ...inventory.nav!, href } },
        id: inventory.id,
      })),
    ];
    for (const { app, id } of cases) {
      const response = await serverFor(app).request(`/help/apps/${id}/start`);
      expect(response.status).toBe(404);
      expect(response.headers.has("Location")).toBe(false);
      expect(await response.text()).toBe("Not found");
    }
  } finally {
    notFound.mockRestore();
  }
});

test("an administrator's app without a workspace uses its administration destination", async () => {
  const response = await serverFor({ ...inventory, nav: undefined, adminHref: "/admin/inventory" }, true).request("/help/apps/inventory");
  expect(response.status).toBe(302);
  expect(response.headers.get("Location")).toBe("/admin/inventory");
});
