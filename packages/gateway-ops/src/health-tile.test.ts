import { expect, test } from "bun:test";
import { bindView, blocksText, validateBlocks } from "@k2b/cloud/blocks";
import type { CapabilityExecutionContext, DashboardWidgetSize, User } from "@k2b/cloud/contracts";
import { gatewayOpsCapabilities } from "./capabilities";
import { type HealthTile, healthTileAnswer } from "./health-tile";

const day = Array.from({ length: 24 }, (_, hour) => (hour === 8 || hour === 9 ? "warn" : "ok")) as HealthTile["lastDay"];
const health = (change: Partial<HealthTile> = {}): HealthTile => ({
  status: "ok",
  apps: { total: 24, unhealthy: 0 },
  uptimeMs: 12 * 86_400_000 + 23 * 3_600_000,
  routes: 312,
  requests: 1_284_551,
  unmatched: 17,
  lastDay: day,
  ...change,
});
const draw = (change: Partial<HealthTile>, size: DashboardWidgetSize | undefined) => {
  const answer = healthTileAnswer(health(change), { locale: "de", size });
  return { answer, blocks: bindView(answer.view!, []).blocks };
};
const context = { appId: "gateway-ops", appPrefixes: ["/admin/apps", "/admin/observability"] };

test("every answer stands in its tile, in a result and in a search preview", () => {
  for (const size of ["small", "medium"] as const)
    for (const change of [{}, { status: "error" as const, apps: { total: 24, unhealthy: 2 } }, { uptimeMs: null, unmatched: 0 }]) {
      const { blocks, answer } = draw(change, size);
      expect(() => validateBlocks(blocks, "widget", { ...context, widgetSize: size })).not.toThrow();
      for (const host of ["result", "preview"] as const) expect(() => validateBlocks(blocks, host, context)).not.toThrow();
      expect(answer.widget?.note?.length).toBeLessThanOrEqual(120);
    }
});

test("the state comes first, the gateway's run as a quiet line, then the last 24 hours", () => {
  const small = draw({}, "small");
  expect(small.blocks).toEqual([
    { kind: "Status", items: [{ tone: "ok", text: "Alles in Ordnung" }] },
    { kind: "Ticks", label: expect.any(String), slots: day, foot: "letzte 24 Stunden" },
  ]);
  expect(small.answer.widget).toEqual({ icon: "ti ti-heartbeat", note: expect.stringMatching(/^Gateway läuft seit /) });
  expect(small.answer.links).toEqual([{ rel: "open", href: "/admin/apps" }]);
  // medium adds routes, requests and the unmatched ones, which it leaves out when there are none
  expect(draw({}, "medium").answer.widget?.note).toMatch(/ · 312 Routen · 1\.284\.551 Anfragen · 17 nicht zugeordnet$/);
  expect(draw({ unmatched: 0 }, "medium").answer.widget?.note).not.toContain("nicht zugeordnet");
  // with every app running, medium still says how many there are, in each language
  expect(draw({}, "medium").answer.widget?.note).toMatch(/^Gateway läuft seit .* · 24 Apps registriert · 312 Routen/);
  const english = healthTileAnswer(health(), { locale: "en", size: "medium" });
  expect(english.widget?.note).toMatch(/^Gateway up .* · 24 apps registered · 312 routes · 1,284,551 requests · 17 unmatched$/);
  expect(draw({}, "small").answer.widget?.note).not.toContain("Apps");
  expect(draw({}, undefined).blocks).toEqual(draw({}, "medium").blocks);
});

test("apps that need attention say how many, in warning or error, and a missing snapshot says so", () => {
  const warning = draw({ status: "warn", apps: { total: 24, unhealthy: 2 } }, "medium").blocks[0];
  expect(warning).toEqual({ kind: "Status", items: [{ tone: "warning", text: "2 von 24 Apps erfordern einen Eingriff" }] });
  expect(draw({ status: "warn" }, "small").blocks[0]).toEqual({
    kind: "Status",
    items: [{ tone: "warning", text: "Eingriff erforderlich" }],
  });
  // a small tile has no room for the count; it says that something needs attention
  expect(draw({ status: "error", apps: { total: 24, unhealthy: 1 } }, "small").blocks[0]).toEqual({
    kind: "Status",
    items: [{ tone: "error", text: "Eingriff erforderlich" }],
  });
  expect(draw({ uptimeMs: null }, "small").answer.widget?.note).toBe("24 Apps registriert · keine Momentaufnahme des Gateway-Routers");
  expect(blocksText(draw({}, "small").blocks, { locale: "de" })).toContain("Alles in Ordnung");
});

test("only an administrator reads it: the tile is hidden from everyone else, also by its address", async () => {
  const person = (roles: string[]): User =>
    ({ id: "11111111-1111-4111-8111-111111111111", uid: "person", roles, provider: "local", profile: "user" }) as unknown as User;
  for (const roles of [["user"], []]) {
    const user = person(roles);
    const accessSubject = { type: "user" as const, userId: user.id };
    const call: CapabilityExecutionContext = {
      actor: { kind: "user", user },
      accessSubject,
      authority: { actor: { kind: "user", user }, accessSubject, credentialKind: "session", scopes: [] },
      user,
      locale: "de",
      requestId: "health-tile",
      origin: "http",
      signal: new AbortController().signal,
      widget: { size: "small" },
    };
    expect(await gatewayOpsCapabilities.queries.health.run({}, call)).toMatchObject({ ok: false, error: { status: 403 } });
  }
});
