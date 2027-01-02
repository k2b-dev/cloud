import type { MarkProps, Person } from "@k2b/ui/v2";
import { cloudAvatarImage } from "../account/avatar-url";
import type { Principal } from "../contracts/shared";
import { type AccountOwner, isCodeAccount } from "./service-account-kind";

/** The kind colours of the v1 avatars, so a group, everyone signed in and Code read apart at a glance in both looks. */
const colors = { group: "#22c55e", authenticated: "#3b82f6", code: "#0369a1", public: "#d97706" } as const;

/**
 * How a principal shows on v2 (look rule 1: every thing carries its sign): a person or a service account as an avatar with its
 * picture, a group, Code's account and the audiences as a mark in their kind's colour.
 */
export const principalFace = (
  principal: Principal,
  name: string,
  display: { avatarHash?: string | null } & AccountOwner,
): { avatar: Person } | { mark: MarkProps } => {
  if (principal.type === "group") return { mark: { icon: "users-group", color: colors.group } };
  if (principal.type === "authenticated") return { mark: { icon: "building", color: colors.authenticated } };
  if (principal.type === "public") return { mark: { icon: "world", color: colors.public } };
  if (principal.type === "service_account") {
    if (isCodeAccount(display) && !display.avatarHash) return { mark: { icon: "code", color: colors.code } };
    const image = cloudAvatarImage({ kind: "service_account", userId: principal.serviceAccountId, avatarHash: display.avatarHash });
    return { avatar: { name, ...(image ? { image } : {}) } };
  }
  const image = cloudAvatarImage({ kind: "user", userId: principal.userId, avatarHash: display.avatarHash });
  return { avatar: { name, ...(image ? { image } : {}) } };
};
