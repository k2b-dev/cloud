import { importOnDemand } from "@k2b/cloud/browser/reload";
import { openGlobalSearch } from "@k2b/cloud/browser/search";
import { V2WorkspaceNavigation } from "@k2b/cloud/ssr/islands";
import {
  type Action,
  Avatar,
  Bar,
  Button,
  Canvas,
  Nav,
  type NavGroup,
  RecordHead,
  type TwoActions,
  useLocale,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, type JSX } from "solid-js";
import type { AccountUserView } from "./account-view";
import { type AccountMessages, accountMessages } from "./messages";
import { ACCOUNT_ACTIVITY_PATH, ACCOUNT_KEYS_PATH, ACCOUNT_SEARCH_TAG } from "./paths";

export const changeAccountPicture = async (name: string, t: AccountMessages) => {
  const picture = await importOnDemand(() => import("./change-account-picture"));
  await picture?.changeAccountPicture(name, t);
};

export type AccountTab = "profile" | "security" | "notifications" | "activity" | "keys";
export const sideWidth = { min: 300, default: 360 };

export const useAccountMessages = () => {
  const locale = useLocale();
  return () => accountMessages.resolve([locale()]).t;
};

export const twoActions = (list: readonly Action[]): TwoActions | undefined => {
  const [first, second] = list;
  return first ? (second ? [first, second] : [first]) : undefined;
};

export default function AccountWorkspace(props: {
  user: AccountUserView;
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
    { id: "keys", icon: "key", label: t().apiKeys, href: ACCOUNT_KEYS_PATH },
  ]);
  const groups = createMemo<NavGroup[]>(() => {
    const items = areas().map(({ label, icon, href, id }) => ({
      label,
      icon,
      href,
      current: id === props.place,
      count: id === "activity" ? props.waiting || undefined : undefined,
    }));
    return [{ items: items.slice(0, -1) }, { items: items.slice(-1) }];
  });
  return (
    <>
      <V2WorkspaceNavigation
        search={find}
        label={areas().find((item) => item.id === props.place)?.label ?? t().account}
        groups={groups()}
      />
      <Workspace
        sidebar={<Nav title={t().account} icon="user-circle" groups={groups()} actions={[find]} />}
        sidebarLabel={t().accountSections}
        head={
          <Bar
            start={
              <>
                <Canvas label={t().pictureLabel}>
                  <div data-port="" class="me-picture">
                    <Avatar name={props.user.name} image={props.user.image} lines={2} decorative />
                    <div>
                      <Button
                        variant="ghost"
                        icon="camera"
                        label={t().changeAvatar}
                        onClick={() => void changeAccountPicture(props.user.name, t())}
                      />
                    </div>
                  </div>
                </Canvas>
                <RecordHead compact name={props.user.name} kinds={props.user.kinds} />
              </>
            }
            end={props.actions}
          />
        }
        primary={props.primary}
        detail={props.detail ? true : undefined}
      >
        {props.children}
      </Workspace>
    </>
  );
}
