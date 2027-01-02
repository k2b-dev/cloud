import {
  Avatar,
  Button,
  Canvas,
  Dialog,
  Empty,
  Facts,
  Icon,
  Illustration,
  Inline,
  List,
  Notice,
  Pane,
  Row,
  Section,
  Text,
} from "@k2b/ui/v2";
import { createSignal, For, onMount, Show } from "solid-js";
import AccountWorkspace, { changeAccountPicture, sideWidth, twoActions, useAccountMessages } from "./AccountWorkspace";
import type { AccountUserView } from "./account-view";
import { useFreeIpaRequest } from "./freeipa-request";
import { ACCOUNT_KINDS } from "./kinds";
import { ACCOUNT_ACTIVITY_PATH } from "./paths";
import { type AccountExtension, type ProfileActionsUser, useProfileActions } from "./profile-actions";
import ScreenSection, { type ScreenSettings } from "./ScreenSection";

type Fact = { label: string; value: string };
export type ProfileScreenProps = {
  user: AccountUserView;
  actionsUser: ProfileActionsUser;
  appName: string;
  freeIpaEnabled: boolean;
  /** `?action=extend`: the expiry notice's deed is what the person came for. */
  extendHint: boolean;
  /** The account's expiry as the server read it, with its date formatted; null without an expiry. */
  expiry: { title: string; tone: "bad" | "warn" | "note"; before: string } | null;
  /** What "Extend account" does; null where only the server's answer says it. */
  extension: AccountExtension | null;
  /** The names of every group of the person, direct or through another group, in the order of their language. */
  groups: string[];
  /** The FreeIPA account request, absent where it is not offered; `pendingSince` while a request waits. */
  freeIpa: { pendingSince: string | null } | null;
  limitedAccess: boolean;
  personal: Fact[];
  contacts: Fact[];
  screen: ScreenSettings;
  waiting: number;
  requests: { id: string; title: string; app: string; canApprove: boolean }[];
  passkeys: number;
  lastPasskey: { name: string; when: string } | null;
};

