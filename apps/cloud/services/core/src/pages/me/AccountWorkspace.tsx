import { importOnDemand } from "@k2b/cloud/browser/reload";
import { PERSON_SERVICE_ACCOUNTS_PAGE } from "@k2b/cloud/contracts";
import { V2WorkspaceNavigation } from "@k2b/cloud/ssr/islands";
import {
  type Action,
  Avatar,
  Bar,
  Button,
  Canvas,
  Dialog,
  Empty,
  Illustration,
  Input,
  List,
  Nav,
  type NavGroup,
  RecordHead,
  Row,
  type TwoActions,
  useLocale,
  Workspace,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, Show } from "solid-js";
import type { AccountUserView } from "./account-view";
import { type AccountMessages, accountMessages } from "./messages";
import { ACCOUNT_ACTIVITY_PATH } from "./paths";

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
  const [searching, setSearching] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const find = {
    get label() {
      return t().settingsSearch;
    },
    icon: "search",
    onClick: () => {
      setQuery("");
      setSearching(true);
    },
  };
  const areas = createMemo(() => [
    { id: "profile", icon: "user", label: t().profile, href: "/me", terms: t().searchProfile },
    { id: "security", icon: "shield-lock", label: t().securityAndDevices, href: "/me/security", terms: t().searchSecurity },
    { id: "notifications", icon: "bell", label: t().notifications, href: "/me/notifications", terms: t().searchNotifications },
    { id: "activity", icon: "history", label: t().activity, href: ACCOUNT_ACTIVITY_PATH, terms: t().openApprovals },
    { id: "service-accounts", icon: "robot", label: t().serviceAccounts, href: PERSON_SERVICE_ACCOUNTS_PAGE, terms: t().searchKeys },
  ]);
  const groups = createMemo<NavGroup[]>(() => {
    const items = areas().map(({ label, icon, href, id }) => ({
      label,
      icon,
      href,
      current: id === props.place,
      count: id === "activity" ? props.waiting || undefined : undefined,
    }));
    return [{ items }];
  });
  const results = createMemo(() =>
    [
      ...areas(),
      { icon: "users-group", label: t().groups, href: "/me?groups=all#groups", terms: "" },
      {
        icon: "device-desktop",
        label: t().screenTitle,
        href: "/me#screen",
        terms: [t().appearance, t().hideScreen, t().sharedPC].join(" "),
      },
    ].filter((item) => (item.label + " " + item.terms).toLowerCase().includes(query().trim().toLowerCase())),
  );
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
      <Dialog
        title={t().settingsSearch}
        open={searching()}
        onOpenChange={setSearching}
        foot={<Button onClick={() => setSearching(false)}>{t().close}</Button>}
      >
        <Input type="search" icon="search" label={t().settingsSearch} placeholder={t().settingsSearch} value={query()} onInput={setQuery} />
        <Show when={results().length} fallback={<Empty illustration={<Illustration name="search" />} text={t().noSettings} />}>
          <List label={t().accountSections}>
            <For each={results()}>
              {(item) => <Row icon={item.icon} lines={[item.label]} href={item.href} onOpen={() => setSearching(false)} />}
            </For>
          </List>
        </Show>
      </Dialog>
    </>
  );
}
