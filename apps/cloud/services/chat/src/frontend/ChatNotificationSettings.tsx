import type { DateContext } from "@k2b/stdlib";
import { Button, ButtonLink, ChoiceChips, ChoiceList, InlineGuidance, Section, useLocale } from "@k2b/ui";
import { createEffect, createSignal, type JSX, onMount, Show } from "solid-js";
import type { z } from "zod";
import type { NotificationsSchema, NotificationUpdateSchema } from "../service/contracts";
import { type Conversation, useChatMessages } from "./chat-dialog";
import { untilLabel } from "./chat-format";
import { ChatRequestError } from "./chat-store";

type Notifications = z.infer<typeof NotificationsSchema>;
type Level = Notifications["level"];
type Update = z.infer<typeof NotificationUpdateSchema>;
type MuteFor = Extract<Update, { level: "none" }>["for"];

/** Where Cloud keeps browser, email, and quiet hours for every app. */
export const NOTIFICATION_SETTINGS_HREF = "/me/notifications";

/**
 * The chat's notification level in its Info: three levels with the derived default marked, a duration for "Off", and
 * where browser, email, and quiet hours live. A choice saves at once; a failed save returns to the saved level and says
 * so in a fixed place below, with a retry, so nothing moves.
 */
export type ChatNotificationSettingsProps = {
  conversation: Pick<Conversation, "kind" | "channel">;
  notifications: Notifications;
  dateConfig: DateContext;
  now: () => Date;
  save: (input: Update) => Promise<unknown>;
};

/** The level's state: what shows while a save runs, the duration of "Off", a failed save with its retry, and the words. */
export function createNotificationChoice(props: ChatNotificationSettingsProps) {
  const t = useChatMessages();
  const locale = useLocale();
  const [pending, setPending] = createSignal<Level | null>(null);
  // the save that failed, with what applied when it was sent
  const [failedSave, setFailedSave] = createSignal<{ input: Update; before: Notifications } | null>(null);
  const failed = () => failedSave()?.input ?? null;
  const [failure, setFailure] = createSignal<unknown>();
  const [muteFor, setMuteFor] = createSignal<MuteFor | null>(
    props.notifications.level === "none" && !props.notifications.until ? "forever" : null,
  );
  const [blocked, setBlocked] = createSignal(false);
  const kind = () => (props.conversation.kind === "system" ? "system" : props.conversation.channel ? "channel" : "chat");
  const label = (level: Level) =>
    level === "all" ? t().notificationsAll : level === "mentions" ? t().notificationsMentions : t().notificationsNone;
  const value = () => pending() ?? props.notifications.level;

  onMount(() => {
    // Only this device can say whether its browser blocks notifications.
    void import("@k2b/cloud/browser/notifications")
      .then(({ browserNotificationClient }) => browserNotificationClient.state())
      .then((state) => setBlocked(state.supported && state.permission === "denied"))
      .catch(() => {});
  });

  // A save whose answer got lost can still have worked. Chat then tells what applies now, before or after the save fails,
  // and the save counts as one that worked.
  const applies = ({ input, before }: { input: Update; before: Notifications }) => {
    const { choice, until } = props.notifications;
    if (choice === before.choice && until === before.until) return false;
    if (input.level === "default") return choice === null;
    return choice === input.level && (input.level !== "none" || (until === null) === (input.for === "forever"));
  };
  createEffect(() => {
    const save = failedSave();
    if (!save || !applies(save)) return;
    if (save.input.level === "none") setMuteFor(save.input.for);
    setFailedSave(null);
  });
  // Saves run one after another, and the last choice wins: a choice made while one saves waits for it, and only the
  // last one's outcome shows.
  let queue = Promise.resolve();
  let latest = 0;
  const save = (input: Update, revertMuteFor?: MuteFor | null) => {
    const mine = ++latest;
    setPending(input.level === "default" ? props.notifications.defaultLevel : input.level);
    setFailedSave(null);
    queue = queue.then(async () => {
      const before = { ...props.notifications };
      try {
        await props.save(input);
      } catch (error) {
        if (mine === latest) {
          setFailure(error);
          setFailedSave({ input, before });
          // The duration returns with the level, so the chips agree with what still applies.
          if (revertMuteFor !== undefined) setMuteFor(revertMuteFor);
        }
      } finally {
        if (mine === latest) setPending(null);
      }
    });
  };
  // A dialog keeps what the person chose when its save fails; a panel goes back to what still applies (`value`).
  const chosen = (): Level => {
    const input = failed();
    if (!input) return value();
    return input.level === "default" ? props.notifications.defaultLevel : input.level;
  };
  /** The duration chosen, or `null` for a mute that already runs until its own time. */
  const chosenFor = (): MuteFor | null => {
    const input = failed();
    return input?.level === "none" ? input.for : muteFor();
  };
  /** When the mute that applies now ends, such as "19:30"; `null` when it has no end or nothing is muted. */
  const mutedTime = () => {
    const until = props.notifications.until;
    return until ? untilLabel(until, props.now(), { ...props.dateConfig, locale: locale() }) : null;
  };
  // After a failed save every choice is sent, also the one that applied before: a lost answer may have changed it.
  const choose = (level: Level) => {
    if (level === value() && !failed()) return;
    if (level === "none") {
      const duration = muteFor() ?? "8h";
      setMuteFor(duration);
      save({ level: "none", for: duration });
      return;
    }
    // The marked default follows the chat, so choosing it gives the choice back to the chat's rule.
    save(level === props.notifications.defaultLevel ? { level: "default" } : { level });
  };
  const chooseDuration = (duration: MuteFor) => {
    const previous = muteFor();
    if (duration === previous && !failed()) return;
    setMuteFor(duration);
    save({ level: "none", for: duration }, previous);
  };
  const description = (level: Level) =>
    level === "all"
      ? kind() === "channel"
        ? t().notificationsAllChannel
        : kind() === "system"
          ? t().notificationsAllSystem
          : t().notificationsAllChat
      : level === "mentions"
        ? kind() === "system"
          ? t().notificationsMentionsSystem
          : t().notificationsMentionsChat
        : t().notificationsNoneDescription;
  const untilSentence = () => {
    const time = mutedTime();
    return time ? t().mutedUntil({ time, level: label(props.notifications.defaultLevel) }) : t().mutedForever;
  };
  /** Why the last save failed, as far as it is known: Chat's reason, what still applies, or that Chat gave no answer. */
  const failureText = () => {
    const error = failure();
    if (!(error instanceof ChatRequestError) || error.unanswered) return t().notificationsUnclear;
    return error.status < 500
      ? t().notificationsRefused({ reason: error.message })
      : t().notificationsNotSaved({ level: label(props.notifications.level) });
  };
  return {
    t,
    failureText,
    value,
    chosen,
    chosenFor,
    pending,
    failed,
    blocked,
    muteFor,
    choose,
    chooseDuration,
    save,
    label,
    description,
    mutedTime,
    untilSentence,
  };
}

