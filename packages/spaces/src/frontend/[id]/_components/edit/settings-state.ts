import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { User } from "@/contracts";
import { spacesService } from "@/service";
import { spacesPublicResources } from "@/service/public-resources";
import type { SpaceSettingsContext, SpaceUserSettings } from "@/settings-context";

export const loadSpaceSettingsContext = async (params: {
  user: Pick<User, "id"> & Partial<Pick<User, "roles">>;
  spaceId: string;
  settings: SpaceUserSettings;
  locale?: string;
  includeWormholeDestinations?: boolean;
}): Promise<Result<SpaceSettingsContext>> => {
  const [existingSpace, permission] = await Promise.all([
    spacesService.space.get({ id: params.spaceId }),
    spacesService.space.permission.get({
      spaceId: params.spaceId,
      subject: { type: "user", userId: params.user.id },
    }),
  ]);

  if (!existingSpace) return fail(err.notFound("Space"));
  if (permission === "none") return fail(err.forbidden("Access denied"));

  const detail = await spacesService.space.getDetail({ id: params.spaceId });
  if (!detail) return fail(err.notFound("Space"));
  const publicDetail = await spacesPublicResources.projectSpaceDetail(detail);

  if (permission !== "admin") {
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

  const actor = spacesService.wormhole.actorForUser(params.user);
  const [access, apiKeys, wormholes, githubTokenConfigured, deletion, destinations] = await Promise.all([
    spacesService.access.list({
      spaceId: params.spaceId,
      canManageTarget: true,
      cloudAdmin: params.user.roles?.includes("admin"),
      locale: params.locale,
    }),
    spacesService.access.apiKeys.list({ spaceId: params.spaceId }),
    spacesService.wormhole.listConfigured({ sourceSpaceId: params.spaceId, actor }),
    spacesService.space.githubToken.has({ id: params.spaceId }),
    spacesService.space.deletionScope({ id: params.spaceId }),
    params.includeWormholeDestinations
      ? spacesService.wormhole
          .listDestinations({ sourceSpaceId: params.spaceId, actor })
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
    accessEntries: access.items,
    apiKeys,
    wormholes: await spacesPublicResources.projectWormholes(wormholes.data),
    ...(destinations === undefined ? {} : { wormholeDestinations: destinations }),
    githubTokenConfigured,
    deletion,
  });
};
