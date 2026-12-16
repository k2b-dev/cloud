import type { MenuEntry, NavItem, OnNavigate } from "@k2b/ui/v2";
import { mailFolderNames } from "../../../folder-names";
import type { MailFolderView } from "../../../service/messages";
import type { MailSidebarMailbox } from "../../mail-sidebar-types";
import type { MailboxPreferences } from "../mail-mailbox-preferences";
import { orderMailboxes } from "../mail-mailbox-preferences";

const PRIMARY_ROLES = ["inbox", "drafts", "sent"] as const;
const SECONDARY_ROLES = new Set(["archive", "trash", "junk"]);

const folderIcon = (role: string): string =>
  ({ inbox: "inbox", drafts: "file-pencil", sent: "send", archive: "archive", trash: "trash", junk: "alert-octagon" })[role] ?? "folder";

/** The open mailbox in Mail's v2 sidebar: its folders under it, and which of its places is the open one. */
export type MailV2NavOpen = {
  id: string;
  name: string;
  /** Visible folders in the sidebar's order (`buildVisibleMailFolderTree` + `flattenMailFolderTree`). */
  folders: readonly MailFolderView[];
  canWrite: boolean;
  scheduledCount: number;
  sendProblems: { label: string; count: number; active: boolean };
  /** The mailbox's start, a folder, or its outbox is open; on another page of the mailbox (its Code) none is. */
  current: { root: boolean; folderId: string | null; scheduled: boolean };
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
export const mailV2NavItems = (input: {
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
}): NavItem[] => {
  const { open, preferences } = input;
  const formatCount = (count: number) => count.toLocaleString(input.locale);
  // A pinned mailbox wears its flag, as in the mockup.
  const mailboxIcon = (id: string) => (preferences.isPinned(id) ? "flag" : "mail");
  const folderItem = (folder: MailFolderView): NavItem => ({
    label: mailFolderNames(input.locale)(folder),
    icon: folderIcon(folder.role),
    href: folder.selectable ? `/app/mail/${open.id}?folder=${encodeURIComponent(folder.id)}` : undefined,
    onNavigate: input.openView,
    nested: true,
    current: open.current.folderId === folder.id,
    count:
      folder.role === "drafts"
        ? folder.total > 0
          ? formatCount(folder.total)
          : undefined
        : folder.unread > 0
          ? formatCount(folder.unread)
          : undefined,
  });
  const tree = open.folders;
  const primary = PRIMARY_ROLES.flatMap((role) => tree.filter((folder) => folder.role === role)).map(folderItem);
  const outbox: NavItem[] = open.canWrite
    ? [
        {
          label: input.labels.scheduled,
          icon: "calendar-time",
          href: `/app/mail/${open.id}?scheduled=1`,
          onNavigate: input.openView,
          nested: true,
          current: open.current.scheduled,
          count: open.scheduledCount > 0 ? formatCount(open.scheduledCount) : undefined,
        },
      ]
    : [];
  const problems = open.sendProblems;
  if (problems.count > 0 || problems.active)
    outbox.push({
      label: problems.label,
      icon: "alert-circle",
      href: `/app/mail/${open.id}?view=send_problems`,
      onNavigate: input.openView,
      nested: true,
      current: problems.active,
      count: problems.count > 0 ? formatCount(problems.count) : undefined,
    });
  const secondary = tree.filter((folder) => SECONDARY_ROLES.has(folder.role)).map(folderItem);
  const own = tree.filter((folder) => !SECONDARY_ROLES.has(folder.role) && !(PRIMARY_ROLES as readonly string[]).includes(folder.role));
  // Archive, bin and spam fold under "Mehr", as in v1's sidebar; the fold opens by itself while one of them is open.
  const more: NavItem[] = secondary.length > 0 ? [{ label: input.labels.more, nested: true, items: secondary }] : [];
  const automations: NavItem[] = open.code
    ? [
        {
          label: input.labels.automations,
          icon: "bolt",
          href: `/app/mail/${open.id}/code`,
          nested: true,
          current: open.code.active,
          ...(open.code.attention ? { dot: "warn" as const } : {}),
        },
      ]
    : [];
  const opened: NavItem[] = [
    {
      label: open.name,
      icon: mailboxIcon(open.id),
      href: `/app/mail/${open.id}`,
      onNavigate: input.openMailbox,
      current: open.current.root,
      menu: input.rowMenu(open.id, open.name),
    },
    ...primary.slice(0, 2),
    ...outbox,
    ...primary.slice(2),
    ...more,
    ...own.map(folderItem),
    ...automations,
  ];
  const ordered = orderMailboxes([...input.mailboxes], preferences.pinnedMailboxIds());
  const visible = ordered.filter((mailbox) => mailbox.id === open.id || !preferences.isHidden(mailbox.id));
  if (!visible.some((mailbox) => mailbox.id === open.id)) return opened;
  return visible.flatMap((mailbox) =>
    mailbox.id === open.id
      ? opened
      : [
          {
            label: mailbox.name,
            icon: mailboxIcon(mailbox.id),
            href: `/app/mail/${mailbox.id}`,
            onNavigate: input.openMailbox,
            menu: input.rowMenu(mailbox.id, mailbox.name),
          } satisfies NavItem,
        ],
  );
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
  const hiddenMailboxes = input.mailboxes.filter((mailbox) => mailbox.id !== input.open.id && preferences.isHidden(mailbox.id));
  const hidden: NavItem[] =
    hiddenMailboxes.length === 0
      ? []
      : [
          {
            label: input.hiddenLabel(hiddenMailboxes.length),
            items: orderMailboxes(hiddenMailboxes, preferences.pinnedMailboxIds()).map(
              (mailbox): NavItem => ({
                label: mailbox.name,
                icon: "mail",
                href: `/app/mail/${mailbox.id}`,
                onNavigate: input.openMailbox,
                menu: input.rowMenu(mailbox.id, mailbox.name),
              }),
            ),
          },
        ];
  return hidden.length > 0 ? hidden : undefined;
};
