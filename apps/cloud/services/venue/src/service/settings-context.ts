import { authorizedId, ok, type PermissionContext } from "@k2b/cloud/server";
import type { Venue } from "../contracts";
import { venueDenied, venueRule } from "../permissions";
import { venueService } from "../service";
import { projectOpeningRules, projectOverrides, projectTemplates, projectVenues } from "./public-projection";
import { batchedPublicIds } from "./public-resources";

/**
 * What the settings of one venue show, projected for the browser: the venue, its opening rules, exceptions and shift
 * templates, and for admins who has access. The accounts of the venue itself stand in the section "Service accounts",
 * which asks Cloud for them. The settings page and its API read the same.
 */
export const loadVenueSettingsContext = async (venue: Venue, permissions: PermissionContext) => {
  const allowed = await permissions.require(venueRule, venue.id, "read", venueDenied());
  if (!allowed.ok) return allowed;
  const id = authorizedId(allowed.data, venueRule, "read");
  const isAdmin = (await permissions.require(venueRule, id, "admin")).ok;
  const [openingRules, overrides, templates, accessEntries] = await Promise.all([
    venueService.openingRules.list(id, permissions),
    venueService.overrides.list(id, permissions),
    venueService.templates.list(id, permissions),
    isAdmin ? venueService.access.list(id, permissions, { withoutOwnAccounts: true }) : Promise.resolve(ok([])),
  ]);
  if (!openingRules.ok) return openingRules;
  if (!overrides.ok) return overrides;
  if (!templates.ok) return templates;
  if (!accessEntries.ok) return accessEntries;
  // the parts read their public ids together: one statement per table
  const lookup = batchedPublicIds();
  const current: Venue = { ...venue, id, permission: await permissions.level(venueRule, id) };
  const [venues, projectedRules, projectedOverrides, projectedTemplates] = await Promise.all([
    projectVenues([current], lookup),
    projectOpeningRules(openingRules.data, lookup),
    projectOverrides(overrides.data, lookup),
    projectTemplates(templates.data, lookup),
  ]);
  return ok({
    venue: venues[0]!,
    openingRules: projectedRules,
    overrides: projectedOverrides,
    templates: projectedTemplates,
    accessEntries: accessEntries.data,
  });
};
