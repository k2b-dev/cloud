import { beforeAll, expect, spyOn, test } from "bun:test";
import { session } from "@k2b/cloud/services";
import { buildProjectedUser } from "@k2b/cloud/services/session/user";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import "../../../../scripts/fixtures/authorization-preload";
import { groupService } from "../backend/groups";
import { migrate } from "../migrate";
import routes from "./index";

const uid = crypto.randomUUID();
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
});
