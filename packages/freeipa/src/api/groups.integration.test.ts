import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { accountSource, session } from "@k2b/cloud/services";
import { buildProjectedUser } from "@k2b/cloud/services/session/user";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { storeSyncFacts } from "../backend/accounts/linux";
import { groupService } from "../backend/groups";
import { migrate } from "../migrate";
import routes from "./index";

// The list cost test stores directory facts; keep them out of the shared database.
if (testInfra.database && testInfra.nats && testInfra.valkey) {
  const database = await useMigratedDatabase("freeipa_group_routes");
  afterAll(() => database.drop());
}
await import("../../../../scripts/fixtures/authorization-preload");

const uid = crypto.randomUUID();
const account = (handle: string) => ({
  externalId: `u-${handle}`,
  handle,
  profile: "user" as const,
  givenName: handle,
  familyName: "Example",
  displayName: `${handle} Example`,
  email: null,
  expiresAt: null,
  locked: false,
  admin: false,
});
const accounts = [account("ada"), account("ivy")];
/** Staff contains `teams` groups that each list ada; ivy is in leads, which manages staff. */
const seed = (teams: number) => {
  const team = Array.from({ length: teams }, (_, n) => `g-team-${String(n).padStart(2, "0")}`);
  const group = (externalId: string) => ({ externalId, handle: externalId.slice(2), description: null, gidNumber: null, excluded: false });
  return storeSyncFacts(42, {
    accounts,
    identities: accounts.map((a, n) => ({
      externalId: a.externalId,
      handle: a.handle,
      uidNumber: 1000 + n,
      gidNumber: 1000 + n,
      home: `/home/${a.handle}`,
      shell: "/bin/bash",
      preserved: false,
    })),
    groups: [],
    memberships: [],
    directory: {
      groups: ["g-staff", "g-leads", ...team].map(group),
      memberUsers: [{ group: "g-leads", member: "u-ivy" }, ...team.map((g) => ({ group: g, member: "u-ada" }))],
      memberGroups: team.map((g) => ({ group: "g-staff", member: g })),
      managerUsers: [],
      managerGroups: [{ group: "g-staff", member: "g-leads" }],
    },
  });
};
const call = (method: string, path: string, body?: unknown, token = "member") =>
  routes.request(
    new Request(`http://localhost/groups${path}`, {
      method,
      headers: { "content-type": "application/json", cookie: `session_token=${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );

suiteFor(
  "database",
  "valkey",
  "nats",
)("FreeIPA group routes", () => {
  beforeAll(migrate);
  test("full users reach membership writes through the service; administrative routes stay closed", async () => {
    const user = buildProjectedUser({ id: uid, uid: "manager", provider: "ipa", profile: "user" });
    const auth = spyOn(session, "authenticateRequest").mockResolvedValue({
      user,
      data: { userId: user.id, sid: "web", authEpoch: 0, expiresAt: "2099-01-01T00:00:00Z", kind: "web" },
    });
    const member = spyOn(groupService, "addMember").mockResolvedValue({
      ok: false,
      error: { code: "forbidden", message: "Not an effective manager" },
    });
    const create = spyOn(groupService, "create");
    try {
      const response = await call("POST", "/g-staff/members", { kind: "user", externalId: "u-ada" });
      expect(response.status).toBe(403);
      expect(member).toHaveBeenCalledWith({ userId: user.id, roles: user.roles }, "g-staff", { kind: "user", externalId: "u-ada" });
      for (const [method, path, body] of [
        ["POST", "", { handle: "staff" }],
        ["PATCH", "/g-staff", { description: "changed" }],
        ["PUT", "/g-staff/posix", {}],
        ["DELETE", "/g-staff", {}],
        ["POST", "/g-staff/managers", { kind: "user", externalId: "u-ada" }],
        ["DELETE", "/g-staff/managers", { kind: "user", externalId: "u-ada" }],
        ["GET", "/g-staff/access", undefined],
      ] as const)
        expect((await call(method, path, body)).status, `${method} ${path}`).toBe(403);
      expect(create).not.toHaveBeenCalled();
      expect((await call("POST", "/g-staff/members", { kind: "service_account", externalId: "x" })).status).toBe(400);
      expect((await call("POST", "/g-staff/members", { kind: "user", externalId: "x".repeat(256) })).status).toBe(400);
    } finally {
      auth.mockRestore();
      member.mockRestore();
      create.mockRestore();
    }
  });

  test("guest accounts and anonymous visitors cannot read groups", async () => {
    const guest = buildProjectedUser({ id: uid, uid: "guest", provider: "local", profile: "guest" });
    const auth = spyOn(session, "authenticateRequest").mockResolvedValue({
      user: guest,
      data: { userId: guest.id, sid: "web", authEpoch: 0, expiresAt: "2099-01-01T00:00:00Z", kind: "web" },
    });
    try {
      expect((await call("GET", "")).status).toBe(403);
    } finally {
      auth.mockRestore();
    }
    expect((await call("GET", "", undefined, "missing")).status).toBe(401);
  });

  test("L2: the list carries each group's member count and canManage for one fact read, at any page size or group count", async () => {
    const user = buildProjectedUser({ id: uid, uid: "ivy", provider: "ipa", profile: "user" });
    const auth = spyOn(session, "authenticateRequest").mockResolvedValue({
      user,
      data: { userId: user.id, sid: "web", authEpoch: 0, expiresAt: "2099-01-01T00:00:00Z", kind: "web" },
    });
    const binding = spyOn(accountSource, "externalIdOf").mockResolvedValue({
      ok: true,
      data: { owned: true, generation: 42, externalId: "u-ivy", usable: true, profile: "user" },
    });
    type Page = { groups: { externalId: string; members: number; canManage: boolean }[]; next: string | null };
    const cost = async (teams: number, query: string) => {
      await seed(teams);
      // A running Cloud keeps settings and rate-limit state warm; the first request fills them, the second one counts.
      expect((await call("GET", query)).status).toBe(200);
      const meter = await meterSql();
      try {
        let page: Page | undefined;
        const statements = await meter.during(async () => {
          const response = await call("GET", query);
          expect(response.status).toBe(200);
          page = (await response.json()) as Page;
        });
        return { statements, page };
      } finally {
        await meter.close();
      }
    };
    try {
      const small = await cost(1, "");
      const large = await cost(48, "");
      const paged = await cost(48, "?limit=1");
      expect(small.page?.groups.map((g) => [g.externalId, g.members, g.canManage])).toEqual([
        ["g-leads", 1, false],
        ["g-staff", 1, true],
        ["g-team-00", 1, false],
      ]);
      expect(large.page?.groups).toHaveLength(50);
      expect(large.page?.groups.find((g) => g.externalId === "g-staff")).toMatchObject({ members: 1, canManage: true });
      expect(paged.page?.groups).toHaveLength(1);
      expect(small.statements.filter((s) => s.includes("'generation'"))).toHaveLength(1);
      expect(large.statements).toEqual(small.statements);
      expect(paged.statements).toEqual(small.statements);
      // FreeIPA's own statements only: Core's binding reads before and after the facts are mocked here.
      expect(small.statements).toHaveLength(1);
    } finally {
      auth.mockRestore();
      binding.mockRestore();
    }
  });

  test("the group screen's overview reads one group for one fact read and its delivery state, at any group count", async () => {
    const user = buildProjectedUser({ id: uid, uid: "ivy", provider: "ipa", profile: "user" });
    const auth = spyOn(session, "authenticateRequest").mockResolvedValue({
      user,
      data: { userId: user.id, sid: "web", authEpoch: 0, expiresAt: "2099-01-01T00:00:00Z", kind: "web" },
    });
    const binding = spyOn(accountSource, "externalIdOf").mockResolvedValue({
      ok: true,
      data: { owned: true, generation: 42, externalId: "u-ivy", usable: true, profile: "user" },
    });
    type Overview = {
      group: { externalId: string };
      canManage: boolean;
      contained: { externalId: string; members: number }[];
      managers: { groups: { externalId: string; members: number }[]; effective: { handle: string }[] };
      members: { all: number; direct: number; first: { handle: string; via: { handle: string } | null }[] };
      access?: unknown;
    };
    const cost = async (teams: number, query: string) => {
      await seed(teams);
      expect((await call("GET", `/g-staff/overview${query}`)).status).toBe(200);
      const meter = await meterSql();
      try {
        let body: Overview | undefined;
        const statements = await meter.during(async () => {
          const response = await call("GET", `/g-staff/overview${query}`);
          expect(response.status).toBe(200);
          body = (await response.json()) as Overview;
        });
        return { statements, body };
      } finally {
        await meter.close();
      }
    };
    try {
      const small = await cost(1, "");
      const large = await cost(48, "");
      const direct = await cost(48, "?direct=true");
      expect(small.body).toMatchObject({
        group: { externalId: "g-staff" },
        canManage: true,
        contained: [{ externalId: "g-team-00", members: 1 }],
        managers: { groups: [{ externalId: "g-leads", members: 1 }], effective: [{ handle: "ivy" }] },
        members: { all: 1, direct: 0, first: [{ handle: "ada", via: { handle: "team-00" } }] },
      });
      // a person who is not an administrator learns nothing about the grants
      expect(small.body && "access" in small.body).toBe(false);
      expect(large.body?.contained).toHaveLength(48);
      expect(direct.body?.members).toEqual({ all: 1, direct: 0, first: [] });
      // the facts in one statement and the delivery state in one, whatever the directory holds
      expect(small.statements.filter((s) => s.includes("'generation'"))).toHaveLength(1);
      expect(small.statements).toHaveLength(2);
      expect(large.statements).toEqual(small.statements);
      expect(direct.statements).toEqual(small.statements);
    } finally {
      auth.mockRestore();
      binding.mockRestore();
    }
  });

  test("a reader who does not manage the group sees through which group each person belongs", async () => {
    await seed(1);
    // ada belongs to staff through team-00 but manages nothing; eve has no place in the directory at all
    for (const reader of ["ada", "eve"]) {
      const user = buildProjectedUser({ id: uid, uid: reader, provider: "ipa", profile: "user" });
      const auth = spyOn(session, "authenticateRequest").mockResolvedValue({
        user,
        data: { userId: user.id, sid: "web", authEpoch: 0, expiresAt: "2099-01-01T00:00:00Z", kind: "web" },
      });
      const binding = spyOn(accountSource, "externalIdOf").mockResolvedValue({
        ok: true,
        data: { owned: true, generation: 42, externalId: `u-${reader}`, usable: true, profile: "user" },
      });
      try {
        const overview = await call("GET", "/g-staff/overview");
        expect(overview.status).toBe(200);
        expect(await overview.json()).toMatchObject({
          canManage: false,
          members: { all: 1, direct: 0, first: [{ handle: "ada", via: { externalId: "g-team-00", handle: "team-00" } }] },
        });
        const members = await call("GET", "/g-staff/members");
        expect(members.status).toBe(200);
        expect(((await members.json()) as { users: unknown[] }).users).toEqual([
          expect.objectContaining({ handle: "ada", via: { externalId: "g-team-00", handle: "team-00" } }),
        ]);
      } finally {
        auth.mockRestore();
        binding.mockRestore();
      }
    }
  });
});
