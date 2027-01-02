import { importOnDemand } from "@k2b/cloud/browser/reload";
import { openGlobalSearch } from "@k2b/cloud/browser/search";
import { PERSON_SERVICE_ACCOUNTS_PAGE } from "@k2b/cloud/contracts";
import { liveApprovalCount } from "@k2b/cloud/ssr/app-badges";
import { V2WorkspaceNavigation } from "@k2b/cloud/ssr/islands";
import { type Action, Bar, Nav, type NavGroup, RecordHead, type TwoActions, useLocale, Workspace } from "@k2b/ui/v2";
import { createMemo, type JSX } from "solid-js";
import { type AccountMessages, accountMessages } from "./messages";
import { ACCOUNT_ACTIVITY_PATH, ACCOUNT_SEARCH_TAG } from "./paths";

export const changeAccountPicture = async (name: string, t: AccountMessages) => {
  const picture = await importOnDemand(() => import("./change-account-picture"));
  await picture?.changeAccountPicture(name, t);
};

export type AccountTab = "profile" | "security" | "notifications" | "activity" | "service-accounts";
export const sideWidth = { min: 300, default: 360 };

export const useAccountMessages = () => {
  const locale = useLocale();
  return () => accountMessages.resolve([locale()]).t;
};

export const twoActions = (list: readonly Action[]): TwoActions | undefined => {
  const [first, second] = list;
  return first ? (second ? [first, second] : [first]) : undefined;
};

/**
 * The frame of every page of the account. Beside "Activity" stands the number of open approvals that the list of
 * applications shows; until the browser has read it, the page's own count stands in, where the server made one.
 */
export default function AccountWorkspace(props: {
  place: AccountTab;
  actions?: JSX.Element;
  primary?: Action;
  waiting?: number;
  detail?: boolean;
  children: JSX.Element;
}) {
  const t = useAccountMessages();
  const find = {
    get label() {
      return t().settingsSearch;
    },
    icon: "search",
    onClick: () =>
      openGlobalSearch({ query: "", scope: { appId: "core", tag: ACCOUNT_SEARCH_TAG, label: t().account, icon: "ti ti-user-circle" } }),
  };
  const areas = createMemo(() => [
    { id: "profile", icon: "user", label: t().profile, href: "/me" },
    { id: "security", icon: "shield-lock", label: t().securityAndDevices, href: "/me/security" },
    { id: "notifications", icon: "bell", label: t().notifications, href: "/me/notifications" },
    { id: "activity", icon: "history", label: t().activity, href: ACCOUNT_ACTIVITY_PATH },
    { id: "service-accounts", icon: "robot", label: t().serviceAccounts, href: PERSON_SERVICE_ACCOUNTS_PAGE },
  ]);
  const title = () => areas().find((item) => item.id === props.place)?.label ?? t().account;
  const groups = createMemo<NavGroup[]>(() => {
    const waiting = liveApprovalCount() ?? props.waiting;
    const items = areas().map(({ label, icon, href, id }) => ({
      label,
      icon,
      href,
      current: id === props.place,
      count: id === "activity" ? waiting || undefined : undefined,
    }));
    return [{ items }];
  });
  return (
    <>
      <V2WorkspaceNavigation search={find} label={title()} groups={groups()} />
      <Workspace
        sidebar={<Nav title={t().account} icon="user-circle" groups={groups()} actions={[find]} />}
        sidebarLabel={t().accountSections}
        head={<Bar start={<RecordHead compact name={title()} />} end={props.actions} />}
        primary={props.primary}
        detail={props.detail ? true : undefined}
      >
        {props.children}
      </Workspace>
    </>
  );
}
