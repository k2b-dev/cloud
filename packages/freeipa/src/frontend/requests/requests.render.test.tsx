import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { Hono } from "hono";
import { stubRailSnapshot } from "../../../../../tests/fixtures/rail-snapshot";
import { registerSsrTestPlugin } from "../../../../ui/test/ssr-test-plugin";
import * as requests from "../../backend/requests";
import { requestDeps } from "../../backend/requests/deps";
import { requestMessages } from "./messages";

const root = mkdtempSync(join(tmpdir(), "freeipa-requests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { requestsPage } = await import("./requests.page");
const { confirmPage, requestPage } = await import("./request.page");

const local: User = {
  id: "11111111-1111-4111-8111-111111111111",
  uid: "ada",
  roles: ["user", "admin"],
  provider: "local",
  profile: "user",
  givenname: "Ada",
  sn: "Lovelace",
  displayName: "Ada Lovelace",
  mail: "ada@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
};

/** The same person with a FreeIPA account. */
const ipa: User = {
  ...local,
  provider: "ipa",
  ipa: {
    uidNumber: 10_042,
    phone: null,
    employeeType: null,
    mobile: null,
    address: { street: null, postalCode: null, city: null, state: null },
    passwordExpires: null,
    lastLoginIpa: null,
    syncedAt: "2026-12-01T09:00:00.000Z",
    sshPublicKeys: [],
    sshFingerprints: [],
  },
};

const read = (html: string) =>
  html
    .replace(/<script[\s\S]*?<\/script>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ");

const request = (overrides: Partial<requests.AccountRequest>): requests.AccountRequest => ({
  id: "00000000-0000-4000-8000-000000000001",
  account: null,
  handle: null,
  email: "grace@example.test",
  givenName: "Grace",
  familyName: "Hopper",
  displayName: null,
  phone: null,
  comment: null,
  status: "pending",
  failure: null,
  failureSource: null,
  createdAt: "2026-12-01T09:00:00.000Z",
  ...overrides,
});

/** The pages behind a router that signs `user` in, or nobody. */
const appFor = (user: User | null) => {
  const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
  app.use("*", async (c, next) => {
    if (user) {
      c.set("actor", { kind: "user", user });
      c.set("user", user);
    }
    c.set("runtime", { apps: [] });
    await next();
  });
  app.get("/admin/freeipa/requests", ...requestsPage);
  app.get("/share/freeipa/request", ...requestPage);
  app.get("/share/freeipa/request/confirm", ...confirmPage);
  return app;
};

const de = { headers: { "Accept-Language": "de" } };

test("the requests list names each person, their Cloud account and the state; a failed read shows the way to load again", async () => {
  const list = spyOn(requests, "listRequests").mockResolvedValue({
    requests: [
      request({}),
      request({
        id: "00000000-0000-4000-8000-000000000002",
        account: "22222222-2222-4222-8222-222222222222",
        handle: "linus",
        email: "linus@example.test",
        givenName: "Linus",
        familyName: "Torvalds",
        displayName: "Linus T.",
        failure: "directory_unavailable",
      }),
    ],
    next: null,
  });
  const spies = [stubRailSnapshot(), list];
  try {
    const response = await appFor(local).request("/admin/freeipa/requests", de);
    const html = await response.text();
    expect(response.status, html).toBe(200);
    const text = read(html);
    expect(text).toContain("Grace Hopper");
    expect(text).toContain("grace@example.test");
    expect(text).toContain("Keins");
    expect(text).toContain("Wartet");
    expect(text).toContain("Linus T.");
    expect(text).toContain("Angehalten");
    list.mockRejectedValue(new Error("database down"));
    const failed = read(await (await appFor(local).request("/admin/freeipa/requests", de)).text());
    expect(failed).toContain("Die Anträge wurden nicht geladen.");
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});

test("the request page: closed, the form for everyone, and in its place what a signed-in person already has", async () => {
  const accepting = spyOn(requestDeps, "accepting").mockResolvedValue(false);
  const waiting = spyOn(requests, "requestOf").mockResolvedValue(null);
  try {
    const closed = await appFor(null).request("/share/freeipa/request", de);
    expect(closed.headers.get("cache-control")).toBe("private, no-store");
    expect(read(await closed.text())).toContain("Kontoanträge sind geschlossen");

    accepting.mockResolvedValue(true);
    const anonymous = read(await (await appFor(null).request("/share/freeipa/request", de)).text());
    expect(anonymous).toContain("FreeIPA-Konto beantragen");
    expect(anonymous).toContain("Vorname");
    expect(anonymous).toContain("E-Mail");
    expect(anonymous).toContain("Antrag senden");

    expect(read(await (await appFor(ipa).request("/share/freeipa/request", de)).text())).toContain("Du hast schon ein FreeIPA-Konto");

    // an old sign-in: the login asks for the credentials again, instead of sending a signed-in person straight back
    const stale = await (await appFor(local).request("/share/freeipa/request", de)).text();
    expect(read(stale)).toContain("Bestätige, dass du es bist");
    const login = new URL(stale.match(/href="(\/auth\/login\?[^"]+)"/)?.[1]?.replace(/&amp;/g, "&") ?? "", "https://cloud.example.test");
    expect(new URL(login.searchParams.get("redirectTo") ?? "", "https://cloud.example.test").searchParams.get("reauthenticate")).toBe("1");

    waiting.mockResolvedValue(request({ account: "11111111-1111-4111-8111-111111111111" }));
    const own = read(await (await appFor(local).request("/share/freeipa/request", de)).text());
    expect(own).toContain("Dein Antrag wartet");
    expect(own).toContain("Antrag zurückziehen");
  } finally {
    accepting.mockRestore();
    waiting.mockRestore();
  }
});

test("the confirmation link asks before it confirms and keeps its token out of every referrer", async () => {
  const asked = await appFor(null).request("/share/freeipa/request/confirm?token=abc", de);
  expect(asked.headers.get("referrer-policy")).toBe("no-referrer");
  expect(read(await asked.text())).toContain("E-Mail bestätigen");
  const without = read(await (await appFor(null).request("/share/freeipa/request/confirm", de)).text());
  expect(without).toContain("Dieser Link gilt nicht mehr");
});

test("the request messages are complete in every locale", () => {
  expect(requestMessages.check()).toEqual([]);
});
