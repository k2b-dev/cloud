import type { AccountsMessages } from "./messages";

export type AccountsNavActiveKey = "dashboard" | "users" | "groups" | "requests" | "activity" | null;

type NavProps = {
  active: AccountsNavActiveKey;
  pendingRequests: number;
  /** Only `false` hides the administration's entries and the overview: everyone else starts at the groups. */
  isAdmin?: boolean;
};

export type NavItem = {
  href: string;
  icon: string;
  label: string;
  active: boolean;
  badge?: string;
};

/**
 * The entries of Accounts' navigation: everyone's, and the administration's. One list for every shell that shows them.
 * The overview is an administrator's page; for everyone else Accounts opens at the groups.
 */
export const accountsNavItems = (
  messages: () => AccountsMessages,
  props: NavProps,
): { general: () => NavItem[]; admin: () => NavItem[] } => ({
  general: () => [
    ...(props.isAdmin === false
      ? []
      : [{ href: "/app/accounts", icon: "ti ti-layout-dashboard", label: messages().dashboard, active: props.active === "dashboard" }]),
    { href: "/app/accounts/groups", icon: "ti ti-users-group", label: messages().groups, active: props.active === "groups" },
  ],
  admin: () => [
    {
      href: "/app/accounts/requests",
      icon: "ti ti-user-plus",
      label: messages().requests,
      active: props.active === "requests",
      badge: props.pendingRequests > 0 ? String(props.pendingRequests) : undefined,
    },
    // the one account list: people and service accounts, with views for service accounts and shared addresses
    { href: "/app/accounts/users", icon: "ti ti-users", label: messages().accountList, active: props.active === "users" },
    // the audit log, notifications, reminders and deleted accounts are kinds of one list
    { href: "/app/accounts/activity", icon: "ti ti-activity", label: messages().activity, active: props.active === "activity" },
  ],
});

/** The same entries for the phone's app menu (`AccountsNavigation`); the administration's only for administrators. */
export const accountsNavigationItems = (messages: AccountsMessages, props: NavProps & { isAdmin: boolean }) => {
  const items = accountsNavItems(() => messages, props);
  return [
    ...items.general().map((item) => ({ ...item, id: item.href })),
    ...(props.isAdmin ? [{ id: "admin", label: messages.admin, children: items.admin().map((item) => ({ ...item, id: item.href })) }] : []),
  ];
};
