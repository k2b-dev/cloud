import { historyActivity } from "@k2b/cloud/history/v2";
import { groupDisplayName } from "@k2b/cloud/shared";
import { useLocale } from "@k2b/ui";
import {
  Avatar,
  Button,
  Canvas,
  type ConfirmOptions,
  Dialog,
  Digest,
  Empty,
  Failed,
  Illustration,
  Mark,
  Menu,
  type MenuEntry,
  Notice,
  Pane,
  Row,
  Section,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createSignal, For, Match, Show, Switch } from "solid-js";
import { usePageSwap } from "@/frontend/lib/page-swap";
import AccountsNav from "../../AccountsNav";
import { useAccountsMessages } from "../../messages";
import ApiKeysSection from "../../service-accounts/ApiKeysSection";
import LinuxIdentitySection from "./linux-identity";
import { number, useUserRecordMessages } from "./messages";
import { createCloudAppPairing } from "./pair-cloud-app";
import { PortState, RecordPortHead } from "./record-port";
import { userActionAvailability } from "./user-actions";
import { AddToGroupsDialog, CredentialDialog, EditUserDialog, ExpiryDialog, NotifyDialog } from "./user-dialogs";
import {
  createLoginToken,
  removeAppDevice,
  removeAvatar,
  removeMembership,
  resetPassword,
  revokeSignInDevice,
  saveAvatar,
  setAdmin,
  setProfile,
  setProvider,
} from "./user-requests";
import { type UserGroupView, type UserRecordView, type UserTab, userRecordHref } from "./user-view";

/** One data colour per area of the record, the same in its cell, its section and its rows. */
const area = { access: "#4f46e5", groups: "#2563eb", keys: "#8e1b6f", devices: "#c2410c" };

/** Rows of direct groups the overview shows before "All groups". */
const OVERVIEW_GROUPS = 6;

type Props = {
  record: UserRecordView;
  tab: UserTab;
  recursive: boolean;
  /** The list address this page was opened from, so its links lead back to the same filtered list. */
  list: string;
  listHref: string;
  pendingRequests: number;
};

type Dialogs =
  | { kind: "none" }
  | { kind: "edit" | "notify" | "expiry" | "groups" }
  | { kind: "credential"; title: string; intro: string[]; fields: { label: string; value: string }[] };

/**
 * A user's record, its head and overview ported from the mockup: name, picture, facts and the deeds in the head, its areas as
 * tabs: the overview (key statements, direct groups, Linux identity, details), the memberships, the API keys and the
 * devices. The open tab and the inherited memberships live in the address; every deed asks first where it cannot be
 * taken back, says when it failed, and shows the page again after it worked.
 */
