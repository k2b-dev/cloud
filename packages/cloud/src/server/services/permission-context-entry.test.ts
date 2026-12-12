import { expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { person } from "../../_internal/define-app.test-fixture";
import type { AuthContext } from "../middleware/auth";
import * as authentication from "../middleware/auth";
import { auth } from "../middleware/auth";
import { createPermissionContext, defineFactLoader, defineRule, type PermissionContext } from "./permission-context";

test("the application router creates its own context after route authentication", async () => {
  type Entry = AuthContext & { Variables: { permissions: PermissionContext } };
  let authenticated = false,
    loads = 0;
  const seen: PermissionContext[] = [];
  const loader = defineFactLoader({
    name: "router.entry",
    load: async (_scope, ids) => {
      loads++;
      return new Map(ids.map((id) => [id, true]));
    },
  });
  const rule = defineRule({ name: "router.entry", loader, decide: () => "read" });
  const authenticate = spyOn(authentication, "loadAuthenticatedActor").mockImplementation(async (c) => {
    c.set("actor", { kind: "user", user: person });
    c.set("accessSubject", { type: "user", userId: person.id });
    c.set("credentialKind", "session");
    authenticated = true;
    return { actor: c.get("actor"), user: person, token: null };
  });
  try {
    const inner = new Hono<Entry>()
      .use(auth.requireRole("user"))
      .use(async (c, next) => {
        expect(authenticated).toBe(true);
        expect(c.get("permissions")).toBeUndefined();
        const permissions = createPermissionContext(auth.getAuthority(c), { signal: c.req.raw.signal });
        c.set("permissions", permissions);
        seen.push(permissions);
        await next();
      })
      .get("/", async (c) => {
        expect((await c.get("permissions").require(rule, "target", "read")).ok).toBe(true);
        expect((await c.get("permissions").require(rule, "target", "read")).ok).toBe(true);
        return c.text("ready");
      });
    const outer = new Hono<Entry>()
      .use(async (c, next) => {
        c.set(
          "permissions",
          createPermissionContext({
            actor: { kind: "user", user: person },
            accessSubject: { type: "user", userId: person.id },
            credentialKind: "session",
            scopes: [],
          }),
        );
        await next();
      })
      .all("*", (c) => inner.fetch(c.req.raw, c.env));
    for (let i = 0; i < 2; i++) {
      authenticated = false;
      expect((await outer.request("/")).status).toBe(200);
    }
    expect(new Set(seen).size).toBe(2);
    expect(loads).toBe(2);
  } finally {
    authenticate.mockRestore();
  }
});
