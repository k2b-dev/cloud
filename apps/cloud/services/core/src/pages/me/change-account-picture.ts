import { openProfilePictureDialog } from "@k2b/cloud/account/ui";
import { apiClient } from "@k2b/cloud/clients/core";
import { AvatarStateSchema, SaveAvatarSchema } from "@k2b/cloud/contracts/profile";
import { refreshCurrentPath } from "@k2b/ssr/nav";
import type { AccountMessages } from "./messages";

export const changeAccountPicture = async (name: string, t: AccountMessages) => {
  const readAvatar = async (response: { ok: boolean; json: () => Promise<unknown> }) => {
    if (!response.ok) throw new Error(t.avatarSaveFailed);
    return AvatarStateSchema.parse(await response.json());
  };

  const changed = await openProfilePictureDialog({
    subject: "person",
    name,
    load: async () => readAvatar(await apiClient.me.avatar.$get()),
    save: async (change) => readAvatar(await apiClient.me.avatar.$put({ json: SaveAvatarSchema.parse(change) })),
    deletePhoto: async () => {
      const deleted = await apiClient.me.avatar.$delete();
      if (!deleted.ok) throw new Error(t.avatarRemoveFailed);
      return readAvatar(await apiClient.me.avatar.$get());
    },
  });
  // The header, rail, and every list read the avatar hash from the page; a reload shows the new picture everywhere.
  if (changed) await refreshCurrentPath();
};
