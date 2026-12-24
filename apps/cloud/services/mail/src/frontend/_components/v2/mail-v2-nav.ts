import { type MenuEntry, type NavGroup, type NavItem, type NavTreeNode, navTree, type OnNavigate, useLocale } from "@k2b/ui/v2";
import { createMemo } from "solid-js";
import { mailFolderNames } from "../../../folder-names";
import type { MailFolderTreeNode } from "../../../folder-tree";
import type { MailFolderView } from "../../../service/messages";
import { mailOverviewMessages } from "../../mail-overview-messages";
import type { MailSidebarData } from "../../mail-sidebar-data";
import type { MailSidebarMailbox } from "../../mail-sidebar-types";
import { mailEventsMessages } from "../mail-events-messages";
import { buildVisibleMailFolderTree, excludeMailFolderTreeRoles, flattenMailFolderTree } from "../mail-folder-tree";
import type { MailboxPreferences } from "../mail-mailbox-preferences";
import { orderMailboxes } from "../mail-mailbox-preferences";
import { mailSidebarMessages } from "../mail-sidebar-messages";
import { mailboxEventsEntry } from "../mail-view-tabs";

/** The head, the tree (including Code), and hidden mailboxes all act on the target row.
 * Only the open mailbox may use the live workspace's access and event badge. */
export function createMailboxActions(input: {
  preferences: MailboxPreferences;
  mailboxes: MailSidebarData["mailboxes"];
  openId: () => string;
  assignedOnly: () => boolean;
  eventsBadge?: () => string | undefined;
  /** How the open mailbox lists its mail; absent on pages without a list. */
  display?: () => MenuEntry | undefined;
  openMailbox?: OnNavigate;
  settings: (id: string) => void;
}) {
  const locale = useLocale();
  const labels = createMemo(() => mailOverviewMessages.resolve([locale()]).t);
  const events = createMemo(() => mailEventsMessages.resolve([locale()]).t);
  const sidebar = createMemo(() => mailSidebarMessages.resolve([locale()]).t);
  const scopes = new Map(input.mailboxes.map((box) => [box.id, box.accessScope]));
  const preferences = input.preferences;
  return (id: string, name: string): MenuEntry[] => {
    const pinned = preferences.isPinned(id);
    const entries: MenuEntry[] = preferences.isHidden(id)
      ? [{ label: labels().showMailbox({ name }), icon: "eye", onClick: () => preferences.change(id, "hidden", false) }]
      : [
          {
            label: pinned ? labels().unpinMailbox({ name }) : labels().pinMailbox({ name }),
            icon: pinned ? "flag-off" : "flag",
            onClick: () => preferences.change(id, "pinned", !pinned),
          },
          { label: labels().hideMailbox({ name }), icon: "eye-off", onClick: () => preferences.change(id, "hidden", true) },
        ];
    const active = id === input.openId();
    const display = active ? input.display?.() : undefined;
    if (display) entries.push("separator", display);
    const log = mailboxEventsEntry({
      mailboxId: id,
      assignedOnly: active ? input.assignedOnly() : scopes.get(id) !== "mailbox",
      label: events().events,
      badge: active ? input.eventsBadge?.() : undefined,
    });
    if (log)
      entries.push(
        "separator",
        { label: log.label, icon: "history", href: log.href, onNavigate: input.openMailbox, meta: log.badge },
        { label: sidebar().settings, icon: "settings", onClick: () => input.settings(id) },
      );
    return entries;
  };
}

const PRIMARY_ROLES = ["inbox", "drafts", "sent"] as const;
const SECONDARY_ROLES = new Set(["archive", "trash", "junk"]);

const folderIcon = (role: string): string =>
  ({ inbox: "inbox", drafts: "file-pencil", sent: "send", archive: "archive", trash: "trash", junk: "alert-octagon" })[role] ?? "folder";

/** The open mailbox in Mail's v2 sidebar: its folders under it, and which of its places is the open one. */
export type MailV2NavOpen = {
  id: string;
  name: string;
  /** Folders of the open mailbox, including their parent links. */
  folders: readonly MailFolderView[];
  canWrite: boolean;
  scheduledCount: number;
  /** Messages whose delivery failed or waits for a retry; their place shows only while there are some or it is open. */
  sendProblems: { label: string; count: number; active: boolean };
  /** The mailbox's start, a folder, or its outbox is open; on another page of the mailbox (its Code) none is. */
  current: { folderId: string | null; scheduled: boolean };
  /**
   * The mailbox's Code as "Automationen" after its folders (mockup cloud-dev/code-ueberall v4): `mailCodeEntry`'s
   * answer, undefined when the person does not see it; a dot while it needs someone.
   */
  code?: { active: boolean; attention?: boolean } | undefined;
};

/**
 * The entries of Mail's v2 sidebar: every mailbox in the person's order, the open one with its folders (inbox and
 * drafts, the outbox, sent, archive, bin and spam under "Mehr", then the own folders). The mailbox page and the
 * mailbox's Code page draw the same sidebar from it, so both show the same places.
 */
