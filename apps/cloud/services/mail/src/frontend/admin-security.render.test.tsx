import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { err, fail, ok } from "@k2b/stdlib";
import { Hono } from "hono";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import { stubRailSnapshot } from "../../../../../../tests/fixtures/rail-snapshot";
import { securityIdentities, securityPolicies, securityReports } from "../../test/fixtures/mail-admin-security";
import { app as mailApp } from "../config";
import { security } from "../service";
import * as resources from "../service/public-resources";

// Cloud administration › Mail › Security renders on v2 from the server: the figures, the tab of the address with its
// own search, the other tabs keeping theirs, and a list that cannot load as a failure in its place.
const root = mkdtempSync(join(tmpdir(), "mail-admin-security-render-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: page } = await import("./admin-security");

const admin = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "admin",
  roles: ["user", "admin"],
  provider: "local",
  profile: "user",
  givenname: "Ada",
  sn: "Admin",
  displayName: "Ada Admin",
  mail: "admin@example.org",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
} satisfies User;

const spies: { mockRestore: () => void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

const server = (policiesOk = true, position: number | null = null) => {
  spies.push(
    stubRailSnapshot(),
    spyOn(security, "countReportsPerDay").mockResolvedValue(
      ok(Array.from({ length: 30 }, (_, index) => ({ day: `2026-11-${index}`, count: index % 5 === 0 ? 2 : 0 }))),
    ),
    spyOn(security, "adminOverview").mockResolvedValue(
      ok({ reports: 143, open: 110, rules: 4, identities: 2, trusted: 1, blocking: 2, paused: 1, protected: 2, position }),
    ),
    spyOn(resources, "publicIds").mockImplementation(
      async (_table, ids) => new Map(ids.flatMap((id) => (id ? [[id, "Box001"] as const] : []))),
    ),
    spyOn(security, "listReports").mockImplementation(async (_context, query) =>
      ok(securityReports.filter((row) => !query.q || row.senderAddress?.includes(query.q))),
    ),
    spyOn(security, "listPolicies").mockResolvedValue(policiesOk ? ok(securityPolicies) : fail(err.internal("offline"))),
    spyOn(security, "listProtectedIdentities").mockResolvedValue(ok(securityIdentities)),
    spyOn(security, "getSettings").mockResolvedValue(
      ok({ trustedAuthservIds: ["mx.werkstatt.example.org"], updatedAt: "2026-11-26T08:10:00.000Z" }),
    ),
  );
  const hono = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
  hono.use("*", async (c, next) => {
    c.set("actor", { kind: "user", user: admin });
    c.set("accessSubject", { type: "user", userId: admin.id });
    c.set("credentialKind", "session");
    c.set("user", admin);
    // Mail is installed with its admin page (shown as to a person without app access rules)
    c.set("runtime", { apps: [{ ...mailApp.meta, access: undefined, adminHref: "/admin/mail" }] });
    await next();
  });
  hono.get("/admin/mail/security", ...page);
  return hono;
};

const html = async (hono: Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>, path: string) => {
  const response = await hono.request(path, { headers: { "Accept-Language": "de" } });
  expect(response.status).toBe(200);
  return response.text();
};

test("the reports tab renders with the figures, filtered by its own search, and nothing loading", async () => {
  const page = await html(server(), "/admin/mail/security?reports=paypal&rules=kern");
  expect(security.listReports).toHaveBeenCalledWith(expect.anything(), { q: "paypal", offset: 0, limit: 51 });
  expect(security.listPolicies).not.toHaveBeenCalled();
  expect(security.listProtectedIdentities).not.toHaveBeenCalled();
  expect(page).toContain('data-k2-part="Band"');
  // the open reports carry their real trend: reports received per day
  expect(page).toContain('data-k2-part="Spark"');
  expect(page).toContain("rechnung@paypal-konto-sicherheit.example.org");
  expect(page).not.toContain("lieferung@dhl-zustellung.example.org");
  expect(page).toContain('href="/admin/mail/security?view=rules&amp;reports=paypal&amp;rules=kern"');
  expect(page).toMatch(/<a [^>]*aria-current="page" data-level="2" href="\/admin\/mail\/security"/);
  expect(page).not.toContain('aria-busy="true"');
});

test("the rules tab shows its rules, and a list that cannot load fails in its place", async () => {
  const rules = await html(server(), "/admin/mail/security?view=rules");
  expect(rules).toContain("login-microsoft-verify.example.org");
  expect(rules).not.toContain("rechnung@paypal-konto-sicherheit.example.org");
  for (const spy of spies.splice(0)) spy.mockRestore();
  const failed = await html(server(false), "/admin/mail/security?view=rules");
  expect(failed).toContain('data-k2-part="Failed"');
});

const plain = (part = "") => part.replace(/<[^>]*>/g, "").trim();
/** The state in the list's place: its motif, its title, its one sentence and its underlined actions. */
const place = (page: string) => ({
  motif: page.match(/data-k2-part="Illustration" data-name="([a-z]+)"/)?.[1],
  title: plain(page.match(/<h2\b[^>]*k2-state-title[^>]*>([\s\S]*?)<\/h2>/)?.[1]),
  text: plain(page.match(/<span\b[^>]*k2-state-text[^>]*>([\s\S]*?)<\/div>/)?.[1]),
  actions: [...page.matchAll(/<(?:a|button)\b[^>]*k2-state-inline[^>]*>([\s\S]*?)<\/(?:a|button)>/g)].map((match) => plain(match[1])),
});

test("a list without entries, a search without a match and a failed list each show a motif, a title and one sentence with its action", async () => {
  const hono = server();
  spyOn(security, "listPolicies").mockResolvedValue(ok([]));
  const empty = await html(hono, "/admin/mail/security?view=rules");
  expect(place(empty)).toEqual({
    motif: "welcome",
    title: "Noch keine Regeln",
    text: "Du kannst eine Regel hinzufügen, die für alle Postfächer gilt.",
    actions: ["eine Regel hinzufügen"],
  });
  const none = await html(hono, "/admin/mail/security?view=rules&rules=kern&reports=paypal");
  expect(place(none)).toEqual({
    motif: "search",
    title: "Keine Treffer für „kern“",
    text: "Du kannst die Suche leeren oder einen anderen Begriff eingeben.",
    actions: ["die Suche leeren"],
  });
  // clearing one tab's search keeps the other tab's
  expect(none.match(/<a\b[^>]*k2-state-inline[^>]*>/)?.[0]).toContain('href="/admin/mail/security?view=rules&amp;reports=paypal"');
  for (const spy of spies.splice(0)) spy.mockRestore();
  const failed = await html(server(false), "/admin/mail/security?view=rules");
  const { text, ...rest } = place(failed);
  expect(rest).toEqual({ motif: "error", title: "Regeln nicht geladen", actions: ["erneut versuchen"] });
  // the service's reason stands before the way out
  expect(text).toMatch(/^\S.*[.!?] Du kannst es erneut versuchen\.$/);
});

test("opening a filtered report past the hundredth result restores its batch and leaves the search in the back link", async () => {
  const id = securityReports[0]!.id;
  const page = await html(server(true, 104), `/admin/mail/security?reports=paypal&open=${id}`);
  expect(security.adminOverview).toHaveBeenCalledWith(expect.anything(), { view: "reports", q: "paypal", open: id });
  expect(security.listReports).toHaveBeenCalledWith(expect.anything(), { q: "paypal", limit: 51, offset: 100 });
  expect(page).toContain('href="/admin/mail/security?reports=paypal&amp;offset=100"');
  expect(page).toContain('href="/admin/mail/security?reports=paypal"');
  expect(page).toContain("Box001");
});
