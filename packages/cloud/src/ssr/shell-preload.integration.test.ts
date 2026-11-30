import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { createComponent } from "solid-js";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { databaseSuite, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import type { User } from "../contracts/shared";
import { sql } from "../runtime/clients";

// The shell's data (rail, announcements, Help, panel consent, code approvals, screen) is read only for a page that
// shows the shell (#4889): a signed-in visit to a page without it, such as one in the Empfang frame, costs no statement,
// and the same person on a page in `Layout` still gets the shell's data.
const root = mkdtempSync(join(tmpdir(), "cloud-shell-preload-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { defineApp } = await import("../_internal/define-app");
const { default: MinimalLayout } = await import("./MinimalLayout");
const { default: Layout } = await import("./Layout");

const suite = databaseSuite();

suite("the shell's data of a signed-in visit", () => {
  let server: Hono;
  let meter: Awaited<ReturnType<typeof meterSql>>;

  beforeAll(async () => {
    await useMigratedDatabase("shell_preload");
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, mail, given_name, sn)
      VALUES ('shell-reader', 'local', 'user', 'Shell Reader', 'shell-reader@example.test', 'Shell', 'Reader')
      RETURNING id
    `;
    const user: User = {
      id: row!.id,
      uid: "shell-reader",
      roles: ["user"],
      provider: "local",
      profile: "user",
      givenname: "Shell",
      sn: "Reader",
      displayName: "Shell Reader",
      mail: "shell-reader@example.test",
      avatarHash: null,
      ipa: null,
      accountExpires: null,
      lastLoginLocal: null,
      memberofGroup: [],
      memberofGroupIds: [],
      manages: [],
      managesGroupIds: [],
    };
    const { ssr } = defineApp({
      id: "shell-preload-test",
      name: "Test",
      icon: "ti ti-test-pipe",
      description: "Shell data",
      baseUrl: "http://test:3000",
      routes: ["/app/test"],
    });
    server = new Hono()
      .use("*", async (c, next) => {
        c.set("runtime" as never, { apps: [] } as never);
        c.set("user" as never, user as never);
        await next();
      })
      .get(
        "/visitor",
        ...ssr(
          async (c) => () =>
            createComponent(MinimalLayout, {
              c,
              ui: "v2",
              get children() {
                return "Ein Besuch";
              },
            }),
        ),
      )
      .get(
        "/app/test/page",
        ...ssr(
          async (c) => () =>
            createComponent(Layout, {
              c,
              get children() {
                return "Eine Seite";
              },
            }),
        ),
      ) as unknown as Hono;
    meter = await meterSql();
  });
  afterAll(async () => {
    await meter?.close();
  });

  test("a page without the shell reads none of it", async () => {
    let status = 0;
    const statements = await meter.during(async () => {
      const response = await server.request("/visitor");
      status = response.status;
      await response.text();
    });
    expect(status).toBe(200);
    expect(statements).toEqual([]);
  });

  test("a page in the shell still reads its rail and its screen preferences", async () => {
    let body = "";
    const statements = await meter.during(async () => {
      const response = await server.request("/app/test/page");
      expect(response.status).toBe(200);
      body = await response.text();
    });
    expect(body).toContain("Eine Seite");
    expect(statements.some((statement) => statement.includes("rail_preferences"))).toBe(true);
    expect(statements.some((statement) => statement.includes("screen_preferences"))).toBe(true);
  });
});
