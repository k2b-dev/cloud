import { expect, test } from "bun:test";
import {
  LEGACY_WIDGET_PRESENTATION,
  migrateLegacyDashboardLayout,
  normalizeLegacyDashboardLayout,
} from "../apps/cloud/services/dashboard/src/shared";
import { notebooksCapabilities } from "../apps/cloud/services/notebooks/src/capabilities";
import { notebooksCapabilityPresentation } from "../apps/cloud/services/notebooks/src/capability-presentation";
import { compileCapabilities } from "../packages/cloud/src/_internal/capabilities";
import { dashboardWidgetsOf } from "../packages/cloud/src/_internal/registry";
import type { AppRegistryEntry, CapabilityRegistryEntry } from "../packages/cloud/src/contracts/registry";
import { type DashboardWidgetPresentation, widgetKey } from "../packages/cloud/src/contracts/widgets";

// A board saved before widgets had sizes, converted with the catalog the dashboard really gets: the tiles that moved to
// capability Queries declare no zone or width any more, and keep the place and size the person saw.
const app = (id: string): AppRegistryEntry => ({
  id,
  name: id,
  icon: "ti ti-box",
  description: id,
  baseUrl: `http://${id}:3000`,
  routes: [`/app/${id}`],
});
const entry = (
  appId: string,
  capabilities: Parameters<typeof compileCapabilities>[1],
  presentation: CapabilityRegistryEntry["presentation"],
): CapabilityRegistryEntry => ({
  appId,
  appName: appId,
  appIcon: "ti ti-box",
  appDescription: appId,
  endpoint: `http://${appId}:3000/api/_internal/capabilities/v1`,
  manifest: compileCapabilities(appId, capabilities).manifest,
  presentation,
});
const catalog = dashboardWidgetsOf([app("notebooks")], "de", [
  entry("notebooks", notebooksCapabilities, notebooksCapabilityPresentation),
]).map((widget) => ({ ...widget, key: widgetKey(widget.appId, widget.widgetId) }));

test("the moved tiles are in the catalog and recommend no zone or width themselves", () => {
  expect(catalog.map(({ key, capability, presentation }) => ({ key, capability, presentation }))).toEqual([
    { key: "notebooks/recent", capability: true, presentation: undefined },
  ]);
  for (const { key } of catalog) expect(LEGACY_WIDGET_PRESENTATION).toHaveProperty([key]);
});

test("a board with only hidden widgets keeps the recent notes wide", () => {
  const legacy = normalizeLegacyDashboardLayout(["quotes/quote"], {});
  expect(migrateLegacyDashboardLayout(legacy, catalog, new Set(catalog.map(({ key }) => key)))).toEqual([
    { id: "notebooks/recent", key: "notebooks/recent", size: "large" },
  ]);
});

test("a board without its own order keeps each moved tile at its app's place, as before it moved", () => {
  const handler = (id: string, title: string, presentation?: DashboardWidgetPresentation) => ({
    ...app(id),
    widgets: [{ id: title, path: `/api/${id}/widget/${title}`, presentation }],
  });
  const others = [handler("quotes", "quote"), handler("weather", "current", { defaultZone: "context" })];
  const keyed = (apps: AppRegistryEntry[], capabilities: CapabilityRegistryEntry[]) =>
    dashboardWidgetsOf(apps, "de", capabilities).map((widget) => ({ ...widget, key: widgetKey(widget.appId, widget.widgetId) }));
  const before = keyed([handler("notebooks", "recent", { defaultSpan: "wide" }), ...others], []);
  const moved = [entry("notebooks", notebooksCapabilities, notebooksCapabilityPresentation)];
  const after = keyed([app("notebooks"), ...others], moved);
  const legacy = normalizeLegacyDashboardLayout(["weather/current"], {});
  const board = (catalog: typeof before) => migrateLegacyDashboardLayout(legacy, catalog, new Set(catalog.map(({ key }) => key)));
  expect(board(after)).toEqual(board(before));
  expect(board(after)?.map(({ key }) => key)).toEqual(["notebooks/recent", "quotes/quote"]);
});

test("an app's moved tiles keep their own order, which the catalog lists by name", () => {
  const tiles = ["errors", "health"].map((id) => ({ key: `gateway-ops/${id}` }));
  const legacy = normalizeLegacyDashboardLayout(["quotes/quote"], {});
  expect(migrateLegacyDashboardLayout(legacy, tiles, new Set(tiles.map(({ key }) => key)))?.map(({ key }) => key)).toEqual([
    "gateway-ops/health",
    "gateway-ops/errors",
  ]);
});

test("a person's own width still wins over the recommended one", () => {
  const legacy = normalizeLegacyDashboardLayout([], { widgets: [{ key: "notebooks/recent", zone: "overview", span: "standard" }] });
  expect(migrateLegacyDashboardLayout(legacy, catalog, new Set(["notebooks/recent"]))).toEqual([
    { id: "notebooks/recent", key: "notebooks/recent", size: "medium" },
  ]);
});
