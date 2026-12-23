import type { DropdownAction, DropdownItem } from "@k2b/ui";
import { getMailAction, type MailActionId } from "./mail-actions";
import type { mailConversationUiMessages } from "./mail-conversation-ui-messages";
import { mailMenuGroups } from "./mail-menu-groups";
import type { MailListItem } from "./mail-navigation";

type MailConversationText = ReturnType<typeof mailConversationUiMessages.resolve>["t"];

export type MailRespondIntent = "reply" | "reply_all" | "forward";

export const mailActionLabel = (t: MailConversationText, actionId: MailActionId): string =>
  actionId === "archive"
    ? t.archive
    : actionId === "move"
      ? t.moveToFolder
      : actionId === "trash"
        ? t.trash
        : actionId === "junk"
          ? t.junk
          : actionId === "not_spam"
            ? t.notSpam
            : actionId === "mark_read"
              ? t.markRead
              : actionId === "mark_unread"
                ? t.markUnread
                : actionId === "flag"
                  ? t.flag
                  : t.unflag;

/** What one conversation's menu offers; a part left out is not available to this person here. */
export type MailConversationMenu = {
  t: MailConversationText;
  /** Answers the latest message, in this window or in a window of its own. */
  respond?: { replyAll: boolean; disabled?: boolean; run: (intent: MailRespondIntent, options: { window: boolean }) => void };
  /** Adds you to the people responsible; `others` stay responsible. */
  assignToMe?: { assigned: boolean; others: readonly string[]; disabled?: boolean; run: () => void };
  completion?: { done: boolean; disabled?: boolean; run: () => void };
  /** More ways to take the conversation, such as Assign and Show later, after Done. */
  followUp?: readonly DropdownAction[];
  /** Read, flag, tags and the folder actions, for a person who may change the conversation. */
  organize?: {
    unread: boolean;
    flagged: boolean;
    spamAction: "junk" | "not_spam";
    kept: boolean;
    disabled?: boolean;
    tagsDisabled?: boolean;
    run: (actionId: MailActionId) => void;
    manageTags: () => void;
  };
  conversation?: readonly DropdownAction[];
  /** Link the conversation with an item of another app, or remove a link. */
  link?: readonly DropdownAction[];
  other?: readonly DropdownAction[];
  /** Where this browser shows the reply box; only the open conversation, which has one, offers the choice. */
  replyPosition?: { value: "top" | "bottom"; run: (position: "top" | "bottom") => void };
  /** A row of the Drafts folder: it continues in the composer or is deleted, and has no conversation parts. */
  draft?: { href: string; discard: { disabled?: boolean; run: () => void } };
};

/**
 * The one menu of a conversation: the row's "…" and right-click menus and the reader's use it alike, so their entries
 * and order cannot drift apart. Answers lead, taking the conversation follows, then marks, folders and the rest. A
 * Drafts folder row uses the same menu with its draft part.
 */
export const mailConversationMenuItems = (menu: MailConversationMenu): DropdownItem[] => {
  const { t } = menu;
  const sections: DropdownItem[] = [];
  const draft = menu.draft;
  if (draft) {
    sections.push({
      sectionLabel: t.draftTag,
      items: [
        { label: t.continueEditing, icon: "ti ti-pencil", href: draft.href },
        {
          label: t.deleteDraft,
          icon: getMailAction("trash").icon,
          variant: "danger",
          disabled: draft.discard.disabled,
          action: draft.discard.run,
        },
      ],
    });
  }
  const respond = menu.respond;
  if (respond) {
    sections.push({
      sectionLabel: t.respond,
      items: [
        {
          label: t.reply,
          icon: "ti ti-arrow-back-up",
          disabled: respond.disabled,
          action: () => respond.run("reply", { window: false }),
        },
        ...(respond.replyAll
          ? [
              {
                label: t.replyAll,
                icon: "ti ti-arrow-back-up-double",
                disabled: respond.disabled,
                action: () => respond.run("reply_all", { window: false }),
              },
            ]
          : []),
        {
          label: t.forward,
          icon: "ti ti-arrow-forward-up",
          disabled: respond.disabled,
          action: () => respond.run("forward", { window: false }),
        },
      ],
    });
  }
  const followUp: DropdownAction[] = [];
  const assign = menu.assignToMe;
  if (assign) {
    followUp.push(
      assign.assigned
        ? { label: t.assignToMe, icon: "ti ti-user-check", description: t.alreadyAssignedToYou, disabled: true }
        : {
            label: t.assignToMe,
            icon: "ti ti-user-plus",
            variant: "accent",
            ...(assign.others.length > 0
              ? { description: t.othersStayAssigned({ names: assign.others.join(", "), count: assign.others.length }) }
              : {}),
            disabled: assign.disabled,
            action: assign.run,
          },
    );
  }
  const completion = menu.completion;
  if (completion) {
    followUp.push({
      label: completion.done ? t.reopen : t.markDone,
      icon: completion.done ? "ti ti-arrow-back-up" : "ti ti-check",
      disabled: completion.disabled,
      action: completion.run,
    });
  }
  followUp.push(...(menu.followUp ?? []));
  if (followUp.length > 0) sections.push({ sectionLabel: t.followUp, items: followUp });
  const organize = menu.organize;
  if (organize) {
    const read = organize.unread ? "mark_read" : "mark_unread";
    const flag = organize.flagged ? "unflag" : "flag";
    sections.push({
      sectionLabel: t.mark,
      items: [
        { label: mailActionLabel(t, read), icon: getMailAction(read).icon, disabled: organize.disabled, action: () => organize.run(read) },
        { label: mailActionLabel(t, flag), icon: getMailAction(flag).icon, disabled: organize.disabled, action: () => organize.run(flag) },
        { label: t.manageTags, icon: "ti ti-tags", disabled: organize.tagsDisabled, action: organize.manageTags },
      ],
    });
    sections.push({
      sectionLabel: t.organize,
      items: (["archive", "move", organize.spamAction, "trash"] as const).map((actionId): DropdownAction => {
        // Cloud refuses to delete a kept conversation or move it to Junk; the menu says why.
        const blocked = organize.kept ? (actionId === "trash" ? t.keptCannotDelete : actionId === "junk" ? t.keptCannotJunk : null) : null;
        const base = {
          label: mailActionLabel(t, actionId),
          icon: getMailAction(actionId).icon,
          ...(actionId === "trash" ? { variant: "danger" as const } : {}),
        };
        return blocked
          ? { ...base, description: blocked, disabled: true }
          : { ...base, disabled: organize.disabled, action: () => organize.run(actionId) };
      }),
    });
  }
  if (menu.conversation?.length) sections.push({ sectionLabel: t.conversationSection, items: menu.conversation });
  if (menu.link?.length) sections.push({ sectionLabel: t.link, items: menu.link });
  if (menu.other?.length) sections.push({ sectionLabel: t.other, items: menu.other });
  const replyPosition = menu.replyPosition;
  if (replyPosition) {
    sections.push({
      sectionLabel: t.replyBoxPlace,
      layout: "row",
      items: (["top", "bottom"] as const).map((position) => ({
        label: position === "top" ? t.replyBoxTop : t.replyBoxBottom,
        icon: position === "top" ? "ti ti-layout-navbar" : "ti ti-layout-bottombar",
        choice: "radio" as const,
        checked: replyPosition.value === position,
        action: () => replyPosition.run(position),
      })),
    });
  }
  return mailMenuGroups(sections);
};

