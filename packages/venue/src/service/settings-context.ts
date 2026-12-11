import type { ResourceApiKey } from "@k2b/cloud/access/ui";
import { type AccessEntry, err, ok, type PermissionSet, requirePermission } from "@k2b/cloud/server";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import type { Venue } from "../contracts";
import { venueService } from "../service";
import { projectOpeningRules, projectOverrides, projectTemplates, projectVenues } from "./public-projection";
import { batchedPublicIds } from "./public-resources";

const VENUE_APP_ID = "venue";
const VENUE_RESOURCE_TYPE = "venue";

/**
 * The venue's active resource-bound API keys, each with the access its service account holds on the venue. A caller
 * that already read the venue's access passes it, so it is not read twice.
 */
export const listVenueApiKeys = async (venueId: string, permissions: PermissionSet<"venue">, known?: AccessEntry[]) => {
  const allowed = requirePermission(permissions, "venue", "admin", err.forbidden("You do not have access to this venue"));
  if (!allowed.ok) return allowed;
  const [keys, accessEntries] = await Promise.all([
    serviceAccountCredentials.listOverview({
      pagination: { page: 1, perPage: 500 },
      filter: {
        serviceAccountKind: "resource_bound",
        credentialStatus: "active",
        appId: VENUE_APP_ID,
        resourceType: VENUE_RESOURCE_TYPE,
        resourceId: venueId,
      },
    }),
    known ? ok(known) : venueService.access.list(venueId, permissions),
  ]);
  if (!accessEntries.ok) return accessEntries;
  const permissionByServiceAccountId = new Map(
    accessEntries.data.flatMap((entry) =>
      entry.principal.type === "service_account" ? [[entry.principal.serviceAccountId, entry.permission] as const] : [],
    ),
  );
  const items: ResourceApiKey[] = keys.items.map((item) => {
    const permission = permissionByServiceAccountId.get(item.serviceAccount.id) ?? "none";
    const { serviceAccount: _serviceAccount, owner: _owner, ...credential } = item;
    return { ...credential, permission };
  });
  return ok(items);
};

/**
 * What the settings of one venue show, projected for the browser: the venue, its opening rules, exceptions and shift
 * templates, and for admins who has access and the API keys. The settings page and its API read the same.
 */
export const loadVenueSettingsContext = async (venue: Venue, permissions: PermissionSet<"venue">) => {
  const allowed = requirePermission(permissions, "venue", "read", err.forbidden("You do not have access to this venue"));
  if (!allowed.ok) return allowed;
  const isAdmin = allowed.data === "admin";
  // who has access is read once: the access list shows it and the API keys name their permission from it
  const access = isAdmin ? venueService.access.list(venue.id, permissions) : Promise.resolve(ok([]));
  const [openingRules, overrides, templates, accessEntries, apiKeys] = await Promise.all([
    venueService.openingRules.list(venue.id, permissions),
    venueService.overrides.list(venue.id, permissions),
    venueService.templates.list(venue.id, permissions),
    access,
    isAdmin
      ? access.then((entries) => (entries.ok ? listVenueApiKeys(venue.id, permissions, entries.data) : entries))
      : Promise.resolve(ok([])),
  ]);
  if (!openingRules.ok) return openingRules;
  if (!overrides.ok) return overrides;
  if (!templates.ok) return templates;
  if (!accessEntries.ok) return accessEntries;
  if (!apiKeys.ok) return apiKeys;
  // the parts read their public ids together: one statement per table
  const lookup = batchedPublicIds();
  const current: Venue = { ...venue, permission: allowed.data };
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
    apiKeys: apiKeys.data,
  });
};
