import { isManagerEntry } from "@k2b/cloud/access/ui";
import { cloudAvatarImage } from "@k2b/cloud/account/ui";
import {
  Band,
  Bar,
  Button,
  Choice,
  Dialog,
  Empty,
  Failed,
  Field,
  Illustration,
  Inline,
  Input,
  List,
  Loading,
  Menu,
  type MenuEntry,
  Notice,
  Row,
  Section,
  Select,
  Text,
  useLocale,
} from "@k2b/ui/v2";
import { createSignal, createUniqueId, For, type JSX, Show } from "solid-js";
import type { z } from "zod";
import type { MemberSchema, PermissionSchema, SharedItem } from "../../service/contracts";
import { type ChatInfoPanelProps, createMemberList } from "../ChatInfoPanel";
import { type ChatNotificationSettingsProps, createNotificationChoice, NOTIFICATION_SETTINGS_HREF } from "../ChatNotificationSettings";
import { type ChatSharedSectionProps, createSharedList, SHARED_KINDS, sharedRowView } from "../ChatSharedSection";
import { canAddAgain, levelsOf, memberAccountLine } from "../member-accounts";

type Member = z.infer<typeof MemberSchema>;
type Permission = z.infer<typeof PermissionSchema>;
/** `groupSize` stops counting here; the server answers 501 for "more than 500". */
const GROUP_COUNT_LIMIT = 500;
/** The longest member search the server takes. */
const SEARCH_MAX = 100;

const LEVELS = ["all", "mentions", "none"] as const;
const LEVEL_ICONS = { all: "bell", mentions: "at", none: "bell-off" } as const;
const DURATIONS = ["1h", "8h", "1w", "forever"] as const;
/** The value of a mute that already runs until a time of its own, beside the four durations. */
const RUNNING = "running";

/**
 * What notifies the reader in this chat: three cards that say what each does and, for "Off", how long it lasts. A
 * choice saves at once, so "Done" only closes. A mute that runs keeps its end until another duration is chosen. A
 * failed save keeps the choice, says why or what still applies, and tries again from the foot.
 */
function NotificationsDialogV2(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  settings: ChatNotificationSettingsProps;
  choice: ReturnType<typeof createNotificationChoice>;
}): JSX.Element {
  const choice = props.choice;
  const t = choice.t;
  const words = { "1h": () => t().muteFor1h, "8h": () => t().muteFor8h, "1w": () => t().muteFor1w, forever: () => t().muteForever };
  const durations = () => {
    const time = choice.chosenFor() === null ? choice.mutedTime() : null;
    return [
      ...(time ? [{ value: RUNNING, label: t().muteRunning({ time }) }] : []),
      ...DURATIONS.map((value) => ({ value, label: words[value]() })),
    ];
  };
  const status = () => {
    const failed = choice.failed();
    if (failed)
      return (
        <Inline>
          <Text tone="bad">{choice.failureText()}</Text>
          <Button variant="text" onClick={() => choice.save(failed)}>
            {t().retry}
          </Button>
        </Inline>
      );
    // when the mute ends, as the server saved it
    if (choice.pending() === null && props.settings.notifications.level === "none")
      return <Text type="meta">{choice.untilSentence()}</Text>;
    return undefined;
  };
  return (
    <Dialog
      title={t().notificationsLabel}
      meta={t().notificationsOnlyYou({ title: props.title })}
      wide
      open={props.open}
      onOpenChange={props.onOpenChange}
      status={status()}
      foot={
        <Button variant="primary" onClick={() => props.onOpenChange(false)}>
          {t().notificationsDone}
        </Button>
      }
    >
      <Choice
        name="chat-notifications"
        label={t().notificationsQuestion}
        cards
        value={choice.chosen()}
        options={LEVELS.map((level) => ({
          value: level,
          label:
            props.settings.notifications.defaultLevel === level
              ? `${choice.label(level)} · ${t().notificationsDefault}`
              : choice.label(level),
          meta: choice.description(level),
          mark: { icon: LEVEL_ICONS[level] },
        }))}
        onChange={(value) => {
          const level = LEVELS.find((entry) => entry === value);
          if (level) choice.choose(level);
        }}
      />
      <Field.Swap
        shown={choice.chosen() === "none" ? "off" : "on"}
        versions={{
          off: (
            <Field label={t().muteForLabel}>
              <Select
                value={choice.chosenFor() ?? RUNNING}
                options={durations()}
                onChange={(value) => {
                  const duration = DURATIONS.find((entry) => entry === value);
                  if (duration) choice.chooseDuration(duration);
                }}
              />
            </Field>
          ),
          on: (
            <>
              <Text weight="strong">{t().quietHoursTitle}</Text>
              <Text muted>{t().quietHoursLead}</Text>
              <Inline>
                <Button variant="text" icon="settings" href={NOTIFICATION_SETTINGS_HREF} flush>
                  {t().notificationsSettingsLink}
                </Button>
              </Inline>
            </>
          ),
        }}
      />
    </Dialog>
  );
}

