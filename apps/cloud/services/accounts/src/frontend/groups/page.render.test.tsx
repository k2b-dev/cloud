import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { accountsAppService, coreSettings, linuxIdentities } from "@k2b/cloud/services";
import { Hono } from "hono";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";
import { stubRailSnapshot } from "../../../../../../../tests/fixtures/rail-snapshot";

const root = mkdtempSync(join(tmpdir(), "accounts-groups-render-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: handler } = await import("./page");

const user = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "admin",
  roles: ["user", "admin"],
  provider: "local",
  profile: "user",
  givenname: "Ada",
  sn: "Admin",
  displayName: "Ada Admin",
  mail: "admin@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
} satisfies User;

const group = (index: number) => ({
  id: `22222222-2222-4222-8222-${String(index).padStart(12, "0")}`,
  name: `finance-${index}`,
  provider: "local" as const,
  description: null,
  gidnumber: null,
  personalOwner: null,
});

/** Serves the groups list with `total` groups, 100 per page; a page past the end is empty like the service's. */
const withGroups = async (total: number, run: (app: Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>) => Promise<void>) => {
  const spies = [
    stubRailSnapshot(),
    spyOn(coreSettings, "get").mockResolvedValue(false),
    spyOn(linuxIdentities, "configuration").mockResolvedValue({
      enabled: false,
      rangeStart: 10000,
      rangeEnd: 20000,
      homeTemplate: "/home/{uid}",
      loginShell: "/bin/bash",
    }),
    // Guard: the requests badge only counts; reading request rows for it made every page slower.
    spyOn(accountsAppService.accountRequest, "list").mockRejectedValue(new Error("The requests badge must not list requests")),
    spyOn(accountsAppService.accountRequest, "countPending").mockResolvedValue(3),
    spyOn(accountsAppService.group, "list").mockImplementation(async ({ pagination }) => {
      const page = pagination?.page ?? 1;
      const perPage = pagination?.perPage ?? 100;
      const items = Array.from({ length: Math.max(0, Math.min(perPage, total - (page - 1) * perPage)) }, (_, offset) =>
        group((page - 1) * perPage + offset + 1),
      );
      return { items, page, perPage, total, hasNext: page * perPage < total };
    }),
  ];
  const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
  app.use("*", async (c, next) => {
    c.set("actor", { kind: "user", user });
    c.set("accessSubject", { type: "user", userId: user.id });
    c.set("credentialKind", "session");
    c.set("user", user);
    c.set("runtime", { apps: [] });
    await next();
  });
  app.get("/app/accounts/groups", ...handler);
  try {
    await run(app);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
};

test("a group opened from a paged, filtered list carries the list state only as list context", async () => {
  await withGroups(150, async (app) => {
    const response = await app.request("/app/accounts/groups?q=fin&page=2&scope=managed", { headers: { "Accept-Language": "en" } });
    const html = await response.text();
    expect(response.status).toBe(200);
    // The relations are a view inside each group's record; the list no longer links a relations page.
    expect(html).not.toContain('href="/app/accounts/groups/relations"');
    const detailHrefs = [...html.matchAll(/href="(\/app\/accounts\/groups\/[^"]+)"/g)].map((match) => match[1]!.replaceAll("&amp;", "&"));
    expect(detailHrefs.length).toBeGreaterThan(0);
    for (const href of detailHrefs) {
      const params = new URL(href, "https://local.invalid").searchParams;
      // The detail's own `page` and `search` belong to its tabs; the list's state must not page or filter them.
      expect([...params.keys()].sort()).toEqual(["list_page", "list_scope", "list_search"]);
      expect(Object.fromEntries(params)).toEqual({ list_search: "fin", list_page: "2", list_scope: "managed" });
    }
  });
});

test("a list page past the end opens the last page with the same filters", async () => {
  await withGroups(150, async (app) => {
    const response = await app.request("/app/accounts/groups?scope=managed&q=fin&page=5");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/app/accounts/groups?scope=managed&q=fin&page=2");
  });
  await withGroups(0, async (app) => {
    const response = await app.request("/app/accounts/groups?page=3");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/app/accounts/groups");
  });
});

test("an address from before v2 opens the same list in the v2 address, every parameter kept", async () => {
  await withGroups(150, async (app) => {
    const response = await app.request("/app/accounts/groups?search=fin&page=2&scope=managed&provider=ipa");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/app/accounts/groups?scope=managed&provider=ipa&q=fin&page=2");
  });
});

test("the head search is a GET form also without JavaScript: Enter sends q with the list's filters, never its page", async () => {
  await withGroups(150, async (app) => {
    const html = await (
      await app.request("/app/accounts/groups?q=fin&page=2&scope=managed&provider=ipa", { headers: { "Accept-Language": "en" } })
    ).text();
    const form = html.match(/<form[^>]*role="search"[^>]*>[\s\S]*?<\/form>/)?.[0] ?? "";
    expect(form).toContain('method="get"');
    expect(form).toContain('action="/app/accounts/groups"');
    const fields = [...form.matchAll(/<input([^>]*)>/g)].map((match) => {
      const attribute = (name: string) => match[1]!.match(new RegExp(`${name}="([^"]*)"`))?.[1];
      return { type: attribute("type"), name: attribute("name"), value: attribute("value") };
    });
    expect(fields).toEqual([
      { type: "hidden", name: "scope", value: "managed" },
      { type: "hidden", name: "provider", value: "ipa" },
      { type: "search", name: "q", value: "fin" },
    ]);
  });
});

test("the requests badge shows the counted open requests", async () => {
  await withGroups(1, async (app) => {
    const html = await (await app.request("/app/accounts/groups", { headers: { "Accept-Language": "en" } })).text();
    expect(html).toMatch(/href="\/app\/accounts\/requests"[\s\S]{0,400}?<span class="k2-ni-count"[^>]*>3<\/span>/);
  });
});
