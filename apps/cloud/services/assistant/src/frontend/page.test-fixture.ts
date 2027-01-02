import { spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import * as live from "@k2b/cloud/ai/live";
import * as aiServer from "@k2b/cloud/ai/server";
import * as capabilityServer from "@k2b/cloud/capabilities/server";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import * as rail from "@k2b/cloud/services/rail-snapshot";
import { Hono } from "hono";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import { aiConfigRequestScope } from "../../../../../../scripts/fixtures/ai-config-scope";

const root = mkdtempSync(join(tmpdir(), "assistant-page-integration-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: handler } = await import("./page");
const { startPage } = await import("../pwa/page");

export const addPageReader = async (uid: string): Promise<User> => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name, mail, given_name, sn)
    VALUES (${uid}, 'local', 'user', 'Page Reader', ${`${uid}@example.test`}, 'Page', 'Reader')
    RETURNING id
  `;
  return {
    id: row!.id,
    uid,
    roles: ["user"],
    provider: "local",
    profile: "user",
    givenname: "Page",
    sn: "Reader",
    displayName: "Page Reader",
    mail: `${uid}@example.test`,
    avatarHash: null,
    ipa: null,
    accountExpires: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
  };
};

/**
 * The page of the Assistant at both of its addresses, and its start on the phone, over the database that the platform clients are bound to. Core's Code
 * queries, its recordings, the rail of the shell and the live cursor have empty answers.
 */
export const prepareAssistantPage = () => {
  const spies: { mockRestore(): void }[] = [
    spyOn(capabilityServer, "invokeCapabilityWithDataSchema").mockImplementation(async (invocation, schema) => {
      // Empty answers: a Code page, or the open questions (`ai.open_questions`, a count beside its items).
      for (const empty of [
        { items: [], nextCursor: null },
        { items: [], count: 0 },
      ]) {
        const parsed = schema.safeParse(empty);
        if (parsed.success) return { ok: true, data: { data: parsed.data } };
      }
      throw new Error(`no empty answer fits ${invocation.capabilityId}`);
    }),
    spyOn(rail, "readRailSnapshot").mockResolvedValue({
      revision: 0,
      visibility: {},
      shortcuts: [],
      showNames: true,
      managedShortcuts: [],
    }),
    spyOn(live.aiLive, "cursor").mockResolvedValue("s6t.cloud-live-core.0"),
    spyOn(aiServer, "readRecordings").mockResolvedValue([]),
  ];
  return {
    /** The cookie names the person, so a stand-in for Core knows who asks. */
    request: (user: User, href: string, credential: "session" | "read" = "session") => {
      const app = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>();
      app.use("*", aiConfigRequestScope);
      app.use("*", async (c, next) => {
        c.set("actor", { kind: "user", user, sessionKind: "app" });
        c.set("accessSubject", { type: "user", userId: user.id });
        c.set("credentialKind", credential === "read" ? "oauth" : "session");
        c.set("credentialScopes", credential === "read" ? ["read"] : []);
        c.set("user", user);
        c.set("runtime", { apps: [] });
        await next();
      });
      app.get("/app/assistant", ...handler);
      app.get("/app/assistant/panel", ...handler);
      app.get("/pwa/assistant", ...startPage);
      return app.request(href, { headers: { cookie: `session_token=${user.id}` } });
    },
    restore: () => {
      for (const spy of spies.splice(0)) spy.mockRestore();
    },
  };
};