/**
 * The chat's level of notifications on v2: what applies now, the dialog that changes it, and where Cloud keeps browser,
 * email and quiet hours. A save that failed says so here too, so it is not lost with the closed dialog, and a browser
 * that blocks notifications says so.
 */
function NotificationsV2(props: ChatNotificationSettingsProps & { title: string }): JSX.Element {
  const choice = createNotificationChoice(props);
  const t = choice.t;
  const [open, setOpen] = createSignal(false);
  // one object while the words stay, so a save keeps the button and the focus that returns to it
  const change = {
    get label() {
      return t().notificationsChange;
    },
    onClick: () => setOpen(true),
  };
  const level = () => props.notifications.level;
  return (
    <Section
      title={t().notificationsLabel}
      actions={[{ label: t().notificationsSettingsLink, icon: "settings", href: NOTIFICATION_SETTINGS_HREF }]}
    >
      <List label={t().notificationsLabel}>
        <Row
          icon={LEVEL_ICONS[level()]}
          lines={[
            props.notifications.defaultLevel === level() ? `${choice.label(level())} · ${t().notificationsDefault}` : choice.label(level()),
            level() === "none" ? choice.untilSentence() : choice.description(level()),
          ]}
          action={change}
        />
      </List>
      <Show when={!open() && choice.failed()}>
        {(input) => (
          <Notice tone="bad" actions={[{ label: t().retry, onClick: () => choice.save(input()) }]}>
            {choice.failureText()}
          </Notice>
        )}
      </Show>
      <Show when={!choice.failed() && choice.blocked()}>
        <Notice tone="warn" icon="bell-off">
          {t().notificationsBlocked}
        </Notice>
      </Show>
      <Show when={props.notifications.following?.first ? props.notifications.following : null}>
        {(following) => <Text type="meta">{t().followingSummary({ name: following().first!.name, more: following().count - 1 })}</Text>}
      </Show>
      <NotificationsDialogV2 open={open()} onOpenChange={setOpen} title={props.title} settings={props} choice={choice} />
    </Section>
  );
}

/** One shared item: its symbol, title and who shared it when; it jumps to its message. */
function SharedRowV2(props: { item: SharedItem; meta: string; cards: ChatSharedSectionProps["cards"]; onJump: () => void }): JSX.Element {
  const row = sharedRowView(props);
  return (
    <Row
      icon={row.icon().replace(/^ti ti-/, "")}
      lines={[
        row.title() || " ",
        row.unavailable()
          ? `${row.t().noAccess} · ${props.meta}`
          : row.view()?.status
            ? `${row.view()?.status} · ${props.meta}`
            : props.meta,
      ]}
      onOpen={props.onJump}
    />
  );
}

/**
 * What the chat shared on v2: the kind and, in a chat with threads, the thread as two choices, then the items newest
 * first, each jumping to its message. A failed read says so with "Try again"; more come a page at a time.
 */