export default function ChatNotificationSettings(props: ChatNotificationSettingsProps): JSX.Element {
  const { t, failureText, value, pending, failed, blocked, muteFor, choose, chooseDuration, save, label, description, untilSentence } =
    createNotificationChoice(props);
  return (
    <Section title={t().notificationsLabel}>
      <div class="chat-notifications">
        <ChoiceList
          aria-label={t().notificationsLabel}
          value={value}
          busy={pending() !== null}
          busyLabel={t().notificationsSaving}
          onValueChange={choose}
          options={(["all", "mentions", "none"] as const).map((level) => ({
            value: level,
            label: label(level),
            description: description(level),
            ...(props.notifications.defaultLevel === level ? { marker: t().notificationsDefault } : {}),
          }))}
          details={
            value() === "none" ? (
              <div class="chat-notifications__mute">
                <ChoiceChips
                  aria-label={t().muteForLabel}
                  value={muteFor}
                  onValueChange={chooseDuration}
                  options={[
                    { value: "1h", label: t().muteFor1h },
                    { value: "8h", label: t().muteFor8h },
                    { value: "1w", label: t().muteFor1w },
                    { value: "forever", label: t().muteForever },
                  ]}
                />
                <Show when={pending() === null && props.notifications.level === "none"}>
                  <p class="chat-notifications__note">{untilSentence()}</p>
                </Show>
              </div>
            ) : undefined
          }
        />
        {/* One fixed place for what went wrong or what this device blocks, so a message coming or going moves nothing. */}
        <div class="chat-notifications__status">
          <Show
            when={failed()}
            fallback={
              <Show when={blocked()}>
                <InlineGuidance tone="warning" icon="ti ti-bell-off">
                  {t().notificationsBlocked}
                </InlineGuidance>
              </Show>
            }
          >
            {(input) => (
              <InlineGuidance tone="danger" icon="ti ti-alert-circle" role="alert">
                {failureText()}{" "}
                <Button variant="text" size="xs" onClick={() => save(input())}>
                  {t().retry}
                </Button>
              </InlineGuidance>
            )}
          </Show>
        </div>
        {/* The shared inline pattern keeps the icon on the first text line and the link on the text's own line height. */}
        <InlineGuidance icon="ti ti-settings">
          {t().notificationsSettingsLead}{" "}
          <ButtonLink href={NOTIFICATION_SETTINGS_HREF} variant="text" size="xs">
            {t().notificationsSettingsLink}
          </ButtonLink>
        </InlineGuidance>
        <Show when={props.notifications.following?.first ? props.notifications.following : null}>
          {(following) => (
            <div class="chat-notifications__following">
              <h4 class="chat-notifications__subtitle">{t().followOn}</h4>
              <InlineGuidance icon="ti ti-bell-ringing">
                {t().followingSummary({ name: following().first!.name, more: following().count - 1 })}
              </InlineGuidance>
            </div>
          )}
        </Show>
      </div>
    </Section>
  );
}

/**
 * "You follow" in an item discussion's head: writing there follows it, and a press ends or resumes following. The
 * button keeps its place and size while it saves; a failure leaves the state as it was and says so.
 */
export { FollowToggle } from "./FollowToggle";