export default function UserScreen(props: Props) {
  const t = useAccountsMessages();
  const r = useUserRecordMessages();
  const locale = useLocale();
  const toast = useToast();
  const { showChanges, openPage } = usePageSwap();
  const record = () => props.record;
  const n = (count: number) => number(count, locale());
  // the data of the open tab; the server sends no other tab's
  const overviewData = () => {
    const open = record().area;
    return open.tab === "overview" ? open : null;
  };
  const groupsData = () => {
    const open = record().area;
    return open.tab === "groups" ? open : null;
  };
  const keysData = () => {
    const open = record().area;
    return open.tab === "keys" ? open : null;
  };
  const devicesData = () => {
    const open = record().area;
    return open.tab === "devices" ? open : null;
  };
  /**
   * A tab's count where this page already knows it (the open tab's own data, and the direct groups on the overview);
   * the others stay without a number rather than cost a statement each on every load.
   */
  const tabCount = (count: number | undefined) => (count === undefined ? undefined : n(count));
  const devicesCount = () => {
    const open = devicesData();
    if (!open || (open.signInDevices === null && open.appDevices === null)) return undefined;
    return (open.signInDevices?.length ?? 0) + (open.appDevices?.length ?? 0);
  };
  /** The direct groups this page knows, which the add dialog leaves out (the server refuses the others too). */
  const knownDirect = () =>
    overviewData()?.directGroups.map((group) => group.id) ??
    groupsData()
      ?.memberships.filter((group) => group.direct)
      .map((group) => group.id) ??
    [];
  const user = () => props.record.user;
  const can = () => userActionAvailability(user(), record().freeIpaEnabled);
  const href = (tab: UserTab, recursive = false, page?: number) => userRecordHref(user().id, props.list, { tab, recursive, page });
  const [dialog, setDialog] = createSignal<Dialogs>({ kind: "none" });
  const [busy, setBusy] = createSignal<string | null>(null);
  /** Why the last deed failed, in the server's words: it stays at the top of the record until it is dismissed. */
  const [failure, setFailure] = createSignal<string | null>(null);
  /** The way to the next and the earlier pages of memberships, as links: each page loads on the server. */
  const pagerOf = (data: { page: number; pages: number }) =>
    data.page < data.pages
      ? {
          label: r().nextPage({ page: data.page + 1, pages: data.pages }),
          href: href("groups", props.recursive, data.page + 1),
          forward: true,
        }
      : data.page > 1
        ? { label: r().firstPage, href: href("groups", props.recursive) }
        : undefined;
  const closed = (changed: boolean) => {
    setDialog({ kind: "none" });
    if (changed) void showChanges();
  };
  const pairing = createCloudAppPairing({
    userId: user().id,
    name: record().cloudApp.name,
    administrator: record().cloudApp.administrator,
    blocked: record().cloudApp.blocked,
    paired: () => void showChanges(),
  });

  /** One deed: asks first when `question` is given, runs once at a time, and says when it failed. */
  const deed = async (key: string, question: ConfirmOptions | null, run: () => Promise<void>) => {
    if (busy()) return;
    if (question && !(await Dialog.confirm(question))) return;
    setBusy(key);
    setFailure(null);
    try {
      await run();
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : r().deedFailed);
    } finally {
      setBusy(null);
    }
  };
  const changed = (key: string, question: ConfirmOptions | null, run: () => Promise<void>) =>
    deed(key, question, async () => {
      await run();
      await showChanges();
    });
  const uid = () => user().uid;
  /** A value to the clipboard; the toast says that it worked, or what to do when the browser refused. */
  const copyText = async (value: string) => {
    try {
      if (!navigator.clipboard) throw new Error("no clipboard");
      await navigator.clipboard.writeText(value);
      toast(t().copied, { status: "ok" });
    } catch {
      toast(t().copyFailed, { status: "bad" });
    }
  };

  const changeAvatar = () =>
    // k2b-ui gap: the avatar dialog comes from @k2b/cloud/account/ui (v1 dialog); v2 has no image crop dialog yet. It loads
    // only when asked for, so the record does not carry it.
    void import("@k2b/cloud/account/ui").then(({ openAvatarUploadDialog }) =>
      openAvatarUploadDialog({
        username: user().displayName || uid(),
        userId: user().id,
        avatarHash: user().avatarHash,
        subtitle: t().avatarSubtitle({ uid: uid() }),
        visibilityText: t().avatarVisibility,
        messages: { formats: t().avatarFormats },
        onSave: async (dataUrl) => {
          await saveAvatar(user().id, dataUrl, t());
          await showChanges();
        },
        onRemove: user().avatarHash
          ? async () => {
              await removeAvatar(user().id, t());
              await showChanges();
            }
          : undefined,
      }),
    );
  const resetUserPassword = () =>
    deed(
      "password",
      { title: t().resetPassword, description: t().resetPasswordConfirm({ uid: uid() }), confirm: t().reset, cancel: t().cancel },
      async () => {
        const password = await resetPassword(user(), t());
        setDialog({
          kind: "credential",
          title: t().temporaryPasswordCreated,
          intro: [t().temporaryPasswordIntro, t().temporaryPasswordNextLogin],
          fields: [{ label: t().temporaryPassword, value: password }],
        });
      },
    );
  const loginToken = () =>
    deed(
      "token",
      {
        title: t().createLoginToken,
        description: t().createLoginTokenConfirm({ identity: user().mail ?? uid() }),
        confirm: t().createToken,
        cancel: t().cancel,
      },
      async () => {
        const token = await createLoginToken(user(), t());
        setDialog({
          kind: "credential",
          title: t().loginTokenCreated,
          intro: [t().loginTokenIntro({ minutes: Math.ceil(token.expiresInSeconds / 60) }), t().loginTokenShare],
          fields: [
            { label: t().loginToken, value: token.token },
            { label: t().directLoginLink, value: token.magicLink },
          ],
        });
      },
    );
  const profile = (next: "user" | "guest") =>
    changed(
      "profile",
      {
        title: next === "guest" ? t().setGuestQuestion({ uid: uid() }) : t().setFullQuestion({ uid: uid() }),
        description: next === "guest" ? t().guestProfileDescription : t().fullProfileDescription,
        confirm: next === "guest" ? t().setGuestAccount : t().setFullAccount,
        cancel: t().cancel,
      },
      () => setProfile(user(), next, t()),
    );
  const admin = (next: boolean) =>
    changed(
      "admin",
      {
        title: next ? t().grantLocalAdmin : t().revokeLocalAdmin,
        description: next ? t().grantLocalAdminConfirm({ uid: uid() }) : t().revokeLocalAdminConfirm({ uid: uid() }),
        confirm: next ? t().grantAdmin : t().revokeAdmin,
        danger: !next,
        cancel: t().cancel,
      },
      () => setAdmin(user(), next, t()),
    );
  const provider = (next: "ipa" | "local") =>
    changed(
      "provider",
      next === "ipa"
        ? {
            title: t().switchToIpaQuestion({ uid: uid() }),
            description: [
              t().switchToIpaDescription,
              t().keepsUidEmail,
              t().keepsDatabaseIdentity,
              t().localGroupsStayLocal,
              t().ipaGroupsDerived,
            ].join(" "),
            confirm: t().createFreeIpaAccount,
            cancel: t().cancel,
          }
        : {
            title: t().switchToLocalQuestion({ uid: uid() }),
            description: [
              t().switchToLocalDescription,
              t().keepsDatabaseIdentity,
              t().localGroupsUntouched,
              t().ipaRelationsRemoved,
              t().profilePreserved,
            ].join(" "),
            confirm: t().makeLocal,
            danger: true,
            cancel: t().cancel,
          },
      () => setProvider(user(), next, t()),
    );
  const destroy = () =>
    deed(
      "delete",
      {
        title: t().deleteUserQuestion({ uid: uid() }),
        description: [
          [user().displayName || uid(), user().mail].filter(Boolean).join(" · "),
          t().deleteUserExplanation({ freeIpa: user().provider === "ipa" }),
          t().deleteUserNoTransfer,
        ].join(" "),
        confirm: t().delete,
        danger: true,
        cancel: t().cancel,
      },
      async () => {
        const { deleteUserRequest } = await import("../delete-user");
        await deleteUserRequest(user(), t());
        toast(r().deleted, { status: "ok" });
        await openPage(props.listHref);
      },
    );

  const menu = (): MenuEntry[] => {
    const allowed = can();
    const entries: MenuEntry[] = [
      { label: t().changeAvatar, icon: "camera", onClick: changeAvatar },
      ...(allowed.canMutate ? [{ label: t().edit, icon: "pencil", onClick: () => setDialog({ kind: "edit" }) }] : []),
      ...(allowed.notify ? [{ label: t().notify, icon: "send", onClick: () => setDialog({ kind: "notify" }) }] : []),
      ...(allowed.setExpiry ? [{ label: t().setExpiry, icon: "calendar", onClick: () => setDialog({ kind: "expiry" }) }] : []),
      {
        title: t().auditLog,
        items: [
          { label: t().actionsByUser, icon: "clipboard-list", href: allowed.auditByUserHref },
          { label: t().actionsOnUser, icon: "user-search", href: allowed.auditOnUserHref },
        ],
      },
      {
        title: t().access,
        items: [
          ...(allowed.ipaDeeds ? [{ label: t().makeLocal, icon: "home-move", onClick: () => void provider("local") }] : []),
          ...(allowed.loginToken ? [{ label: t().loginToken, icon: "key", onClick: () => void loginToken() }] : []),
          ...(allowed.local
            ? [
                allowed.guest
                  ? { label: t().promote, icon: "user-up", onClick: () => void profile("user") }
                  : { label: t().demote, icon: "user-down", onClick: () => void profile("guest") },
              ]
            : []),
          ...(allowed.local && !allowed.guest && !allowed.localAdmin
            ? [{ label: t().grantAdmin, icon: "shield-check", onClick: () => void admin(true) }]
            : []),
          ...(allowed.createIpa ? [{ label: t().createFreeIpa, icon: "building-fortress", onClick: () => void provider("ipa") }] : []),
        ],
      },
      ...(allowed.ipaDeeds ? [{ label: t().resetPassword, icon: "lock-open", danger: true, onClick: () => void resetUserPassword() }] : []),
      ...(allowed.local && allowed.localAdmin && !allowed.guest
        ? [{ label: t().revokeAdmin, icon: "shield-x", danger: true, onClick: () => void admin(false) }]
        : []),
      ...(allowed.canMutate ? [{ label: t().delete, icon: "trash", danger: true, onClick: () => void destroy() }] : []),
    ];
    const flat = entries.flatMap<MenuEntry>((entry) => (typeof entry !== "string" && "title" in entry ? entry.items : [entry]));
    return flat.length <= 7 ? flat : entries.filter((entry) => typeof entry === "string" || !("title" in entry) || entry.items.length > 0);
  };

  const providerName = (group: UserGroupView) => (group.provider === "ipa" ? "FreeIPA" : t().local);
  const providerWord = () => (user().provider === "ipa" ? "FreeIPA" : t().local);
  const groupRow = (group: UserGroupView, removable: boolean) => {
    const name = groupDisplayName(group, locale());
    const key = `group:${group.id}`;
    return (
      <Row
        mark={{ icon: "users-group", color: area.groups }}
        lines={[name, group.description || r().noDescription]}
        meta={removable ? `${providerName(group)} · ${group.direct ? r().direct : r().inherited}` : providerName(group)}
        href={`/app/accounts/groups/${group.id}`}
        end={
          removable && group.direct ? (
            <Button
              danger
              variant="ghost"
              icon="user-minus"
              label={r().removeFromGroup({ group: name })}
              busy={busy() === key}
              onClick={() =>
                void changed(
                  key,
                  {
                    title: r().removeFromGroupQuestion({ name: uid(), group: name }),
                    description: r().removeFromGroupConsequence,
                    confirm: r().remove,
                    danger: true,
                    cancel: t().cancel,
                  },
                  () => removeMembership(group.id, user().id, t()),
                )
              }
            />
          ) : undefined
        }
      />
    );
  };
  const addAction = () => ({ label: r().addToGroups, icon: "users-plus", onClick: () => setDialog({ kind: "groups" }) });
  const noGroups = () => <Empty illustration={<Illustration name="welcome" />} text={t().noGroupMemberships} inlineAction={addAction()} />;

  const groups = () => (
    <Show when={groupsData()}>
      {(data) => (
        <>
          <Section
            icon="users-group"
            color={area.groups}
            title={r().memberOf}
            count={n(data().total)}
            summary={
              props.recursive ? t().membershipsIncludingInherited({ count: data().total }) : t().directMemberships({ count: data().total })
            }
            actions={[
              props.recursive
                ? { label: t().directOnly, icon: "git-branch", href: href("groups") }
                : { label: r().includeInherited, icon: "git-branch", href: href("groups", true) },
              addAction(),
            ]}
            more={pagerOf(data())}
          >
            <Show when={data().memberships.length > 0} fallback={noGroups()}>
              {/* k2b-ui gap: virtualized list (lane MW); until then the server sends one page of GROUPS_PAGE rows. */}
              <For each={data().memberships}>{(group) => groupRow(group, true)}</For>
            </Show>
          </Section>
          <Show when={data().managed.length > 0}>
            <Section
              icon="shield"
              color={area.groups}
              title={t().manages}
              count={n(data().managedTotal)}
              summary={t().manageableGroups({ count: data().managedTotal })}
            >
              {/* at most one page of managed groups; the count says how many there are */}
              <For each={data().managed}>{(group) => groupRow(group, false)}</For>
            </Section>
          </Show>
        </>
      )}
    </Show>
  );

  // the person's own keys: the section every account shows, paging the API itself (lane C)
  const keys = () => (
    <Show when={keysData()}>
      {(data) => (
        <ApiKeysSection
          account={{ kind: "person", userId: user().id, name: record().title, active: !record().expired }}
          first={data().keys}
          modelsAvailable={data().modelsAvailable}
          timeZone={data().timeZone}
        />
      )}
    </Show>
  );

  const devices = () => (
    <Show when={devicesData()}>
      {(data) => (
        <>
          <Section
            icon="login"
            color={area.devices}
            title={t().cloudLogin}
            count={data().signInDevices?.length}
            summary={t().cloudLoginDescription}
            actions={
              data().signInPairHref ? [{ label: t().pairAppDevice, icon: "device-mobile", href: data().signInPairHref ?? "" }] : undefined
            }
          >
            <Switch>
              <Match when={data().signInDevices === null}>
                <Failed illustration={<Illustration name="error" />} text={t().devicesUnavailable} onRetry={() => void showChanges()} />
              </Match>
              <Match when={data().signInDevices?.length === 0}>
                <Empty illustration={<Illustration name="welcome" />} text={t().noPairedDevices} />
              </Match>
              <Match when={data().signInDevices}>
                {(list) => (
                  <For each={list()}>
                    {(device) => (
                      <Row
                        mark={{ icon: "device-mobile", color: area.devices }}
                        lines={[
                          device.name,
                          [r().pairedOn({ date: device.paired }), device.assisted ? t().pairedWithAdmin : null].filter(Boolean).join(" · "),
                        ]}
                        time={device.lastUsed ? r().usedOn({ date: device.lastUsed }) : t().notUsedYet}
                        end={
                          <Button
                            danger
                            variant="ghost"
                            icon="device-mobile-off"
                            label={t().revokeDeviceLabel({ name: device.name })}
                            busy={busy() === `device:${device.id}`}
                            onClick={() =>
                              void changed(
                                `device:${device.id}`,
                                {
                                  title: r().revokeDeviceQuestion({ name: device.name }),
                                  description: r().revokeDeviceConsequence,
                                  confirm: t().revokeDevice,
                                  danger: true,
                                  cancel: t().cancel,
                                },
                                () => revokeSignInDevice(user().id, device.id, t()),
                              )
                            }
                          />
                        }
                      />
                    )}
                  </For>
                )}
              </Match>
            </Switch>
          </Section>
          <Section
            icon="apps"
            color={area.devices}
            title={t().cloudApp}
            count={data().appDevices?.length}
            summary={t().cloudAppDescription({ cloud: data().cloud })}
            actions={[{ label: t().cloudAppPair, icon: "qrcode", onClick: pairing.start, disabled: record().cloudApp.blocked }]}
          >
            <Show when={record().cloudApp.blocked}>
              <Notice tone="warn" icon="lock">
                {t().cloudAppBlocked({ name: record().cloudApp.name })}
              </Notice>
            </Show>
            <Switch>
              <Match when={data().appDevices === null}>
                <Failed illustration={<Illustration name="error" />} text={t().appDevicesUnavailable} onRetry={() => void showChanges()} />
              </Match>
              <Match when={data().appDevices?.length === 0}>
                <Empty illustration={<Illustration name="welcome" />} text={t().cloudAppEmpty} />
              </Match>
              <Match when={data().appDevices}>
                {(list) => (
                  <For each={list()}>
                    {(device) => (
                      <Row
                        mark={{ icon: device.platform === "other" ? "device-tablet" : "device-mobile", color: area.devices }}
                        lines={[device.name, [platformName(device.platform), r().pairedOn({ date: device.paired })].join(" · ")]}
                        time={r().usedOn({ date: device.lastUsed })}
                        end={
                          <Button
                            danger
                            variant="ghost"
                            icon="device-mobile-off"
                            label={t().removeAppDeviceLabel({ name: device.name })}
                            busy={busy() === `app:${device.id}`}
                            onClick={() =>
                              void changed(
                                `app:${device.id}`,
                                {
                                  title: r().removeAppDeviceQuestion({ name: device.name }),
                                  description: r().removeAppDeviceConsequence,
                                  confirm: t().removeAppDevice,
                                  danger: true,
                                  cancel: t().cancel,
                                },
                                () => removeAppDevice(user().id, device.id, t()),
                              )
                            }
                          />
                        }
                      />
                    )}
                  </For>
                )}
              </Match>
            </Switch>
          </Section>
        </>
      )}
    </Show>
  );
  const platformName = (platform: "ios" | "android" | "other") =>
    platform === "ios" ? t().platformIos : platform === "android" ? t().platformAndroid : t().platformOther;

  const credential = () => {
    const open = dialog();
    return open.kind === "credential" ? open : null;
  };

  return (
    <Workspace sidebar={<AccountsNav active="users" pendingRequests={props.pendingRequests} />}>
      <Pane label={r().record} scrollKey="accounts-user-record">
        {/* the head, ported from the mockup (accounts-v2-mockup v4, screen 1): name, facts, the one problem, the tabs */}
        <Canvas label={record().title}>
          <RecordPortHead
            face={<Avatar name={record().title} image={record().image} decorative />}
            name={record().title}
            meta={
              <>
                <span class="ar-mono">{uid()}</span>
                {[...record().kinds, providerWord()].map((word) => ` · ${word}`).join("")}
              </>
            }
            actions={
              <>
                {/* on the phone "Bearbeiten" stands in the menu only */}
                <Show when={can().canMutate}>
                  <span class="ar-wide">
                    <Button icon="pencil" onClick={() => setDialog({ kind: "edit" })}>
                      {t().edit}
                    </Button>
                  </span>
                </Show>
                <Menu label={t().userActions} items={menu()} />
              </>
            }
            facts={[
              {
                label: t().status,
                value: (
                  <PortState tone={record().status === "active" ? "ok" : record().status === "invited" ? "warn" : "bad"}>
                    {record().status === "active"
                      ? r().statusActive
                      : record().status === "invited"
                        ? r().statusInvited
                        : r().statusExpired}
                  </PortState>
                ),
              },
              { label: r().lastSignInLabel, value: record().lastSignIn ?? <small>{r().neverSignedIn}</small> },
              { label: t().expires, value: record().expires ?? <small>{t().never}</small> },
              ...(overviewData() ? [{ label: t().groups, value: r().directCount({ count: overviewData()?.directCount ?? 0 }) }] : []),
            ]}
            problem={
              record().expired && record().expires ? { tone: "warn", text: r().expiredNotice({ date: record().expires ?? "" }) } : undefined
            }
            tabs={{
              label: r().areas,
              items: [
                { label: r().overview, icon: "layout-grid", href: href("overview"), current: props.tab === "overview" },
                {
                  label: t().groups,
                  icon: "users-group",
                  count: tabCount(overviewData()?.directCount ?? groupsData()?.total),
                  href: href("groups", props.recursive),
                  current: props.tab === "groups",
                },
                {
                  label: t().apiKeys,
                  icon: "key",
                  count: tabCount(keysData()?.keys?.total),
                  href: href("keys"),
                  current: props.tab === "keys",
                },
                {
                  label: r().devices,
                  icon: "devices",
                  count: tabCount(devicesCount()),
                  href: href("devices"),
                  current: props.tab === "devices",
                },
              ],
            }}
          />
        </Canvas>
        <Show when={failure()}>
          {(message) => (
            <Notice tone="bad" icon="alert-circle" actions={[{ label: t().close, onClick: () => setFailure(null) }]}>
              {message()}
            </Notice>
          )}
        </Show>
        {/* the overview, ported from the mockup (accounts-v2-mockup v4, screen 1): what the account is on the left
            (details, direct groups, Linux identity, SSH keys), what happened to it on the right */}
        <Show when={overviewData()}>
          {(data) => (
            <Canvas label={r().overview}>
              <div class="ar-body">
                <div class="ar-main">
                  <section class="ar-sec" aria-labelledby="ar-details">
                    <h3 id="ar-details">{r().details}</h3>
                    <dl class="ar-kv">
                      <For each={data().facts}>
                        {(fact) => (
                          <>
                            <dt>{fact.label}</dt>
                            <dd data-tone={fact.overdue ? "bad" : undefined} data-missing={fact.missing ? "" : undefined}>
                              <span classList={{ "ar-mono": fact.mono }}>{fact.value}</span>
                              <Show when={fact.copy}>
                                <button
                                  type="button"
                                  class="ar-copy"
                                  aria-label={`${t().copy}: ${fact.label}`}
                                  onClick={() => void copyText(fact.value)}
                                >
                                  <i class="ti ti-copy" aria-hidden="true" />
                                </button>
                              </Show>
                            </dd>
                          </>
                        )}
                      </For>
                    </dl>
                  </section>
                  <section class="ar-sec" aria-labelledby="ar-groups">
                    <h3 id="ar-groups">
                      {r().directGroupsTitle} <em>{n(data().directCount)}</em>
                      <span class="ar-act ar-wide">
                        <Button icon="users-plus" onClick={() => setDialog({ kind: "groups" })}>
                          {r().addToGroups}
                        </Button>
                      </span>
                      <span class="ar-act ar-narrow">
                        <Button variant="ghost" icon="users-plus" label={r().addToGroups} onClick={() => setDialog({ kind: "groups" })} />
                      </span>
                    </h3>
                    <Show when={data().directCount > 0} fallback={noGroups()}>
                      <ul class="ar-lines">
                        <For each={data().directGroups}>
                          {(group) => (
                            <li class="ar-line">
                              <a href={`/app/accounts/groups/${group.id}`}>
                                <Mark icon="users-group" color={area.groups} />
                                <b>{groupDisplayName(group, locale())}</b>
                                <span class="ar-muted">{[providerName(group), group.description].filter(Boolean).join(" · ")}</span>
                              </a>
                            </li>
                          )}
                        </For>
                      </ul>
                      <Show when={data().directCount > OVERVIEW_GROUPS}>
                        <a class="ar-all" href={href("groups")}>
                          {r().allMemberships} ›
                        </a>
                      </Show>
                    </Show>
                  </section>
                  <Show when={data().linux}>{(linux) => <LinuxIdentitySection initial={linux()} />}</Show>
                  <Show when={data().sshFingerprints.length > 0}>
                    <section class="ar-sec" aria-labelledby="ar-ssh">
                      <h3 id="ar-ssh">
                        {r().sshKeys} <em>{n(data().sshFingerprints.length)}</em>
                      </h3>
                      <dl class="ar-kv">
                        <For each={data().sshFingerprints}>
                          {(value, index) => (
                            <>
                              <dt>{String(index() + 1)}</dt>
                              <dd>
                                <span class="ar-mono">{value}</span>
                                <button
                                  type="button"
                                  class="ar-copy"
                                  aria-label={`${t().copy}: ${r().sshKeys} ${index() + 1}`}
                                  onClick={() => void copyText(value)}
                                >
                                  <i class="ti ti-copy" aria-hidden="true" />
                                </button>
                              </dd>
                            </>
                          )}
                        </For>
                      </dl>
                    </section>
                  </Show>
                </div>
                {/* what was done to the account lately, as sentences with the person who did it */}
                <aside class="ar-side" aria-labelledby="ar-activity">
                  <section class="ar-sec">
                    <h3 id="ar-activity">
                      {r().activity}
                      <Show when={data().activity?.length}>
                        <a class="ar-more" href={can().auditOnUserHref}>
                          {r().allActivity}
                        </a>
                      </Show>
                    </h3>
                    <Show when={data().activity} fallback={<Failed text={r().activityFailed} onRetry={() => void showChanges()} />}>
                      {(entries) => (
                        <Show
                          when={entries().length > 0}
                          fallback={<Empty illustration={<Illustration name="welcome" />} text={r().noActivity} />}
                        >
                          <Digest
                            timeline
                            label={r().activity}
                            activity={entries().map((entry) => ({
                              id: entry.id,
                              ...(entry.via
                                ? historyActivity(entry.via, locale())
                                : { person: { name: entry.actor, image: entry.actorImage }, actor: entry.actor }),
                              text: entry.action,
                              at: entry.at,
                              time: entry.when,
                            }))}
                          />
                        </Show>
                      )}
                    </Show>
                  </section>
                </aside>
              </div>
            </Canvas>
          )}
        </Show>
        {/* the other areas are v2 sections; each draws only while its tab is open */}
        {groups()}
        {keys()}
        {devices()}
      </Pane>
      {/* each dialog starts fresh: it exists only while it is open */}
      <Show when={dialog().kind === "edit"}>
        <EditUserDialog user={user()} localEmailOptional={record().localEmailOptional} open close={closed} />
      </Show>
      <Show when={dialog().kind === "notify"}>
        <NotifyDialog
          user={user()}
          open
          close={(sent) => {
            setDialog({ kind: "none" });
            if (sent) toast(r().notified, { status: "ok" });
          }}
        />
      </Show>
      <Show when={dialog().kind === "expiry"}>
        <ExpiryDialog user={user()} open close={closed} />
      </Show>
      <Show when={dialog().kind === "groups"}>
        <AddToGroupsDialog user={user()} exclude={knownDirect()} open close={closed} />
      </Show>
      <Show when={credential()}>
        {(open) => (
          <CredentialDialog
            open
            title={open().title}
            intro={open().intro}
            fields={open().fields}
            close={() => setDialog({ kind: "none" })}
          />
        )}
      </Show>
      {pairing.dialog()}
    </Workspace>
  );
}
