import type { AccountsMessages } from "../messages";

/** One section of actions: its heading and its actions, each with its code, label and Tabler icon class. */
export type ActionSection = { label: string; options: { value: string; label: string; icon: string }[] };

const actionSections = [
  {
    label: "users",
    entries: [
      ["accounts.user.create", "createUserAudit", "ti ti-user-plus"],
      ["accounts.user.reactivate", "reactivateUserAudit", "ti ti-user-check"],
      ["accounts.user.update", "updateUserAudit", "ti ti-user-edit"],
      ["accounts.user.password_reset", "resetPasswordAudit", "ti ti-key"],
      ["accounts.user.set_expiry", "setExpiryAudit", "ti ti-calendar-due"],
      ["accounts.user.set_profile", "setProfileAudit", "ti ti-badge"],
      ["accounts.user.set_admin", "setAdminAudit", "ti ti-shield"],
      ["accounts.user.switch_provider", "switchProviderAudit", "ti ti-switch-horizontal"],
      ["accounts.user.demote_to_guest", "demoteUserAudit", "ti ti-user-down"],
      ["accounts.user.create_login_token", "createLoginTokenAudit", "ti ti-ticket"],
      ["accounts.user.send_login_link", "sendLoginLinkAudit", "ti ti-mail-share"],
      ["accounts.user.remove", "deleteUserAudit", "ti ti-trash"],
      ["accounts.user.remove_self", "selfDeleteAudit", "ti ti-user-x"],
      ["accounts.user.change_own_password", "changePasswordAudit", "ti ti-lock"],
      ["accounts.user.extend_account", "extendAccountAudit", "ti ti-calendar-plus"],
    ],
  },
  {
    label: "groups",
    entries: [
      ["accounts.group.create", "createGroupAudit", "ti ti-users-plus"],
      ["accounts.group.update", "updateGroupAudit", "ti ti-edit"],
      ["accounts.group.remove", "deleteGroupAudit", "ti ti-trash"],
      ["accounts.group.make_posix", "makePosixAudit", "ti ti-terminal-2"],
      ["accounts.group.member.add", "addMemberAudit", "ti ti-user-plus"],
      ["accounts.group.member.remove", "removeMemberAudit", "ti ti-user-minus"],
      ["accounts.group.manager.add", "addManagerAudit", "ti ti-shield-plus"],
      ["accounts.group.manager.remove", "removeManagerAudit", "ti ti-shield-minus"],
    ],
  },
  {
    label: "requests",
    entries: [
      ["accounts.request.create", "createRequestAudit", "ti ti-inbox"],
      ["accounts.request.withdraw", "withdrawRequestAudit", "ti ti-arrow-back-up"],
      ["accounts.request.deny", "denyRequestAudit", "ti ti-ban"],
    ],
  },
  {
    label: "agents",
    entries: [["agent.manager.add", "addAgentManagerAudit", "ti ti-shield-plus"]],
  },
  {
    label: "serviceAccounts",
    entries: [
      ["service_account_credential.create", "createApiKeyAudit", "ti ti-key"],
      ["service_account_credential.replace", "replaceApiKeyAudit", "ti ti-refresh"],
      ["service_account_credential.revoke", "revokeApiKeyAudit", "ti ti-key-off"],
      ["service_account.create", "createServiceAccountAudit", "ti ti-robot"],
      ["service_account.update", "updateServiceAccountAudit", "ti ti-pencil"],
      ["service_account.avatar.update", "updateServiceAccountAvatarAudit", "ti ti-photo"],
      ["service_account.avatar.clear", "clearServiceAccountAvatarAudit", "ti ti-photo-off"],
      ["service_account.access.set", "setServiceAccountAccessAudit", "ti ti-user-plus"],
      ["service_account.access.remove", "removeServiceAccountAccessAudit", "ti ti-user-minus"],
      ["service_account.disable", "disableServiceAccountAudit", "ti ti-ban"],
      ["service_account.delete", "deleteServiceAccountAudit", "ti ti-trash"],
      ["service_account_credential.authenticate", "useApiKeyAudit", "ti ti-login"],
    ],
  },
  {
    label: "assistantApprovals",
    entries: [
      ["ai.approval.remember", "rememberApprovalAudit", "ti ti-checks"],
      ["ai.approval.revoke", "revokeApprovalAudit", "ti ti-circle-x"],
    ],
  },
] as const;

type ActionEntry = (typeof actionSections)[number]["entries"][number];
const actionEntries = actionSections.flatMap<ActionEntry>((section) => section.entries);

type ActionMessageKey = ActionEntry[1];

const labelByAction = new Map<string, ActionMessageKey>(actionEntries.map(([action, key]) => [action, key]));
const option = (entry: ActionEntry, messages: AccountsMessages) => ({
  value: entry[0],
  label: messages[entry[1]],
  icon: entry[2],
});

export const actionLabel = (action: string, messages: AccountsMessages): string => {
  const key = labelByAction.get(action);
  return key ? messages[key] : action;
};

export const actionOptions = (messages: AccountsMessages): ActionSection[] =>
  actionSections.map((section) => ({
    label: messages[section.label],
    options: section.entries.map((entry) => option(entry, messages)),
  }));
