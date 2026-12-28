import { authorizedId } from "@k2b/cloud/server";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { User } from "@/contracts";
import { openSpace, type SpaceRequest, spaceRule } from "@/permissions";
import { spacesService } from "@/service";
import { authorizedSpace } from "@/service/authorized-space";
import { withOwnAddresses } from "@/service/calendar-address";
import { spacesPublicResources } from "@/service/public-resources";
import type { SpaceSettingsContext, SpaceUserSettings } from "@/settings-context";

export const loadSpaceSettingsContext = async (params: {
  request: SpaceRequest;
  user: Pick<User, "id"> & Partial<Pick<User, "roles">>;
  spaceId: string;
  settings: SpaceUserSettings;
  locale?: string;
  includeWormholeDestinations?: boolean;
}): Promise<Result<SpaceSettingsContext>> => {
  const existingSpace = await spacesService.space.get({ id: params.spaceId });
  if (!existingSpace) return fail(err.notFound("Space"));
  const access = await openSpace(params.request.permissions, existingSpace.id, "read");
  if (!access) return fail(err.forbidden("Access denied"));

  const { permission } = access;
  const detail = await authorizedSpace.detail(access.proof);
  if (!detail) return fail(err.notFound("Space"));
  const [ownDetail] = await withOwnAddresses(params.request.authority, [detail]);
  const publicDetail = await spacesPublicResources.projectSpaceDetail(ownDetail!);

  const admin = await params.request.permissions.require(spaceRule, access.spaceId, "admin");
  if (!admin.ok) {
    return ok({
      space: publicDetail,
      settings: params.settings,
      permission,
      accessEntries: [],
      apiKeys: [],
      wormholes: [],
      wormholeDestinations: [],
      githubTokenConfigured: false,
      deletion: null,
    });
  }

  const actor = params.request;
  const spaceId = authorizedId(admin.data, spaceRule, "admin");
  const [entries, apiKeys, wormholes, githubTokenConfigured, deletion, destinations] = await Promise.all([
    authorizedSpace.grants(admin.data, {
      canManageTarget: true,
      cloudAdmin: params.user.roles?.includes("admin"),
      locale: params.locale,
    }),
    authorizedSpace.keys(admin.data),
    spacesService.wormhole.listConfigured({ sourceSpaceId: spaceId, actor }),
    spacesService.space.githubToken.has({ id: spaceId }),
    spacesService.space.deletionScope({ id: spaceId }),
    params.includeWormholeDestinations
      ? spacesService.wormhole
          .listDestinations({ sourceSpaceId: spaceId, actor })
          .then(async (result) => (result.ok ? spacesPublicResources.projectWormholeDestinations(result.data) : null))
          .catch(() => null)
      : Promise.resolve(undefined),
  ]);
  if (!wormholes.ok) {
    return fail(wormholes.status === 403 ? err.forbidden(wormholes.error) : err.internal(wormholes.error));
  }

  return ok({
    space: publicDetail,
    settings: params.settings,
    permission,
    accessEntries: entries.items,
    apiKeys,
    wormholes: await spacesPublicResources.projectWormholes(wormholes.data),
    ...(destinations === undefined ? {} : { wormholeDestinations: destinations }),
    githubTokenConfigured,
    deletion,
  });
};
