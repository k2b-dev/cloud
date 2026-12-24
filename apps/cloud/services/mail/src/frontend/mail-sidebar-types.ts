import type { LinkNavigateEvent } from "@k2b/ssr/nav";
import type { ConversationView, Mailbox } from "../contracts";
import type { ConversationViewCounts, MailFolderView } from "../service/messages";
import type { MailboxMenu } from "./_components/MailboxMenu";

/** A mailbox as the sidebar lists it. */
export type MailSidebarMailbox = Pick<Mailbox, "id" | "name" | "health" | "healthReason"> & { receivingAddress: string | null };
export type MailSidebarMailboxCounts = { mailboxId: string; unread: number; needsAction: number };

/** The mailbox the page shows; only it expands to its folders. */
export type MailSidebarOpenMailbox = {
  mailboxId: string;
  mailboxName: string;
  canWrite: boolean;
  /**
   * The person may see only the conversations assigned to them: no composing, mailbox details, tools, settings, or
   * Unassigned view, which all need mailbox-wide access.
   */
  assignedOnly: boolean;
  /** The mailbox's current state from the page, which can change while it is open. */
  mailbox: Pick<MailSidebarMailbox, "health" | "healthReason" | "receivingAddress">;
  folders: MailFolderView[];
  scheduledMode: boolean;
  scheduledCount: number;
  activeFolderId: string | null;
  activeView: ConversationView | null;
  viewCounts: ConversationViewCounts;
  menu: MailboxMenu;
  /** Starts a new message from this mailbox; `fallback` opens the compose page instead. */
  onCompose: (options: { fallback: () => void; progressToast: boolean }) => void;
  /** Moves the conversation of the dragged list row, identified by the row's item ID. */
  onMoveConversation: (input: { itemId: string; destinationFolderId: string }) => void | Promise<void>;
  onNavigate: (event: LinkNavigateEvent) => void | Promise<void>;
  /**
   * The mailbox's Code page. Only people who manage the mailbox and people with access to its Code get the entry;
   * `attention` marks paused Code or removed access.
   */
  code?: { active: boolean; attention?: boolean };
};
