import { importOnDemand } from "@k2b/cloud/browser/reload";
import type { DateContext } from "@k2b/stdlib";
import { copyToClipboard } from "@k2b/stdlib/browser";
import { announce, type DropdownAction, type DropdownItem, toast, useLocale } from "@k2b/ui";
import { type MenuChoiceItem, type MenuEntry, type MenuItem, menuPanel, phoneQuery } from "@k2b/ui/v2";
import { createComponent, createMemo, createSignal, onCleanup } from "solid-js";
import type { ConversationContentSummary } from "../../../service/conversation-summary";
import type { MailboxController } from "../../mail-workspace";
import { useMailCloudId } from "../mail-cloud-id";
import { createMailConversationLinks } from "../mail-conversation-links";
import { type MailRespondIntent, mailConversationMenuItems } from "../mail-conversation-menu";
import { createMailConversationState } from "../mail-conversation-state";
import { mailConversationUiMessages } from "../mail-conversation-ui-messages";
import { createRetryToasts } from "../mail-feedback";
import { mailReaderMessages } from "../mail-reader-messages";
import { createMailSummaryGenerate } from "../mail-summary-generate";
import { mailSummaryMessages } from "../mail-summary-messages";
import { captureMailWorkspaceRefreshError } from "../mail-workspace-refresh";
import type { MailSummaryTarget } from "./MailSummaryDialogV2";
import { MailV2TimePicker } from "./MailV2TimePicker";
import { copyMailAsText } from "./mail-copy-text-action";
import { mailV2LaterTimes, mailV2LaterValue, mailV2TimeZone } from "./mail-v2-later";
import { mailV2RareAsSubmenus, mailV2SectionEntries } from "./mail-v2-menu";
import { mailV2Messages } from "./mail-v2-messages";

/**
 * The menus of the open conversation in Mail's v2: "Later" and "…" of the reader's head. They are v1's menus,
 * built by the same shared parts (`mailConversationMenuItems`, the conversation's state and links) with the same
 * controller actions, so both readers offer the same. Answers (reply, reply all, forward) belong to the reply and join
 * when it is rebuilt on v2; printing joins with a v2 print view.
 */
