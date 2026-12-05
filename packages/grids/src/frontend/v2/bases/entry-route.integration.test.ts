import { afterAll, beforeAll, describe, expect, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import type { CloudRuntime, User } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { invalidateSettingsCache, writeKey } from "@k2b/cloud/services/settings/store";
import { Hono } from "hono";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../../../scripts/fixtures/platform";
import { requireInfraUrl, testFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import { stubRailSnapshot } from "../../../../../../tests/fixtures/rail-snapshot";
import { registerSsrTestPlugin } from "../../../../../ui/test/ssr-test-plugin";

const root = mkdtempSync(join(tmpdir(), "grids-entry-route-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { app } = await import("../../../config");
const { v2PageRoutes } = await import("../index");
const { GRIDS_V2_BASE } = await import("../paths");
const { createBase, deleteBase } = await import("../../../v2/bases");
const { createTransfer } = await import("../../../v2/transfers");

// Grids v2's entry address through its real page route: with a base it opens the base changed last, and what the
// address asks for goes along, so an import the address names (with its typed name and its file's fingerprint) shows
// its dialog again on that base's home after a reload.

const routeTest = testFor("database", "nats", "valkey", "rsql");
const tag = crypto.randomUUID().slice(0, 8);

describe("Grids v2 entry on the page route", () => {
  const bases: string[] = [];
  let anna: { id: string; cookie: string } | undefined;
  const spies: { mockRestore: () => void }[] = [];
  let database: Awaited<ReturnType<typeof useMigratedDatabase>> | undefined;

  const caller = (id: string) => {
    const user: User = {
      id,
      uid: `entry-route-${id}`,
      roles: ["user"],
      provider: "local",
      profile: "user",
      givenname: "Anna",
      sn: "Test",
      displayName: "Anna Test",
      mail: null,
      avatarHash: null,
      accountExpires: null,
      lastLoginLocal: null,
      memberofGroup: [],
      memberofGroupIds: [],
      manages: [],
      managesGroupIds: [],
      ipa: null,
    };
    return { actor: { kind: "user" as const, user }, accessSubject: { type: "user" as const, userId: id } };
  };

  beforeAll(async () => {
    if (!testInfra.database || !testInfra.rsql || !testInfra.nats || !testInfra.valkey) return;
    database = await useMigratedDatabase("grids_v2_entry_route");
    // the session comes from Core's identity authority, which only the Core process may hold: made before Grids binds
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, given_name, sn, last_login_local)
      VALUES (${`entry-route-anna-${tag}`}, 'local', 'user', ${`Anna ${tag}`}, 'Anna', 'Test', now())
      RETURNING id`;
    anna = { id: row!.id, cookie: `session_token=${await createTestSession(row!.id)}` };
    clearProcessApplicationId();
    bindProcessApplicationId("grids");
    const url = new URL(requireInfraUrl("rsql"));
    await writeKey("rsql.url", url.toString().replace(/\/+$/, ""));
    await writeKey("rsql.api_token", process.env.RSQL_API_TOKEN ?? "cloud-code-test-token");
    await writeKey("rsql.allowed_targets", [url.hostname]);
    await invalidateSettingsCache(["rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
    const settings = app.settings;
    const get = settings.get.bind(settings);
    spies.push(
      stubRailSnapshot(),
      spyOn(settings, "get").mockImplementation((async (key: string) => (key === "grids.v2_preview" ? true : get(key as never))) as never),
    );
  }, 120_000);
  afterAll(async () => {
    for (const spy of spies.splice(0)) spy.mockRestore();
    if (!database) return;
    if (anna) for (const id of bases) await deleteBase(id, caller(anna.id)).catch(() => undefined);
    clearProcessApplicationId();
    await database.drop();
  });

  const must = <T>(result: { ok: true; data: T } | { ok: false; error: { message: string } }): T => {
    if (!result.ok) throw new Error(result.error.message);
    return result.data;
  };

  routeTest(
    "with a base, the entry opens it and keeps the import the address names, so its dialog shows again",
    async () => {
      if (!anna) throw new Error("the person is made before the test");
      const owner = caller(anna.id);
      const base = must(await createBase({ name: "Werkstatt" }, owner));
      bases.push(base.id);
      const transfer = must(
        await createTransfer(
          { kind: "import", key: crypto.randomUUID(), name: "Werkstatt (Kopie)", fileName: "werkstatt-2026-11-30.sqlite", bytes: 4096 },
          owner,
        ),
      );
      const server = new Hono<AuthContext & { Variables: { runtime: CloudRuntime } }>()
        .use("*", async (c, next) => {
          c.set("runtime", { apps: [] });
          await next();
        })
        .route(GRIDS_V2_BASE, v2PageRoutes);
      const page = (address: string) =>
        server.request(`https://cloud.example.test${address}`, { headers: { cookie: anna!.cookie, "accept-language": "de" } });

      const search = `?import=${transfer.id}&name=Werkstatt+S%C3%BCd&file=0123456789abcdef0123456789abcdef`;
      const entry = await page(`${GRIDS_V2_BASE}${search}`);
      expect(entry.status).toBe(302);
      expect(entry.headers.get("location")).toBe(`${GRIDS_V2_BASE}/${base.id}${search}`);

      const home = await page(entry.headers.get("location")!);
      expect(home.status).toBe(200);
      // the island starts with the import, the name typed for it and the file's fingerprint
      const props = [...(await home.text()).matchAll(/<!--ssr-props:(.*?)-->/gs)].map((match) => match[1]).join("\n");
      expect(props).toContain(transfer.id);
      expect(props).toContain("Werkstatt Süd");
      expect(props).toContain("0123456789abcdef0123456789abcdef");

      // without a question the entry opens the base as it is
      const plain = await page(GRIDS_V2_BASE);
      expect(plain.status).toBe(302);
      expect(plain.headers.get("location")).toBe(`${GRIDS_V2_BASE}/${base.id}`);
    },
    60_000,
  );
});