/** An answer a list row asked for, started by the reader once that conversation is open. */
export type MailRespondRequest = { conversationId: string; intent: MailRespondIntent; window: Window | null };

/** Opens the empty window a draft moves into; null when the browser blocks pop-up windows. */
export const openMailReplyWindow = (): Window | null =>
  window.open("about:blank", "", "popup,width=1120,height=820,resizable=yes,scrollbars=yes");

/** What a conversation row can do with its conversation; a part left out is not available to this person here. */
export type MailConversationRowMenuActions = {
  itemAction: (item: MailListItem, actionId: MailActionId) => void | Promise<void>;
  manageTags: (item: MailListItem) => void | Promise<void>;
  /** Absent for a person who sees only assigned conversations. */
  merge?: (item: MailListItem) => void | Promise<void>;
  /** Opens the conversation and answers its latest message there or in a window of its own. */
  respond: (item: MailListItem, intent: MailRespondIntent, options: { window: boolean }) => void;
  /** Absent where nobody can be assigned, as in a personal mailbox. */
  assignToMe?: (item: MailListItem) => void;
  assigneeNames: (userIds: readonly string[]) => string[];
  setCompletion: (item: MailListItem, completion: "done" | "open") => void;
};

/**
 * The "…" and right-click menu of one conversation row: the reader's menu for that conversation. v1's and v2's rows
 * build it here, so both offer the same; `other` holds the Cloud links of the conversation.
 */
export const mailConversationRowMenuItems = (input: {
  t: MailConversationText;
  item: MailListItem;
  canWrite: boolean;
  currentUserId: string | null;
  spamAction: "junk" | "not_spam";
  actions: MailConversationRowMenuActions;
  other: readonly DropdownAction[];
}): DropdownItem[] => {
  const { t, item, actions, currentUserId } = input;
  const assignToMe = actions.assignToMe;
  const merge = actions.merge;
  return mailConversationMenuItems({
    t,
    ...(input.canWrite
      ? {
          respond: { replyAll: false, run: (intent, options) => actions.respond(item, intent, options) },
          ...(assignToMe && currentUserId
            ? {
                assignToMe: {
                  assigned: item.assigneeUserIds.includes(currentUserId),
                  others: actions.assigneeNames(item.assigneeUserIds.filter((userId) => userId !== currentUserId)),
                  run: () => assignToMe(item),
                },
              }
            : {}),
          ...(item.workStatus
            ? {
                completion: {
                  done: item.workStatus === "done",
                  run: () => actions.setCompletion(item, item.workStatus === "done" ? "open" : "done"),
                },
              }
            : {}),
          organize: {
            unread: item.unread,
            flagged: item.flagged,
            spamAction: input.spamAction,
            kept: item.kept,
            run: (actionId: MailActionId) => actions.itemAction(item, actionId),
            manageTags: () => actions.manageTags(item),
          },
          ...(merge ? { conversation: [{ label: t.mergeWithConversation, icon: "ti ti-git-merge", action: () => merge(item) }] } : {}),
        }
      : {}),
    other: input.other,
  });
};
