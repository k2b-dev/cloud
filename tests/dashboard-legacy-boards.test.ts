import { expect, test } from "bun:test";
import { compileCapabilities } from "../packages/cloud/src/_internal/capabilities";
import { dashboardWidgetsOf } from "../packages/cloud/src/_internal/registry";
import type { AppRegistryEntry, CapabilityRegistryEntry } from "../packages/cloud/src/contracts/registry";
import { widgetKey } from "../packages/cloud/src/contracts/widgets";
import { LEGACY_WIDGET_PRESENTATION, migrateLegacyDashboardLayout, normalizeLegacyDashboardLayout } from "../packages/dashboard/src/shared";
import { notebooksCapabilities } from "../packages/notebooks/src/capabilities";
import { notebooksCapabilityPresentation } from "../packages/notebooks/src/capability-presentation";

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

test("a person's own width still wins over the recommended one", () => {
  const legacy = normalizeLegacyDashboardLayout([], { widgets: [{ key: "notebooks/recent", zone: "overview", span: "standard" }] });
  expect(migrateLegacyDashboardLayout(legacy, catalog, new Set(["notebooks/recent"]))).toEqual([
    { id: "notebooks/recent", key: "notebooks/recent", size: "medium" },
  ]);
});
