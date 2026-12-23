import { cloudAvatarImage } from "@k2b/cloud/account/ui";
import type { LookupItem } from "@k2b/ui/v2/list-query";
import type { SpaceItemAssignee } from "@/contracts";

/** A person with their picture, or an account that works on its own with its robot, as a choice of a field. */
export const assigneeChoice = (person: SpaceItemAssignee & { uid?: string }): LookupItem => ({
  value: person.id,
  label: person.displayName,
  meta: person.uid === person.displayName ? undefined : person.uid,
  face:
    person.kind === "service_account"
      ? { mark: { icon: "robot" } }
      : {
          avatar: {
            name: person.displayName,
            image: cloudAvatarImage({ kind: "user", userId: person.id, avatarHash: person.avatarHash }),
          },
        },
});
