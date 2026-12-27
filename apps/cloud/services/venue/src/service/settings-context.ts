import type { ResourceApiKey } from "@k2b/cloud/access/ui";
import { apiKeyAnswer } from "@k2b/cloud/contracts";
import { type AccessEntry, authorizedId, ok, type PermissionContext } from "@k2b/cloud/server";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import type { Venue } from "../contracts";
import { venueDenied, venueRule } from "../permissions";
import { venueService } from "../service";
import { projectOpeningRules, projectOverrides, projectTemplates, projectVenues } from "./public-projection";
import { batchedPublicIds } from "./public-resources";

const VENUE_APP_ID = "venue";
const VENUE_RESOURCE_TYPE = "venue";

/**
 * The venue's active resource-bound API keys, each with the access its service account holds on the venue. A caller
 * that already read the venue's access passes it, so it is not read twice.
 */
export const listVenueApiKeys = async (targetId: string, permissions: PermissionContext, known?: AccessEntry[]) => {
  const allowed = await permissions.require(venueRule, targetId, "admin", venueDenied());
  if (!allowed.ok) return allowed;
  const venueId = authorizedId(allowed.data, venueRule, "admin");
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
    return { ...apiKeyAnswer(credential, "own"), permission };
  });
  return ok(items);
};

/**
 * What the settings of one venue show, projected for the browser: the venue, its opening rules, exceptions and shift
 * templates, and for admins who has access and the API keys. The settings page and its API read the same.
 */
export const loadVenueSettingsContext = async (venue: Venue, permissions: PermissionContext) => {
  const allowed = await permissions.require(venueRule, venue.id, "read", venueDenied());
  if (!allowed.ok) return allowed;
  const id = authorizedId(allowed.data, venueRule, "read");
  const isAdmin = (await permissions.require(venueRule, id, "admin")).ok;
  // who has access is read once: the access list shows it and the API keys name their permission from it
  const access = isAdmin ? venueService.access.list(id, permissions) : Promise.resolve(ok([]));
  const [openingRules, overrides, templates, accessEntries, apiKeys] = await Promise.all([
    venueService.openingRules.list(id, permissions),
    venueService.overrides.list(id, permissions),
    venueService.templates.list(id, permissions),
    access,
    isAdmin ? access.then((entries) => (entries.ok ? listVenueApiKeys(id, permissions, entries.data) : entries)) : Promise.resolve(ok([])),
  ]);
  if (!openingRules.ok) return openingRules;
  if (!overrides.ok) return overrides;
  if (!templates.ok) return templates;
  if (!accessEntries.ok) return accessEntries;
  if (!apiKeys.ok) return apiKeys;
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
    apiKeys: apiKeys.data,
  });
};