export function createMailV2ReaderMenus(props: {
  controller: () => MailboxController;
  dateConfig: DateContext;
  /** The open conversation's reply: Reply, Reply all and Forward of "…" answer in it. */
  reply?: () => { respond: (intent: MailRespondIntent) => void; canReplyAll: () => boolean } | null;
  /**
   * What the head shows as facts on a wide screen and drops on the phone (Zuständig, Verknüpft): on the phone "…"
   * opens with them, each as the deed it is there.
   */
  phoneFacts?: () => MenuEntry[];
  /** Whether the reader's foot stands with Archive and Later (the phone, a resting reply); without it they are in "…". */
  footDeeds?: () => boolean;
}) {
  const locale = useLocale();
  const t = createMemo(() => mailConversationUiMessages.resolve([locale()]).t);
  const readerText = createMemo(() => mailReaderMessages.resolve([locale()]).t);
  const v2Text = createMemo(() => mailV2Messages.resolve([locale()]).t);
  const summaryText = createMemo(() => mailSummaryMessages.resolve([locale()]).t);
  const c = () => props.controller();
  const data = () => c().data;
  const cloudId = useMailCloudId();
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });

  // The summary's "Bearbeiten" and the entry of "…" open its dialog (`MailSummaryDialogV2`), which saves it.
  const [summaryTarget, setSummaryTarget] = createSignal<MailSummaryTarget | null>(null);
  const editSummary = () => {
    // open or opening: a second press does nothing
    if (summaryTarget()) return;
    const conversationId = data().selectedConversationId;
    const summary = data().conversationSummary;
    if (conversationId && summary)
      setSummaryTarget({ mailboxId: data().mailbox.id, conversationId, text: summary.summary, revision: summary.summaryRevision });
  };
  const retryToasts = createRetryToasts();
  /** The summary is stored; only the view can still fail to show it, so Retry repeats the update and not the save. */
  const showSavedSummary = async (target: MailSummaryTarget, saved: ConversationContentSummary): Promise<void> => {
    if (target.mailboxId !== data().mailbox.id) return;
    const apply = c().applySavedConversationSummary;
    const failed = await captureMailWorkspaceRefreshError(() => apply(target.conversationId, saved));
    if (!failed) return announce(t().summarySaved);
    retryToasts(failed.message, {
      title: t().summaryRefreshFailed,
      retryLabel: t().retry,
      retry: () => showSavedSummary(target, saved),
    });
  };

  // "Mit KI zusammenfassen" and the summary's own requests ask through v1's request, with its Retry.
  const summaryGenerate = createMailSummaryGenerate({
    mailboxId: () => data().mailbox.id,
    conversationId: () => data().selectedConversationId,
    summary: () => data().conversationSummary,
    onSaved: () => c().applySavedConversationSummary,
  });

  const conversationState = createMailConversationState({
    mailboxId: () => data().mailbox.id,
    conversationId: () => data().selectedConversationId,
    collaboration: () => (c().hasSelection() ? data().collaborationState : null),
    reminder: () => data().reminder,
    assignableUsers: () => data().assignableUsers,
    onCollaborationChange: (state) => c().applyCollaborationState(state),
    onReconcile: () => c().reconcileWorkspace(),
  });
  /** The conversation "Link existing" was asked for, while its dialog is open. */
  const [linkTarget, setLinkTarget] = createSignal<{ mailboxId: string; conversationId: string } | null>(null);
  const links = createMailConversationLinks({
    mailboxId: () => data().mailbox.id,
    conversationId: () => data().selectedConversationId,
    requestUrl: () => c().requestPath(),
    subject: () => data().selectedSubject,
    enabled: () => !c().assignedOnly(),
    canWrite: () => c().canWrite(),
    onLinkExisting: () => {
      if (linkTarget()) return;
      const conversationId = data().selectedConversationId;
      if (conversationId) setLinkTarget({ mailboxId: data().mailbox.id, conversationId });
    },
  });

  const snoozedUntil = () => conversationState.state()?.snoozedUntil ?? null;
  const workStatus = () => c().selectedWorkStatus();
  const collaboration = () => (c().hasSelection() ? data().collaborationState : null);

  /**
   * A submenu of times for "Später anzeigen" and "Erinnere mich": the offered times, then "Datum und Uhrzeit …" with
   * the calendar to the side (on the phone the sheet's next step). The entries read it when the submenu opens, so the
   * times are those of that moment (a menu opened after 17:00 no longer offers today). A time that has passed since is
   * not sent, and one picked after another conversation opened is dropped: it was offered for the one before.
   */
  /** Where the calendar starts without a time set: tomorrow's 8:00, an offered time every day has. */
  const suggestedStart = (times: ReturnType<typeof mailV2LaterTimes>) => {
    const tomorrow = times.find((time) => time.kind === "tomorrow")?.at;
    return tomorrow ? { suggested: tomorrow } : {};
  };
  const timeItems = (label: string, current: string | null, choose: (at: string) => void): MenuEntry[] => {
    const conversationId = data().selectedConversationId;
    const pick = (at: string) => {
      if (disposed || conversationId !== data().selectedConversationId) return;
      if (Date.parse(at) <= Date.now()) return void toast.error(v2Text().laterPast, { title: v2Text().laterNotApplied });
      choose(at);
    };
    const times = mailV2LaterTimes(props.dateConfig, v2Text(), Date.now());
    // the offered times as options; without a time set each is a deed of its own
    const options = times.map((time): MenuChoiceItem => ({ label: time.label, ...(time.meta ? { meta: time.meta } : {}), value: time.at }));
    const offered = times.map((time, index): MenuItem => ({ ...options[index]!, onClick: () => pick(time.at) }));
    // With a time set, the offered times are one choice: the one that is set carries the tick, another replaces it
    // and closes the menu, the ticked one only closes it.
    const set = current && Date.parse(current) > Date.now() ? Date.parse(current) : null;
    const chosen = set === null ? undefined : options.find((time) => time.value && Date.parse(time.value) === set)?.value;
    return [
      ...(set === null ? offered : [{ title: "", items: options, choice: chosen ?? "", onChoose: (at: string) => pick(at) }]),
      "separator",
      {
        label: v2Text().laterPick,
        panel: menuPanel((close) =>
          createComponent(MailV2TimePicker, {
            label,
            timeZone: mailV2TimeZone(props.dateConfig),
            current,
            // without a time set, the calendar starts at tomorrow's 8:00, the offered time every day has
            ...suggestedStart(times),
            pastError: v2Text().laterPast,
            onPick: (at) => {
              close();
              pick(at);
            },
          }),
        ),
      },
    ];
  };
  /** A time that is set and still ahead, as the entry that changes it shows it. */
  const setValue = (at: string | null) => (at && Date.parse(at) > Date.now() ? { current: mailV2LaterValue(at, props.dateConfig) } : {});
  const showLaterItem = (disabled: boolean): MenuItem => ({
    label: v2Text().showLater,
    icon: "clock",
    ...(disabled ? { disabled } : {}),
    ...setValue(snoozedUntil()),
    get items() {
      return timeItems(readerText().laterField, snoozedUntil(), (at) => conversationState.snooze(at));
    },
  });

  // "Later" as in v1's reader: the conversation comes back at a time for everyone; the reminder reaches only you.
  const laterItems = (): MenuEntry[] => {
    const until = snoozedUntil() && Date.parse(snoozedUntil()!) > Date.now() ? snoozedUntil() : null;
    return [
      ...(c().canWrite() && collaboration()
        ? [
            showLaterItem(workStatus() === "done"),
            ...(until ? [{ label: readerText().showNow, icon: "clock-off", onClick: () => conversationState.snooze(null) }] : []),
            "separator" as const,
          ]
        : []),
      // the reminder reaches only this person, so its entries stand under a heading that says so
      {
        title: readerText().reminderOnlyForYou,
        items: [
          {
            label: conversationState.reminderDueAt() ? v2Text().changeReminder : v2Text().remindMe,
            icon: "bell",
            ...setValue(conversationState.reminderDueAt()),
            get items() {
              return timeItems(readerText().reminderField, conversationState.reminderDueAt(), (at) => conversationState.setReminder(at));
            },
          },
          ...(conversationState.reminderDueAt()
            ? [{ label: readerText().removeReminder, icon: "bell-off", onClick: () => conversationState.setReminder(null) }]
            : []),
        ],
      },
    ];
  };

  /** Marks "Später anzeigen" in v1's builder of "…", so `more` puts the entry with its times in its place. */
  const showLaterMark = () => undefined;

  const linkItems = (): DropdownAction[] =>
    links.canLink()
      ? [
          { label: readerText().createTask, icon: "ti ti-checkbox", action: () => void links.create("task") },
          { label: readerText().createEvent, icon: "ti ti-calendar-event", action: () => void links.create("event") },
          { label: readerText().linkExisting, icon: "ti ti-link-plus", action: () => void links.linkExisting() },
          ...links.items().map((item) => ({
            label: readerText().unlinkNamed({ name: item.title }),
            icon: "ti ti-unlink",
            action: () => void links.unlink(item.id),
          })),
        ]
      : [];
  const keepItem = (): DropdownAction[] => {
    const keep = data().keep;
    const pending = c().structurePending();
    // Only a Cloud administrator can stop keeping; everyone else sees no dead action.
    if (keep)
      return keep.canLift
        ? [{ label: t().stopKeeping, icon: "ti ti-lock-open", disabled: pending, action: () => void c().setConversationKept(false) }]
        : [];
    return c().canWrite()
      ? [{ label: t().keep, icon: "ti ti-lock", disabled: pending, action: () => void c().setConversationKept(true) }]
      : [];
  };
  const showActivity = async () =>
    void (await importOnDemand(() => import("../MailActivityDialog")))?.openMailActivityDialog({
      activity: c().conversationActivity(),
      unavailable: Boolean(data().detailErrors?.activity),
      onRetry: () => void c().reconcileWorkspace(),
      dateConfig: props.dateConfig,
      locale: locale(),
    });
  const copy = (value: string) => {
    void copyToClipboard(value).then(
      () => toast.success(v2Text().copied),
      () => toast.error(v2Text().copyTextFailed, { title: v2Text().notCopied }),
    );
  };
  const copyActions = (): DropdownAction[] => {
    const message = latest();
    const conversation = data().selectedConversationId;
    const reference = data().selectedReference;
    const mailbox = data().mailbox.id;
    return [
      ...(conversation
        ? [
            {
              label: v2Text().copyLink,
              icon: "ti ti-link",
              action: () => {
                const url = new URL(`/app/mail/${encodeURIComponent(mailbox)}`, location.origin);
                url.searchParams.set("conversation", conversation);
                copy(url.href);
              },
            },
          ]
        : []),
      ...(message
        ? [
            {
              label: v2Text().copyMessage,
              icon: "ti ti-copy",
              action: () => copyMailAsText({ messages: async () => [message], text: v2Text(), dateConfig: props.dateConfig }),
            },
          ]
        : []),
      ...(reference ? [{ label: v2Text().copyReference, icon: "ti ti-hash", action: () => copy(reference) }] : []),
      ...cloudId.actions({ conversationId: conversation }),
    ];
  };
  const latest = () => data().detailMessages.at(-1);
  const emlItem = (): DropdownAction[] => {
    const message = latest();
    // the exact source carries the attachments: closed for a message whose links a policy turns off
    return message?.sourceAvailable && !message.security?.linksDisabled
      ? [{ label: t().downloadEml, icon: "ti ti-download", href: `/api/mail/mailboxes/${data().mailbox.id}/messages/${message.id}/source` }]
      : [];
  };
  const canSplit = () => {
    const count = c().selectedListItem()?.messageCount ?? data().detailMessages.length;
    return c().canWrite() && !c().assignedOnly() && (count > 1 || data().detailMessages.length > 1);
  };

  /**
   * "…" holds the rare deeds (design guide): what the head shows as a button (Done, Later, Assign, Archive) stays out of
   * it. Delete is one of the rare ones on every width (cloud-dev/mail-v3-study v3, V4). On the phone the head keeps only
   * Erledigt and "…" at its way back (`Button wideOnly`): Archive and Later stand in the reader's foot there. While the
   * foot gives way (a reply being written), Archive and Later come into "…" too, so each stays reachable once. Asked
   * when the menu opens.
   */
  const phone = () => typeof window !== "undefined" && window.matchMedia(phoneQuery).matches;
  /** On the phone, Archive and Later have no place but "…" while the foot is away. */
  const footAway = () => phone() && !(props.footDeeds?.() ?? false);

  const moreItems = (): DropdownItem[] => {
    const reply = props.reply?.();
    const details: DropdownAction[] = [
      { label: readerText().showActivity, icon: "ti ti-activity", action: () => void showActivity() },
      ...emlItem(),
    ];
    const items = mailConversationMenuItems({
      t: { ...t(), other: v2Text().copyMenu },
      ...(reply ? { respond: { replyAll: reply.canReplyAll(), run: (intent) => reply.respond(intent) } } : {}),
      ...(c().canWrite()
        ? {
            // its times come in `more` below, as the foot's "Später" offers them
            followUp:
              collaboration() && footAway()
                ? [{ label: readerText().showLater, icon: "ti ti-clock", disabled: workStatus() === "done", action: showLaterMark }]
                : [],
            organize: {
              unread: c().selectedUnread(),
              flagged: c().selectedFlagged(),
              spamAction: c().selectedInJunk() ? ("not_spam" as const) : ("junk" as const),
              kept: Boolean(data().keep),
              disabled: c().structureMutationLoading(),
              tagsDisabled: c().structurePending(),
              run: (actionId) => void c().runAction(actionId),
              manageTags: () => {
                const open = c().selectedListItem();
                if (open) void c().manageConversationTags(open);
              },
            },
            conversation: [
              ...details,
              ...(!c().assignedOnly() && links.state() === "error"
                ? [{ label: readerText().linkedRetry, icon: "ti ti-refresh", action: () => void links.retry() }]
                : []),
              ...(data().conversationSummary
                ? [
                    {
                      label: data().conversationSummary?.summary ? t().editSummary : t().createSummary,
                      icon: "ti ti-notes",
                      action: editSummary,
                    },
                  ]
                : []),
              ...(data().conversationSummary?.canGenerate && !data().conversationSummary?.summary
                ? [
                    {
                      label: summaryText().summarizeWithAi,
                      icon: "ti ti-sparkles",
                      disabled: summaryGenerate.generating() || data().conversationSummary?.status === "writing",
                      action: () => summaryGenerate.generate("replace"),
                    },
                  ]
                : []),
              ...(!c().assignedOnly()
                ? [
                    {
                      label: t().mergeWithConversation,
                      icon: "ti ti-git-merge",
                      disabled: c().structurePending(),
                      action: () => void c().mergeSelectedConversation(),
                    },
                  ]
                : []),
              ...(canSplit() && latest()
                ? [
                    {
                      label: v2Text().splitLatest,
                      icon: "ti ti-arrows-split-2",
                      disabled: c().structurePending(),
                      action: () => {
                        const message = latest();
                        if (message) void c().splitMessage(message.id);
                      },
                    },
                  ]
                : []),
              ...keepItem(),
            ],
            link: linkItems(),
          }
        : { conversation: details }),
      other: copyActions(),
    });
    return items;
  };

  return {
    later: laterItems,
    reminder: conversationState.reminderDueAt,
    // its frequent parts side by side (`Menu columns`), each under its heading with its sign; the rare ones (the
    // conversation, links, the rest) open beside it from a short row at its foot, so the menu stays about half a screen
    more: (): MenuEntry[] => {
      const words = t();
      const icons = {
        [words.draftTag]: "pencil",
        [words.respond]: "arrow-back-up",
        [words.followUp]: "list-check",
        [words.mark]: "bookmark",
        [words.organize]: "folders",
        [words.conversationSection]: "messages",
        [words.link]: "link",
        [v2Text().copyMenu]: "copy",
        [words.replyBoxPlace]: "layout-navbar",
      };
      const later = (item: MenuItem): MenuItem => (item.onClick === showLaterMark ? showLaterItem(Boolean(item.disabled)) : item);
      const sections = mailV2SectionEntries(moreItems(), icons).map(
        (entry): MenuEntry =>
          entry === "separator"
            ? entry
            : "title" in entry
              ? entry.choice === undefined
                ? { ...entry, items: entry.items.map(later) }
                : entry
              : later(entry),
      );
      const entries = mailV2RareAsSubmenus(sections, [words.conversationSection, words.link, v2Text().copyMenu], true);
      // on the phone the facts its head drops (Zuständig, Verknüpft) open "…", as the deeds they are
      const facts = phone() ? (props.phoneFacts?.() ?? []) : [];
      return facts.length > 0 ? [...facts, "separator", ...entries] : entries;
    },
    /** What other apps linked to the open conversation, for the head's "n verknüpft". */
    linked: () => links.items(),
    /** Writing the open conversation's summary, also from the summary's own "Bearbeiten". */
    summary: { edit: editSummary, target: summaryTarget, close: () => setSummaryTarget(null), saved: showSavedSummary },
    /** "Link existing": the dialog's conversation, its search and its link. */
    linkExisting: {
      target: linkTarget,
      close: () => setLinkTarget(null),
      search: links.search,
      link: links.link,
      linked: () => void links.retry(),
    },
    /** Asking the AI for the open conversation's summary, anew or from where it stopped. */
    summaryGenerate,
    /** The open conversation's reminder, for the summary's next step. */
    remind: (due: string) => conversationState.setReminder(due),
  };
}