export const mailV2NavGroups = (input: {
  heading: { label: string; action: { label: string; items: MenuEntry[] } };
  locale: string;
  open: MailV2NavOpen;
  mailboxes: readonly MailSidebarMailbox[];
  preferences: MailboxPreferences;
  labels: { scheduled: string; more: string; automations: string };
  /** Opens a folder or the outbox of the open mailbox in place. */
  openView?: OnNavigate;
  /** Opens a mailbox in place. */
  openMailbox?: OnNavigate;
  /** The "…" of a mailbox's row. */
  rowMenu: (id: string, name: string) => MenuEntry[];
}) => {
  const { open, preferences } = input;
  const formatCount = (count: number) => count.toLocaleString(input.locale);
  // A pinned mailbox wears its flag, as in the mockup.
  const mailboxIcon = (id: string) => (preferences.isPinned(id) ? "flag" : "mail");
  const folderKey = (id: string, folderId: string) => `${id}:folder:${folderId}`;
  const places = (id: string, folders: readonly MailFolderView[]): NavTreeNode[] => {
    const active = id === open.id;
    const onNavigate = active ? input.openView : input.openMailbox;
    const folderItem = (folder: MailFolderView): NavTreeNode => {
      const count = folder.role === "drafts" ? folder.total : folder.unread;
      return {
        key: folderKey(id, folder.id),
        label: mailFolderNames(input.locale)(folder),
        icon: folderIcon(folder.role),
        href: folder.selectable ? `/app/mail/${id}?folder=${encodeURIComponent(folder.id)}` : undefined,
        onNavigate,
        count: count > 0 ? formatCount(count) : undefined,
      };
    };
    const roots = buildVisibleMailFolderTree(folders);
    const tree = flattenMailFolderTree(roots).map(({ folder }) => folder);
    const children: NavTreeNode[] = [];
    for (const role of PRIMARY_ROLES) {
      if (role === "sent" && active && open.canWrite) {
        children.push({
          key: `${id}:outbox`,
          label: input.labels.scheduled,
          icon: "calendar-time",
          href: `/app/mail/${id}?scheduled=1`,
          onNavigate,
          count: open.scheduledCount > 0 ? formatCount(open.scheduledCount) : undefined,
        });
      }
      if (role === "sent" && active && (open.sendProblems.count > 0 || open.sendProblems.active)) {
        children.push({
          key: `${id}:problems`,
          label: open.sendProblems.label,
          icon: "alert-circle",
          href: `/app/mail/${id}?view=send_problems`,
          onNavigate,
          count: open.sendProblems.count > 0 ? formatCount(open.sendProblems.count) : undefined,
        });
      }
      children.push(...tree.filter((folder) => folder.role === role).map(folderItem));
    }
    const secondary = tree.filter((folder) => SECONDARY_ROLES.has(folder.role)).map(folderItem);
    if (secondary.length) children.push({ key: `${id}:more`, label: input.labels.more, children: secondary });
    const own = excludeMailFolderTreeRoles(roots, new Set([...PRIMARY_ROLES, ...SECONDARY_ROLES]));
    const place = ({ folder, children }: MailFolderTreeNode<MailFolderView>): NavTreeNode => ({
      ...folderItem(folder),
      children: children.map(place),
    });
    children.push(...own.map(place));
    if (active && open.code)
      children.push({
        key: `${id}:code`,
        label: input.labels.automations,
        icon: "bolt",
        href: `/app/mail/${id}/code`,
        ...(open.code.attention ? { dot: "warn" as const } : {}),
      });
    return children;
  };
  const current = open.code?.active
    ? `${open.id}:code`
    : open.current.scheduled
      ? `${open.id}:outbox`
      : open.sendProblems.active
        ? `${open.id}:problems`
        : open.current.folderId
          ? folderKey(open.id, open.current.folderId)
          : open.id;
  const ordered = orderMailboxes([...input.mailboxes], preferences.pinnedMailboxIds());
  const visible = ordered.filter((box) => box.id === open.id || !preferences.isHidden(box.id));
  const box = ({ id, name }: Pick<MailSidebarMailbox, "id" | "name">): NavTreeNode => ({
    key: id,
    label: name,
    icon: mailboxIcon(id),
    href: `/app/mail/${id}?inbox=1`,
    onNavigate: input.openMailbox,
    menu: input.rowMenu(id, name),
    ...(id === open.id ? { children: places(id, open.folders) } : { branch: true }),
  });
  const boxes = visible.map((item) => box(item.id === open.id ? open : item));
  if (!boxes.some((item) => item.key === open.id)) boxes.push(box(open));
  const phone: NavGroup[] = [{ ...input.heading, tree: navTree({ label: input.heading.label, items: boxes, current }) }];
  return { phone, boxes, current, openId: open.id, heading: input.heading, places };
};

/**
 * The foot of Mail's v2 sidebar: the hidden mailboxes folded into one quiet entry that opens them below itself, as in
 * v1's sidebar.
 */
export const mailV2NavFoot = (input: {
  open: { id: string; name: string };
  mailboxes: readonly MailSidebarMailbox[];
  preferences: MailboxPreferences;
  hiddenLabel: (count: number) => string;
  openMailbox?: OnNavigate;
  rowMenu: (id: string, name: string) => MenuEntry[];
}): NavItem[] | undefined => {
  const { preferences } = input;
  // The open mailbox stands in the list above even when it is hidden, so the fold neither counts nor lists it.
  const boxes = input.mailboxes.filter((mailbox) => mailbox.id !== input.open.id && preferences.isHidden(mailbox.id));
  const hidden: NavItem[] =
    boxes.length === 0
      ? []
      : [
          {
            label: input.hiddenLabel(boxes.length),
            items: orderMailboxes(boxes, preferences.pinnedMailboxIds()).map(
              (mailbox): NavItem => ({
                label: mailbox.name,
                icon: "mail",
                href: `/app/mail/${mailbox.id}?inbox=1`,
                onNavigate: input.openMailbox,
                menu: input.rowMenu(mailbox.id, mailbox.name),
              }),
            ),
          },
        ];
  return hidden.length > 0 ? hidden : undefined;
};
