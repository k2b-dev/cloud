import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CloudRuntime, PersonRecord, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { accountsAppService, appApproval, coreSettings, pwaDevices, serviceAccountCredentials } from "@k2b/cloud/services";
import { Hono } from "hono";
import { registerSsrTestPlugin } from "../../../../../../../../packages/ui/test/ssr-test-plugin";
import { stubRailSnapshot } from "../../../../../../../../tests/fixtures/rail-snapshot";
import { administrators, groups, page as groupsPageOf } from "../groups/groups.fixture";
import { runtime, user } from "./directory-shell.test-fixture";
import { milan, needing, others, overview, PEOPLE_NOW, page as peoplePageOf } from "./people.fixture";

// Personen and Gruppen as the server renders them: the first page's data in the first HTML, no loader, no dead link, and
// Gruppen for whoever manages groups without administering this Cloud.
const root = mkdtempSync(join(tmpdir(), "directory-render-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { peoplePage } = await import("./page");
const { groupsPage } = await import("../groups/page");

beforeAll(() => {
  setSystemTime(new Date(PEOPLE_NOW));
});
afterAll(() => {
  setSystemTime();
});

const get = async (path: string, as: User = user, record: PersonRecord | null = null, locale = "de") => {
  const list = spyOn(accountsAppService.people, "list").mockResolvedValue({ ok: true, data: peoplePageOf([...needing, ...others], 312) });
  const directory = spyOn(accountsAppService.group, "directory").mockResolvedValue({ ok: true, data: groupsPageOf(groups) });
  const spies = [
    stubRailSnapshot(),
    list,
    directory,
    spyOn(accountsAppService.people, "overview").mockResolvedValue({ ok: true, data: overview }),
    spyOn(accountsAppService.people, "administrators").mockResolvedValue({ ok: true, data: administrators }),
    spyOn(accountsAppService.people, "record").mockResolvedValue(
      record ? { ok: true, data: record } : { ok: false, error: { code: "NOT_FOUND", status: 404, message: "Missing" } },
    ),
    // how long an account without a last day stays; there is no settings service here
    spyOn(coreSettings, "get").mockImplementation((async (key: string) =>
      key === "user.account.local_guest_expires_days" ? 365 : 0) as typeof coreSettings.get),
    spyOn(appApproval, "listUserDevices").mockResolvedValue([]),
    spyOn(pwaDevices, "listUserDevices").mockResolvedValue([]),
    spyOn(serviceAccountCredentials, "listOverview").mockRejectedValue(new Error("No key inventory")),
  ];
  try {
    const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
    app.use("*", async (c, next) => {
      c.set("actor", { kind: "user", user: as });
      c.set("user", as);
      c.set("accessSubject", { type: "user", userId: as.id });
      c.set("credentialKind", "session");
      c.set("runtime", runtime);
      await next();
    });
    app.get("/admin/people", ...peoplePage);
    app.get("/admin/people/:id", ...peoplePage);
    app.get("/admin/groups", ...groupsPage);
    const response = await app.request(path, { headers: { "Accept-Language": locale } });
    const html = await response.text();
    return {
      status: response.status,
      html,
      text: html
        .replace(/<script[\s\S]*?<\/script>/g, "")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " "),
      listQuery: list.mock.calls[0]?.[0].query,
      directory: directory.mock.calls[0]?.[0],
    };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
};
const noLoader = (html: string) => expect(html).not.toMatch(/data-k2-part="Loading"|aria-busy="true"|data-placeholder/);

test("Personen: figures, groups and rows stand in the first HTML; the address asks the service", async () => {
  const { status, html, text, listQuery } = await get("/admin/people?view=guests&status=locked,invited&admin=no&q=oswald");
  expect(status).toBe(200);
  noLoader(html);
  expect(text).toContain("Tom Oswald");
  expect(text).toContain("wird morgen gelöscht");
  expect(listQuery).toEqual({
    kind: "guest",
    search: "oswald",
    groupIds: undefined,
    admin: false,
    statuses: ["invited", "locked"],
    seen: undefined,
    passkey: undefined,
    source: undefined,
  });
  // an address this list does not know opens the whole list
  expect((await get("/admin/people?view=robots&status=weird&member-of=not-an-id")).listQuery).toMatchObject({
    kind: undefined,
    statuses: undefined,
    groupIds: undefined,
  });
});

test("Personen: inherited group hints preserve exact labels and identifiers in the first German HTML", async () => {
  const record = {
    ...milan.record!,
    groups: [
      { ...milan.record!.groups[0]!, name: "stock-team", label: "aaa Team" },
      { ...milan.record!.groups[1]!, name: "store-team", label: "aaa Team" },
      { ...milan.record!.groups[0]!, id: "0193f2a4-71c8-7000-9000-000000000852", name: "office", label: "kleines Büro" },
    ],
    inherited: [
      {
        id: "0193f2a4-71c8-7000-9000-000000000850",
        name: "all-teams",
        via: ["stock-team", "store-team", "office"],
      },
    ],
  } satisfies PersonRecord;
  const { status, text } = await get(`/admin/people/${record.id}`, user, record);
  expect(status).toBe(200);
  expect(text).toContain("aaa Team (stock-team), aaa Team (store-team), kleines Büro");
});

test.each([
  { locale: "de", via: "Buchhaltung (buchhaltung), Buchhaltung (accounting-east)", single: "Only-Accounting über Buchhaltung" },
  { locale: "en", via: "through buchhaltung, Buchhaltung", single: "only-accounting through buchhaltung" },
])("Personen: $locale legacy names collide only after display formatting", async (scenario) => {
  const accounting = { name: "buchhaltung", label: null };
  const other = { name: "accounting-east", label: "Buchhaltung" };
  const record = {
    ...milan.record!,
    groups: [
      { id: "0193f2a4-71c8-7000-9000-000000000852", ...accounting, description: null, source: "core", manages: false },
      { id: "0193f2a4-71c8-7000-9000-000000000853", ...other, description: null, source: "core", manages: false },
    ],
    inherited: [
      { id: "0193f2a4-71c8-7000-9000-000000000850", name: "all-teams", via: [accounting.name, other.name] },
      { id: "0193f2a4-71c8-7000-9000-000000000851", name: "only-accounting", via: [accounting.name] },
    ],
  } satisfies PersonRecord;
  const { status, text } = await get(`/admin/people/${record.id}`, user, record, scenario.locale);
  expect(status).toBe(200);
  expect(text).toContain(scenario.via);
  expect(text).toContain(scenario.single);
});

test("Gruppen: administrators first, then both sources; FreeIPA's nesting and managers stay with FreeIPA", async () => {
  const { status, html, text } = await get("/admin/groups");
  expect(status).toBe(200);
  noLoader(html);
  expect(text).toContain("Administratoren");
  expect(text).toMatch(/Werkstatt .*?2 Gruppen 2 Verwalter 4 Apps/);
  expect(text).toContain("in FreeIPA");
  expect(html).toContain('href="/admin/people?admin=yes"');
  expect(html).toContain("/app/accounts/groups?scope=all&amp;provider=ipa");
});

test("Gruppen: a manager reads their own without the admin bar, a member is shown the way to the groups", async () => {
  const manager = { ...user, roles: ["user", "group-manager"], managesGroupIds: [groups[0]!.id] } satisfies User;
  const own = await get("/admin/groups", manager);
  expect(own.status).toBe(200);
  expect(own.text).toContain("Gruppen, die du verwaltest");
  expect(own.directory?.actor.roles).toEqual(["user", "group-manager"]);
  // neither the bar nor who administers this Cloud
  for (const href of ["/admin/people", "/admin/signin", "/admin/base"]) expect(own.html).not.toContain(`href="${href}`);
  expect(own.text).not.toContain("Ada Renz, Clara Neumann");

  const member = await get("/admin/groups", { ...user, roles: ["user"] });
  expect(member.status).toBe(403);
  expect(member.html).toContain('href="/app/accounts/groups"');
  expect(member.text).not.toContain("Werkstatt");
});