export default function ProfileScreen(props: ProfileScreenProps) {
  const t = useAccountMessages();
  const actions = useProfileActions({
    user: props.actionsUser,
    appName: props.appName,
    freeIpaEnabled: props.freeIpaEnabled,
    extension: props.extension,
  });
  const [visibility, setVisibility] = createSignal(false);
  const holders = () => (props.appName ? t().holdersNamed({ appName: props.appName }) : t().holdersAll);
  // `/me#groups` and `/me/access`: the browser jumps to the anchor in the server's markup, and drawing the island
  // again loses that place.
  onMount(() => document.getElementById(location.hash.slice(1))?.scrollIntoView());
  const changePicture = () => void changeAccountPicture(props.user.name, t());
  const edit = actions.editProfile;
  const editDetails = actions.editDetails;
  const extendAction = () => {
    const extend = actions.extend;
    return extend
      ? ([{ label: actions.extending() ? t().extending : t().extendAccount, icon: "calendar-plus", onClick: extend }] as const)
      : undefined;
  };
  // An expiry far away is a fact of the first row; only a near or passed one becomes a notice with its deed.
  const urgentExpiry = () => {
    const expiry = props.expiry;
    return expiry && expiry.tone !== "note" ? expiry : null;
  };
  const request = useFreeIpaRequest({
    givenname: props.actionsUser.givenname,
    sn: props.actionsUser.sn,
    displayName: props.actionsUser.displayName,
    appName: props.appName,
  });
  return (
    <AccountWorkspace
      place="profile"
      waiting={props.waiting}
      actions={
        edit && (
          <Button variant="primary" icon="pencil" onClick={edit}>
            {t().editProfile}
          </Button>
        )
      }
    >
      <Pane.Split>
        <Pane label={t().profile}>
          <Show when={props.extendHint && actions.extend}>
            <Notice tone="note" icon="info-circle">
              {t().extendHint}
            </Notice>
          </Show>
          <Show when={urgentExpiry()}>
            {(expiry) => (
              <Notice tone={expiry().tone} icon="calendar-time" title={expiry().title} actions={extendAction()}>
                {expiry().before}
              </Notice>
            )}
          </Show>
          <Show when={props.limitedAccess}>
            <Notice tone="note" icon="info-circle">
              {t().limitedAccess}
            </Notice>
          </Show>

          <Show when={props.actionsUser.provider === "ipa"}>
            <Canvas label={t().freeIpaAccount}>
              <div data-port="account-provider" class="me-provider" role="note">
                <Icon name="building-fortress" />
                <div>
                  <strong>{t().ipaConnected}</strong>
                  <div>{props.freeIpaEnabled ? t().ipaWrite : t().ipaOff}</div>
                </div>
              </div>
            </Canvas>
          </Show>
          <Section
            id="personal"
            title={t().profileTitle}
            actions={twoActions([
              { icon: "eye", label: t().visibility, onClick: () => setVisibility(true) },
              ...(!urgentExpiry() && (props.expiry || props.extendHint) ? (extendAction() ?? []) : []),
            ])}
          >
            <Facts
              fixedLabels
              items={[
                {
                  label: t().pictureLabel,
                  value: (
                    <Inline wrap>
                      <Avatar name={props.user.name} image={props.user.image} lines={2} />
                      <Button variant="text" icon="camera" onClick={changePicture}>
                        {t().changeAvatar}
                      </Button>
                    </Inline>
                  ),
                },
                { label: t().displayName, value: props.user.name },
                { label: t().username, value: props.user.uid, copy: props.user.uid },
                ...props.personal,
              ]}
            />
          </Section>
          <Show when={props.contacts.length}>
            <Section
              id="contact"
              title={t().contactsTitle}
              actions={editDetails ? [{ icon: "pencil", label: t().changeDetails, onClick: editDetails }] : undefined}
            >
              <Facts fixedLabels items={props.contacts} />
            </Section>
          </Show>
          <ScreenSection {...props.screen} />
          <Section id="groups" title={t().groups}>
            <Show when={props.groups.length > 0} fallback={<Empty illustration={<Illustration name="welcome" />} text={t().noGroups} />}>
              <List>
                <For each={props.groups}>{(name) => <Row lines={[name]} />}</For>
              </List>
            </Show>
          </Section>
          <Show when={props.freeIpa}>
            {(freeIpa) => (
              <Section id="freeipa" icon="building-fortress" title={t().freeIpaAccount}>
                <Show
                  when={freeIpa().pendingSince}
                  fallback={
                    <Row
                      mark={ACCOUNT_KINDS.freeIpa}
                      lines={[t().requestFreeIpaAccount, t().freeIpaAccountDescription]}
                      action={{ label: t().requestFreeIpaAccount, onClick: request.request }}
                    />
                  }
                >
                  {(since) => (
                    <Notice
                      tone="note"
                      icon="hourglass"
                      actions={[
                        {
                          label: request.withdrawing() ? t().withdrawing : t().withdrawRequest,
                          icon: "x",
                          danger: true,
                          disabled: request.withdrawing(),
                          onClick: request.withdraw,
                        },
                      ]}
                    >
                      {t().requestPendingSince({ date: since() })}
                    </Notice>
                  )}
                </Show>
              </Section>
            )}
          </Show>
        </Pane>
        <Pane side label={t().activity} width={sideWidth}>
          <Section
            title={t().approvals}
            actions={[{ label: t().historyLabel, icon: "history", href: ACCOUNT_ACTIVITY_PATH + "?kind=sign-ins" }]}
          >
            <Show
              when={props.waiting > 0}
              fallback={
                <Row
                  mark={{ icon: "circle-check", color: ACCOUNT_KINDS.passkey.color }}
                  lines={[t().caughtUp, t().noneWaiting]}
                  href={ACCOUNT_ACTIVITY_PATH}
                />
              }
            >
              <For each={props.requests}>
                {(request) => (
                  <Row
                    mark={request.canApprove ? { icon: "file-check", color: "#b45309" } : { icon: "clock" }}
                    lines={[request.title, request.canApprove ? `${request.app} · ${t().reviewRequest}` : t().otherReviewer]}
                    href={`${ACCOUNT_ACTIVITY_PATH}?entry=${encodeURIComponent(request.id)}`}
                  />
                )}
              </For>
            </Show>
          </Section>
          <Section title={t().security}>
            <Row
              mark={ACCOUNT_KINDS.passkey}
              lines={[
                props.passkeys === 1
                  ? t().passkeyOne
                  : props.passkeys
                    ? t().configuredPasskeys({ count: props.passkeys })
                    : t().noPasskeyYet,
                props.passkeys === 1 ? t().passkeyBackup : t().manageSignIn,
              ]}
              href="/me/security"
            />
          </Section>
          <Show when={props.lastPasskey}>
            {(key) => (
              <Section title={t().lastPasskey}>
                <Row icon="device-laptop" lines={[key().name, key().when]} href={`${ACCOUNT_ACTIVITY_PATH}?kind=sign-ins`} />
              </Section>
            )}
          </Show>
        </Pane>
      </Pane.Split>
      <Dialog
        title={t().visibility}
        open={visibility()}
        onOpenChange={setVisibility}
        foot={<Button onClick={() => setVisibility(false)}>{t().close}</Button>}
      >
        <Text>{t().identityVisibility({ holders: holders() })}</Text>
        <Text>{t().visiblePicture}</Text>
        <Show when={props.contacts.length}>
          <Text>{t().detailVisibility({ holders: holders() })}</Text>
        </Show>
      </Dialog>
      {actions.dialogs()}
      {request.dialogs()}
    </AccountWorkspace>
  );
}