function SharedV2(props: ChatSharedSectionProps): JSX.Element {
  const shared = createSharedList(props);
  const t = shared.t;
  return (
    <Section
      title={t().shared}
      more={
        shared.cursor() && !shared.incomplete()
          ? {
              label: t().showMoreShared,
              icon: "dots",
              disabled: shared.status() !== "ready" || shared.loadingMore(),
              onClick: () => shared.more(),
            }
          : undefined
      }
    >
      {/* k2b-ui gap (owner Z2): a v2 `Select` used only in this lazy page still moves its listbox behaviour through the `@k2b/ui/v2` barrel into the chunk every Chat page loads (+47 KB over Chat's v2 budget). The choice is a menu with a tick (menu behaviour is loaded already) until the barrel splits. */}
      <Bar
        start={
          <Inline>
            <Menu
              label={t().sharedKinds}
              items={[
                {
                  title: t().sharedKinds,
                  choice: shared.kind(),
                  onChoose: (value: string) => {
                    const chosen = SHARED_KINDS.find((entry) => entry.kind === value);
                    if (chosen) shared.setKind(chosen.kind);
                  },
                  items: SHARED_KINDS.map((entry) => ({ label: t()[entry.label], value: entry.kind })),
                },
              ]}
            >
              {t()[SHARED_KINDS.find((entry) => entry.kind === shared.kind())?.label ?? "sharedAll"]}
            </Menu>
            <Show when={(props.threads?.items.length ?? 0) > 0}>
              <Menu
                label={t().sharedThread}
                items={[
                  {
                    title: t().sharedThread,
                    choice: shared.thread(),
                    onChoose: (value: string) => shared.setThread(value || "all"),
                    items: shared.threadOptions().map((option) => ({ label: option.label, value: option.value })),
                  },
                ]}
              >
                {shared.threadOptions().find((option) => option.value === shared.thread())?.label ?? t().wholeChat}
              </Menu>
            </Show>
          </Inline>
        }
      />
      <Show when={shared.incomplete() && shared.status() === "ready"}>
        <Notice tone="warn" actions={[{ label: t().retry, onClick: () => shared.refresh() }]}>
          {t().discussionsIncomplete}
        </Notice>
      </Show>
      <Show when={shared.status() === "failed"}>
        <Failed illustration={<Illustration name="error" />} text={t().sharedFailed} onRetry={() => shared.refresh()} />
      </Show>
      <Show when={shared.status() === "loading"}>
        <Loading rows={3} lines={2} />
      </Show>
      <Show when={shared.status() === "ready" && shared.items().length === 0 && !shared.incomplete()}>
        <Empty
          illustration={<Illustration name={shared.kind() === "all" && shared.thread() === "all" ? "folder" : "filter"} />}
          text={shared.kind() === "all" && shared.thread() === "all" ? t().nothingSharedText : t().nothingForFilterText}
        />
      </Show>
      <Show when={shared.status() !== "loading" && shared.items().length > 0}>
        {/* k2b-ui gap (DP Tiles media): images show as rows with a symbol until tiles can show a picture. */}
        <List label={t().shared}>
          <For each={shared.items()}>
            {(item) => <SharedRowV2 item={item} meta={shared.meta(item)} cards={props.cards} onJump={() => props.onJump(item)} />}
          </For>
        </List>
      </Show>
    </Section>
  );
}

/**
 * The chat's info on v2, beside the history or as its own page on a phone: what the chat is for, the reader's
 * notifications, the members (searchable, a page at a time; managers change levels and remove behind each row's "…"),
 * and what the chat shared. The chat's own deeds stand in the info's head.
 */
