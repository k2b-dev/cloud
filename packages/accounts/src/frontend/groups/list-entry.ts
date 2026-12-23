import type { BaseGroup } from "@k2b/cloud/contracts";
import { groupDisplayName } from "@k2b/cloud/shared";
import { buildGroupDetailUrl, type GroupsListState } from "../lib/url-state";
import type { GroupScope } from "./query";

/** One group as the list shows it; the first and later pages keep the same name and link back to the same list. */
export type GroupListEntry = {
  id: string;
  name: string;
  description: string | null;
  provider: "ipa" | "local";
  posix: boolean;
  managed: boolean;
  /** A personal Linux group that belongs to one user. */
  personal?: boolean;
  href: string;
};

export const groupListEntry = (
  group: BaseGroup & { managed: boolean },
  context: { locale: string; listState: GroupsListState; defaultScope: GroupScope },
): GroupListEntry => ({
  id: group.id,
  name: groupDisplayName(group, context.locale),
  description: group.description,
  provider: group.provider,
  posix: Boolean(group.gidnumber),
  managed: group.managed,
  personal: group.personalOwner !== null,
  href: buildGroupDetailUrl(group.id, context.listState, { defaultScope: context.defaultScope }),
});