export default function ChatInfoV2(props: ChatInfoPanelProps): JSX.Element {
  const members = createMemberList(props);
  let searchField: HTMLElement | undefined;
  // One deed object for the head's life: a live update (a rename) keeps its button, and so the focus on it.
  const addPeople = {
    get label() {
      return t().addPeople;
    },
    icon: "user-plus",
    onClick: () => props.onAddPeople?.(),
  };
  const t = members.t;
  const locale = useLocale();
  const permissionLabel = (permission: Permission) =>
    permission === "read" ? t().permissionRead : permission === "write" ? t().permissionWrite : t().permissionManage;
  const markers = (member: Member) =>
    [
      member.principal.type === "user" && member.principal.userId === props.viewerId ? t().ownMember : null,
      member.guest ? t().guestMember : null,
      member.deactivated ? t().deactivatedMember : null,
      member.groupSize === null
        ? null
        : member.groupSize > GROUP_COUNT_LIMIT
          ? t().largeGroup
          : t().groupPeople({ count: member.groupSize }),
      memberAccountLine(member, t(), locale()) || null,
      // A code account acts with the authority of the code that runs it, as v1 says under its name.
      member.serviceAccountOwner === "code" ? t().codeAuthority : null,
      // a paused account can do nothing now
      member.atRest ? null : permissionLabel(member.permission),
    ].filter((marker) => marker !== null);
  /** The button goes once the account has access again, so the focus moves on to the menu of the same row. */
  const addAgain = async (member: Member, button: HTMLElement) => {
    const row = button.closest('[data-k2-part="Row"]');
    await members.addAgain(member);
    if (document.activeElement === document.body || document.activeElement === button)
      row?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
  };
  const memberMenu = (member: Member): readonly MenuEntry[] => {
    if (!members.manager()) return [];
    const own = member.principal.type === "user" && member.principal.userId === props.viewerId;
    const locked = member.principal.type !== "group" && !member.deactivated && members.managers() === 1 && isManagerEntry(member);
    const levels = levelsOf(member);
    return [
      ...(levels.length
        ? [
            {
              title: t().permissionFor({ name: member.displayName }),
              choice: member.permission,
              onChoose: (value: string) => {
                const level = levels.find((entry) => entry === value);
                if (level) void members.changePermission(member, level);
              },
              items: levels.map((level) => ({
                label: permissionLabel(level),
                value: level,
                disabled: members.changing() || (locked && level !== "admin"),
                meta: locked && level !== "admin" ? t().lastManager : undefined,
              })),
            } satisfies MenuEntry,
          ]
        : []),
      ...(own
        ? []
        : [
            {
              label: t().removeName({ name: member.displayName }),
              icon: "user-minus",
              danger: true,
              disabled: members.changing() || locked,
              meta: locked ? t().lastManager : undefined,
              onClick: () => void members.remove(member),
            } satisfies MenuEntry,
          ]),
    ];
  };
  return (
    <>
      <Show
        when={!members.system()}
        fallback={
          <Band label={t().membersTitle}>
            <Text>
              {t().systemMembers}. {t().systemAccessHint}
            </Text>
          </Band>
        }
      >
        <Band label={t().purpose}>
          <Text type="meta">{t().purpose}</Text>
          <Text>{props.conversation.purpose || t().noPurpose}</Text>
        </Band>
      </Show>
      <Show when={props.notificationProps}>
        {(notifications) => <NotificationsV2 {...notifications()} title={props.conversation.title} />}
      </Show>
      <Show when={!members.system()}>
        <Section
          title={t().membersTitle}
          count={props.conversation.memberCount}
          actions={members.manager() ? [addPeople] : undefined}
          more={
            members.cursor() && !members.moreFailed()
              ? {
                  label: t().showMoreMembers,
                  icon: "dots",
                  disabled: members.status() !== "ready" || members.loadingMore(),
                  onClick: () => void members.more(),
                }
              : undefined
          }
        >
          <Input
            type="search"
            maxLength={SEARCH_MAX}
            icon="search"
            label={t().searchMembers}
            placeholder={t().searchMembers}
            value={members.input()}
            onInput={members.setInput}
            ref={(field) => (searchField = field)}
          />
          <Show when={members.status() === "error"}>
            <Failed illustration={<Illustration name="error" />} text={t().membersFailed} onRetry={() => void members.load()} />
          </Show>
          <Show when={members.status() === "loading" && members.rows.length === 0}>
            <Loading rows={4} lines={2} />
          </Show>
          <Show when={members.status() === "ready" && members.rows.length === 0 && members.query()}>
            <Empty
              illustration={<Illustration name="search" />}
              text={t().noMatches({ q: members.query() })}
              inlineAction={{
                label: t().clearSearch,
                onClick: () => {
                  members.setInput("");
                  searchField?.focus();
                },
              }}
            />
          </Show>
          <List label={t().membersTitle}>
            <For each={members.rows}>
              {(member) => {
                const titleId = createUniqueId();
                return (
                  <Row
                    // A group shows its sign; a person or an account its picture (initials while it loads or has none).
                    icon={member.principal.type === "group" ? "users-group" : undefined}
                    avatar={
                      member.principal.type === "group"
                        ? undefined
                        : {
                            name: member.displayName,
                            image: cloudAvatarImage({
                              kind: member.principal.type === "service_account" ? "service_account" : "user",
                              userId: member.principal.type === "user" ? member.principal.userId : undefined,
                              avatarHash: member.avatarHash,
                            }),
                          }
                    }
                    titleId={titleId}
                    lines={[member.displayName, markers(member).join(" · ")]}
                    end={
                      <>
                        <Show when={members.manager() && canAddAgain(member)}>
                          <Button
                            variant="text"
                            about={titleId}
                            disabled={members.changing()}
                            onClick={(event) => void addAgain(member, event.currentTarget)}
                          >
                            {t().addAgain}
                          </Button>
                        </Show>
                        <Show when={memberMenu(member).length > 0}>
                          <Menu label={t().permissionFor({ name: member.displayName })} items={memberMenu(member)} />
                        </Show>
                      </>
                    }
                  />
                );
              }}
            </For>
          </List>
          <Show when={members.moreFailed()}>
            <Notice tone="bad" actions={[{ label: t().retry, onClick: () => void members.more() }]}>
              {t().membersFailed}
            </Notice>
          </Show>
        </Section>
      </Show>
      <Show when={props.sharedProps}>{(shared) => <SharedV2 {...shared()} />}</Show>
    </>
  );
}
