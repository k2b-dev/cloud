import { sql } from "@k2b/cloud";
import { logger } from "@k2b/cloud/services";
import type { CodeAttention } from "@k2b/cloud/ssr/code-page";
import { fail, i18n, ok, type Result, type ServiceError } from "@k2b/stdlib";
import { z } from "zod";
import type { MailWorkspacePreference } from "../contracts";
import {
  type ConversationDraftSummary,
  type ConversationListDrafts,
  type ConversationView,
  conversationViewSchema,
  type DraftFolderPage,
  type Mailbox,
  type MailSearchExpression,
  type ScheduledSendPage,
  type SenderIdentity,
} from "../contracts";
import { isAggregatedListing, mailInbox, mailListingExcludesTrashAndJunk, withOpenWork } from "../folder-display-rules";
import { mailFolderNames } from "../folder-names";
import { isMailEventsRoute, type MailEventsFilter, mailEventsKinds, readMailEventsFilter } from "../mail-events-route";
import type { MailDoneTodayCounts, MailViewPreference } from "../mail-view-preference";
import {
  MAIL_SEARCH_MATCHES_NOTHING,
  MAIL_SEARCH_PARAMETER,
  mailSearchReferences,
  parseMailQuickSearchFields,
  type ResolvedMailSearchRoute,
  replaceMailSearchReferences,
  resolveMailSearchRoute,
  simpleMailSearchExpression,
} from "../search-state";
import { forMailboxView, type MailboxAccess, requireMailboxAccess, requireVisibleConversation, requireVisibleMessages } from "./access";
import type { MailRequestContext } from "./auth";
import type {
  ConversationCollaboration,
  ConversationComment,
  MailActivityEvent,
  MailActivityPerson,
  MailAssignableUser,
  MailDropAssignees,
} from "./collaboration";
import * as collaboration from "./collaboration";
import { listConversationDraftSummaries } from "./conversation-draft-summaries";
import type { ConversationKeep } from "./conversation-keeps";
import * as conversationKeeps from "./conversation-keeps";
import type { MailConversationParticipant, MailConversationParticipants } from "./conversation-participants";
import * as conversationParticipants from "./conversation-participants";
import * as conversationReferences from "./conversation-reference";
import type { ConversationContentSummary } from "./conversation-summary";
import * as conversationSummaries from "./conversation-summary";
import { getMailboxDoneTodayCounts } from "./done-today";
import * as drafts from "./drafts";
import { localizeMailError } from "./error-messages";
import { listRowImageAttachments, type RowImages } from "./list-image-attachments";
import { mailLive } from "./live";
import type { ConversationLocalTags, LocalTag } from "./local-tags";
import * as localTags from "./local-tags";
import { getMailboxViewPreference, getMailboxWorkspacePreference } from "./mailbox-preferences";
import * as mailboxes from "./mailboxes";
import type { ConversationRowState, ConversationSummary, ConversationViewCounts, MailFolderView, MessageDetail } from "./messages";
import * as messages from "./messages";
import * as publicResources from "./public-resources";
import { type MailReceivedPerDay, peekReceivedPerDay } from "./received-per-day";
import type { ConversationReminder } from "./reminders";
import * as reminders from "./reminders";
import type { SavedConversationView } from "./saved-views";
import * as savedViews from "./saved-views";
import * as scheduledSends from "./scheduled-sends";
import * as search from "./search";
import * as senderIdentities from "./sender-identities";
import { FIRST_RENDER_COUNT_WAIT_MS } from "./view-count-cache";

const log = logger("mail:workspace");

export type MailListItem = {
  drafts: ConversationListDrafts;
  kept: boolean;
  id: string;
  conversationId: string | null;
  selectionKind: "conversation" | "message";
  primaryReference: string | null;
  subject: string;
  participantSummary: string;
  participantLabels: string[];
  /** The visible address of the first label, omitted for Bcc and summary-only rows. */
  participantAddress?: string;
  latestMessageAt: string;
  preview: string | null;
  attachmentMatch: search.MessageSearchHit["attachmentMatch"];
  unread: boolean;
  activeFolderIds: string[];
  flagged: boolean;
  /** Left out when the conversation has none, so most rows of a page cost nothing for it. */
  attachmentCount?: number;
  /**
   * Who wrote in the conversation, first to write first, at most `MAIL_ROW_PARTICIPANT_LIMIT`. Left out when only the
   * sender the row already names wrote, as in most conversations, and in a message list.
   */
  participants?: MailConversationParticipant[];
  /** How many people wrote, only when more wrote than `participants` names. */
  participantCount?: number;
  /** Up to three of the conversation's image attachments for the columns view; left out when it has none. */
  imageAttachments?: { messageId: string; attachmentId: string }[];
  /** How many image attachments the conversation has, only when more than `imageAttachments` names. */
  imageAttachmentCount?: number;
  messageCount: number;
  workStatus: "needs_action" | "waiting" | "done" | null;
  assigneeUserIds: string[];
  snoozedUntil: string | null;
  sourceFolderId: string | null;
  unreadFolderIds: string[];
  localTags: LocalTag[];
  revision: number;
};

export type MailListMode = "conversations" | "messages";

/** The first page of the mailbox's event feed for the filter in the URL; later pages load from the activity API. */
export type MailEventsPage = {
  items: MailActivityEvent[];
  nextCursor: string | null;
  filter: MailEventsFilter;
  /** People the Person chip offers, at most as many as the assignee list loads. */
  people: MailActivityPerson[];
};

const MAIL_EVENTS_PAGE_SIZE = 50;
const MAIL_EVENTS_PEOPLE_LIMIT = 200;

const EMPTY_VIEW_COUNTS: ConversationViewCounts = {
  needs_action: 0,
  mine: 0,
  unassigned: 0,
  waiting: 0,
  done: 0,
  snoozed: 0,
  send_problems: 0,
  recently_active: 0,
  kept: 0,
};

const workspaceMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      view: ({ view }: { view: ConversationView }) =>
        ({
          needs_action: "Needs action",
          mine: "Assigned to me",
          unassigned: "Unassigned",
          waiting: "Waiting for reply",
          done: "Done",
          snoozed: "Later",
          send_problems: "Send problems",
          recently_active: "Recent activity",
          kept: "Kept",
        })[view],
      scheduled: "Outbox",
      events: "Events",
      search: "Search",
      resultsFor: ({ query }: { query: string }) => `Results for “${query}”`,
      filteredSearch: "Filtered search",
      allMail: "All mail",
    },
    de: {
      view: ({ view }) =>
        ({
          needs_action: "Handlungsbedarf",
          mine: "Mir zugewiesen",
          unassigned: "Nicht zugewiesen",
          waiting: "Wartet auf Antwort",
          done: "Erledigt",
          snoozed: "Später",
          send_problems: "Versandprobleme",
          recently_active: "Letzte Aktivität",
          kept: "Aufbewahrt",
        })[view],
      scheduled: "Postausgang",
      events: "Ereignisse",
      search: "Suche",
      resultsFor: ({ query }) => `Ergebnisse für „${query}“`,
      filteredSearch: "Gefilterte Suche",
      allMail: "Alle E-Mails",
    },
  },
});

const optionalUuidSearchParam = (url: URL, name: string): string | null => {
  const parsed = z.string().uuid().safeParse(url.searchParams.get(name));
  return parsed.success ? parsed.data : null;
};

export type MailWorkspaceMessage = Omit<messages.ConversationMessageDetail, "forwardText"> & { forwardText?: string };

const workspaceMessage = (message: MessageDetail): MailWorkspaceMessage => {
  if (!message.plainText?.trim()) return message;
  const { forwardText: _forwardText, ...detail } = message;
  return detail;
};

export type MailboxPageData = {
  /** Core's answer about the mailbox's Code, added by the SSR page and the workspace route; null when it did not answer in time. */
  codeAttention?: CodeAttention | null;
  viewPreference: MailViewPreference;
  workspacePreference: MailWorkspacePreference;
  doneTodayCounts: MailDoneTodayCounts;
  receivingAddress: string | null;
  mailbox: Mailbox;
  permission: "read" | "write" | "admin";
  access: { scope: "mailbox" | "assigned"; permission: "read" | "write" | "admin" };
  initialLiveCursor: string | null;
  folders: MailFolderView[];
  identities: SenderIdentity[];
  scheduledMode: boolean;
  scheduledCount: number;
  scheduledPage: ScheduledSendPage | null;
  scheduledError: string | null;
  /** The Drafts folder is open: it lists the mailbox's drafts instead of conversations. */
  draftsMode: boolean;
  draftsPage: DraftFolderPage | null;
  draftsError: string | null;
  /** The Events tab is open: it shows the mailbox's event feed instead of conversations. */
  eventsMode: boolean;
  eventsPage: MailEventsPage | null;
  eventsError: string | null;
  activeView: ConversationView | null;
  savedViewId: string | null;
  savedViews: SavedConversationView[];
  listMode: MailListMode;
  folderId: string | null;
  viewCounts: ConversationViewCounts;
  /**
   * The counts were still cold when the snapshot's wait ran out (`FIRST_RENDER_COUNT_WAIT_MS`): `viewCounts` holds no
   * numbers yet, and the browser loads them once from the cache the count fills.
   */
  viewCountsPending?: true;
  query: string;
  /** The search of the public request URL, with public folder and tag IDs; the browser reads it instead of parsing the URL. */
  search: ResolvedMailSearchRoute;
  selectedConversationId: string | null;
  selectedMessageId: string | null;
  listItems: MailListItem[];
  /**
   * The people the rows are assigned to, once for the page, so a row names them with no conversation open (#6133); the
   * browser joins the pages' people as it joins their rows.
   */
  listPeople: MailListPeople;
  listCursor: string | null;
  nextListCursor: string | null;
  listError: MailListError | null;
  /** The done conversations the list leaves out, named at its end; null while more pages follow or when it leaves none out. */
  hiddenDone: MailHiddenDone | null;
  /** The list leaves out done and snoozed conversations (`mailListingOpenOnly`), so a row marked so leaves it at once. */
  listOpenOnly: boolean;
  /** Assigned to me's two groups, counted for the whole view; null in every other list and when they could not be counted. */
  assignedGroups: MailAssignedGroups | null;
  listTitle: string;
  detailMessages: MailWorkspaceMessage[];
  conversationRowState: ConversationRowState | null;
  conversationSummary: ConversationContentSummary | null;
  conversationDrafts: ConversationDraftSummary[];
  detailError: string | null;
  collaborationState: ConversationCollaboration | null;
  localTags: LocalTag[];
  conversationLocalTags: ConversationLocalTags | null;
  comments: ConversationComment[];
  commentsCursor: string | null;
  assignableUsers: MailAssignableUser[];
  /**
   * Whom a dragged conversation can go to, loaded with the page so a drag needs no request before its drop. Null for
   * people who may not assign (they read only or see assigned conversations only) and when the lookup failed.
   */
  dropAssignees: MailDropAssignees | null;
  /**
   * The mails this mailbox received per day over the last 53 weeks. Returned from the cache
   * on explicit request (`receivedPerDay: "load"`); null otherwise and when it failed.
   */
  receivedPerDay?: MailReceivedPerDay | null;
  activity: MailActivityEvent[];
  reminder: ConversationReminder | null;
  keep: ConversationKeep | null;
  collaborationError: string | null;
  detailErrors: MailDetailErrors;
  selectedSubject: string;
  selectedReference: string | null;
};

export type MailDetailErrors = {
  collaboration: string | null;
  tags: string | null;
  comments: string | null;
  assignableUsers: string | null;
  activity: string | null;
  reminder: string | null;
  keep: string | null;
  reference: string | null;
  summary: string | null;
  drafts: string | null;
};

export type MailSelectionDetail = Pick<
  MailboxPageData,
  | "detailMessages"
  | "conversationRowState"
  | "conversationSummary"
  | "conversationDrafts"
  | "detailError"
  | "collaborationState"
  | "conversationLocalTags"
  | "comments"
  | "commentsCursor"
  | "assignableUsers"
  | "activity"
  | "reminder"
  | "keep"
  | "collaborationError"
  | "detailErrors"
  | "selectedReference"
>;

const EMPTY_DETAIL_ERRORS: MailDetailErrors = {
  collaboration: null,
  tags: null,
  comments: null,
  assignableUsers: null,
  activity: null,
  reminder: null,
  keep: null,
  reference: null,
  summary: null,
  drafts: null,
};

const EMPTY_SELECTION_DETAIL: MailSelectionDetail = {
  detailMessages: [],
  conversationRowState: null,
  conversationSummary: null,
  conversationDrafts: [],
  detailError: null,
  collaborationState: null,
  conversationLocalTags: null,
  comments: [],
  commentsCursor: null,
  assignableUsers: [],
  activity: [],
  reminder: null,
  keep: null,
  collaborationError: null,
  detailErrors: EMPTY_DETAIL_ERRORS,
  selectedReference: null,
};

const conversationToListItem = (conversation: ConversationSummary): MailListItem => ({
  drafts: { count: 0, editors: [] },
  kept: conversation.kept,
  id: conversation.id,
  conversationId: conversation.id,
  selectionKind: "conversation",
  primaryReference: conversation.primaryReference,
  subject: conversation.subject,
  participantSummary: conversation.participantSummary,
  participantLabels: conversation.participantLabels,
  ...(conversation.participantAddress ? { participantAddress: conversation.participantAddress } : {}),
  latestMessageAt: conversation.latestMessageAt,
  preview: conversation.preview,
  attachmentMatch: null,
  unread: conversation.unread,
  activeFolderIds: conversation.activeFolderIds,
  flagged: conversation.flagged,
  ...(conversation.attachmentCount > 0 ? { attachmentCount: conversation.attachmentCount } : {}),
  messageCount: conversation.messageCount,
  workStatus: conversation.workStatus,
  assigneeUserIds: conversation.assigneeUserIds,
  snoozedUntil: conversation.snoozedUntil,
  sourceFolderId: conversation.folderId,
  unreadFolderIds: conversation.unreadFolderIds,
  localTags: [],
  revision: conversation.revision,
});

/** Why the list could not load. Codes stay untranslated; the list shows a localized, actionable message. */
export type MailListError = "invalid_search" | "search_failed" | "load_failed";

/** A person a list's rows are assigned to, with only what a row shows of them. */
export type MailListPerson = { displayName: string; avatarHash?: string };
/** The people a list page's rows are assigned to, once per page, by ID (`MailListItem.assigneeUserIds`). */
export type MailListPeople = Record<string, MailListPerson>;

type MailListPage = {
  items: MailListItem[];
  /** Left out where the page holds no rows of its own (an invalid search, Drafts, the Outbox, Events). */
  people?: MailListPeople;
  nextCursor: string | null;
  error: MailListError | null;
  /** The list leaves out done and snoozed conversations (`mailListingOpenOnly`). */
  openOnly: boolean;
  /** The condition the list ran, before the open-work rule; it counts the done conversations the list leaves out. */
  expression: MailSearchExpression | null;
};

/** The done conversations a work list leaves out, named at its end. `count` is null when it could not be counted. */
export type MailHiddenDone = { count: number | null; more: boolean };

/** Assigned to me lists whose turn it is, then the conversations waiting for a reply; each heading names its count. */
export type MailAssignedGroups = { needsAction: number; waiting: number };

export const searchHitToListItem = (item: search.MessageSearchHit, listMode: MailListMode): MailListItem => {
  const selectionKind = listMode === "messages" || !item.conversationId ? "message" : "conversation";
  return {
    id: listMode === "conversations" && item.conversationId ? item.conversationId : item.id,
    conversationId: item.conversationId,
    kept: item.kept,
    selectionKind,
    primaryReference: item.primaryReference,
    subject: item.subject,
    participantSummary: item.participantSummary,
    participantLabels: item.participantLabels,
    ...(item.participantAddress ? { participantAddress: item.participantAddress } : {}),
    latestMessageAt: item.latestMessageAt,
    preview: item.snippet,
    attachmentMatch: item.attachmentMatch,
    drafts: { count: 0, editors: [] },
    unread: item.unread,
    activeFolderIds: item.activeFolderIds,
    flagged: item.flagged,
    ...(item.attachmentCount > 0 ? { attachmentCount: item.attachmentCount } : {}),
    messageCount: item.messageCount,
    workStatus: item.workStatus,
    assigneeUserIds: item.assigneeUserIds,
    snoozedUntil: item.snoozedUntil,
    sourceFolderId: item.sourceFolderId,
    unreadFolderIds: item.unreadFolderIds,
    localTags: [],
    revision: item.revision,
  };
};

/** Only the sender the row already names wrote, so the row costs nothing for its participants. */
const namesOnlyItsSender = (item: MailListItem, participants: MailConversationParticipants): boolean =>
  participants.count === 1 && !participants.people[0]?.kind && participants.people[0]?.name === item.participantLabels[0];

/** The page's local tags, participants and image attachments, read for the chosen rows only. */
/**
 * The people and service accounts a page's rows are assigned to, named as a conversation's collaboration names its
 * assignees (`loadCollaboration` in collaboration.ts), so a row names them with no conversation open (#6133). Once per
 * page, with only what a row shows. It takes only rows the list already read with the person's access, never bare IDs,
 * and reads all of them in one statement; a page without assignees reads nothing. An ID that names no one any more is
 * left out.
 */
const loadRowAssignees = async (rows: readonly MailListItem[]): Promise<MailListPeople> => {
  const ids = [...new Set(rows.flatMap((row) => row.assigneeUserIds))];
  if (ids.length === 0) return {};
  const people = await sql<{ id: string; display_name: string; avatar_hash: string | null }[]>`
    SELECT p.id, COALESCE(NULLIF(u.display_name, ''), u.uid, account.name) AS display_name, u.avatar_hash
    FROM jsonb_array_elements_text(${ids}::jsonb) AS p(id)
    LEFT JOIN auth.users u ON u.id = p.id::uuid
    LEFT JOIN auth.service_accounts account ON account.id = p.id::uuid
    WHERE u.id IS NOT NULL OR account.id IS NOT NULL
  `;
  return Object.fromEntries(
    people.map((person) => [
      person.id,
      { displayName: person.display_name, ...(person.avatar_hash ? { avatarHash: person.avatar_hash } : {}) },
    ]),
  );
};

const attachRowDetails = async (
  context: MailRequestContext,
  mailboxId: string,
  items: MailListItem[],
  nextCursor: string | null,
  rule: Pick<MailListPage, "openOnly" | "expression">,
): Promise<MailListPage> => {
  const conversationIds = items.flatMap((item) => (item.conversationId ? [item.conversationId] : []));
  const [tags, participants, images, draftSummaries, assignees] = await Promise.all([
    localTags.listConversationLocalTags({ context, mailboxId, conversationIds }),
    conversationParticipants.listConversationParticipants({
      context,
      mailboxId,
      conversationIds: items.flatMap((item) => (item.selectionKind === "conversation" && item.conversationId ? [item.conversationId] : [])),
    }),
    loadRowImages(context, mailboxId, items),
    listConversationDraftSummaries({ context, mailboxId, conversationIds }),
    loadRowAssignees(items),
  ]);
  if (!tags.ok || !participants.ok || !draftSummaries.ok) return { items: [], nextCursor: null, error: "load_failed", ...rule };
  return {
    error: null,
    nextCursor,
    ...rule,
    people: assignees,
    items: items.map((item) => {
      const written = item.selectionKind === "conversation" && item.conversationId ? participants.data.get(item.conversationId) : undefined;
      const shown = images.get(item.id);
      return {
        ...item,
        ...(shown
          ? {
              imageAttachments: shown.imageAttachments,
              ...(shown.imageAttachmentCount > shown.imageAttachments.length ? { imageAttachmentCount: shown.imageAttachmentCount } : {}),
            }
          : {}),
        drafts: (item.conversationId && draftSummaries.data.get(item.conversationId)) || { count: 0, editors: [] },
        localTags: item.conversationId ? (tags.data.get(item.conversationId) ?? []) : [],
        ...(written && !namesOnlyItsSender(item, written)
          ? {
              participants: written.people,
              ...(written.count > written.people.length ? { participantCount: written.count } : {}),
            }
          : {}),
      };
    }),
  };
};

/** Image attachments of the rows that have attachments; a failed lookup leaves the list working without images. */
const loadRowImages = async (context: MailRequestContext, mailboxId: string, items: MailListItem[]): Promise<Map<string, RowImages>> => {
  const rows = items.filter((item) => item.attachmentCount).map(({ id, selectionKind }) => ({ id, selectionKind }));
  if (!rows.length) return new Map();
  try {
    const images = await listRowImageAttachments({ context, mailboxId, rows });
    if (images.ok) return images.data;
    log.warn("Failed to load Mail list images", { mailboxId, code: images.error.code });
  } catch (error) {
    log.warn("Failed to load Mail list images", { mailboxId, error: error instanceof Error ? error.message : String(error) });
  }
  return new Map();
};

const loadConversationDetails = async (
  params: {
    context: MailRequestContext;
    mailboxId: string;
    conversationId: string;
    preferredFolderId?: string | null;
    includeSummaries?: boolean;
    locale?: string | null;
  },
  access: MailboxAccess,
) => {
  const errorMessage = (error: ServiceError) => localizeMailError(error, params.locale).message;
  // Only mailbox-wide writers assign; people who see assigned conversations only get no list to choose from.
  const assignedOnly = access.scope === "assigned";
  const [
    detailResult,
    rowStateResult,
    stateResult,
    tagResult,
    commentsResult,
    usersResult,
    activityResult,
    reminderResult,
    keepResult,
    referenceResult,
    summaryResult,
    draftsResult,
  ] = await Promise.all([
    messages.listConversationMessageDetails({ ...params, limit: 100 }),
    messages.getConversationRowState(params),
    collaboration.getConversationCollaboration(params),
    localTags.getConversationLocalTags(params),
    collaboration.listConversationComments({ ...params, limit: 100, order: "newest" }),
    assignedOnly
      ? Promise.resolve(ok<MailAssignableUser[]>([]))
      : collaboration.listAssignableUsers({
          context: params.context,
          mailboxId: params.mailboxId,
          limit: 200,
        }),
    collaboration.listActivity({ ...params, limit: 30 }),
    reminders.getConversationReminder(params),
    conversationKeeps.getConversationKeep(params),
    conversationReferences.listConversationReferences(params),
    conversationSummaries.getConversationSummary(params),
    drafts.listConversationDrafts({ ...params, limit: 20 }),
  ]);

  return {
    detailMessages: detailResult.ok ? detailResult.data.map(workspaceMessage) : [],
    conversationRowState: rowStateResult.ok ? rowStateResult.data : null,
    conversationSummary: summaryResult.ok ? summaryResult.data : null,
    conversationDrafts: draftsResult.ok ? draftsResult.data : [],
    detailError: !detailResult.ok ? errorMessage(detailResult.error) : !rowStateResult.ok ? errorMessage(rowStateResult.error) : null,
    collaborationState: stateResult.ok ? stateResult.data : null,
    conversationLocalTags: tagResult.ok ? tagResult.data : null,
    comments: commentsResult.ok ? commentsResult.data.items : [],
    commentsCursor: commentsResult.ok ? commentsResult.data.nextCursor : null,
    assignableUsers: usersResult.ok ? usersResult.data : [],
    activity: activityResult.ok ? activityResult.data.items : [],
    reminder: reminderResult.ok ? reminderResult.data : null,
    keep: keepResult.ok ? keepResult.data : null,
    collaborationError: !keepResult.ok
      ? errorMessage(keepResult.error)
      : !stateResult.ok
        ? errorMessage(stateResult.error)
        : !tagResult.ok
          ? errorMessage(tagResult.error)
          : null,
    detailErrors: {
      collaboration: stateResult.ok ? null : errorMessage(stateResult.error),
      tags: tagResult.ok ? null : errorMessage(tagResult.error),
      comments: commentsResult.ok ? null : errorMessage(commentsResult.error),
      assignableUsers: usersResult.ok ? null : errorMessage(usersResult.error),
      activity: activityResult.ok ? null : errorMessage(activityResult.error),
      reminder: reminderResult.ok ? null : errorMessage(reminderResult.error),
      keep: keepResult.ok ? null : errorMessage(keepResult.error),
      reference: referenceResult.ok ? null : errorMessage(referenceResult.error),
      summary: summaryResult.ok ? null : errorMessage(summaryResult.error),
      drafts: draftsResult.ok ? null : errorMessage(draftsResult.error),
    },
    selectedReference: referenceResult.ok
      ? ((referenceResult.data.find((reference) => reference.role === "primary") ?? referenceResult.data[0])?.value ?? null)
      : null,
  };
};

export type MailConversationDetailData = MailSelectionDetail & {
  conversationId: string;
  localTags: LocalTag[];
  selectedSubject: string;
};

export const loadMailboxConversationDetail = async ({
  ...params
}: {
  context: MailRequestContext;
  mailboxId: string;
  conversationId: string;
  preferredFolderId?: string | null;
  includeSummaries?: boolean;
  locale?: string | null;
}): Promise<MailConversationDetailData | null> => {
  const context = forMailboxView(params.context);
  const permission = await requireMailboxAccess(context, params.mailboxId, "read");
  if (!permission.ok) return null;
  // Mailbox-wide visibility alone does not check conversation existence or mailbox ownership.
  const conversation = await messages.listConversationMessages({
    context,
    mailboxId: params.mailboxId,
    conversationId: params.conversationId,
    limit: 1,
  });
  if (!conversation.ok) return null;
  const [detail, availableTags] = await Promise.all([
    loadConversationDetails({ ...params, context }, permission.data),
    localTags.listLocalTags(context, params.mailboxId),
  ]);
  const availableTagsError = availableTags.ok ? null : localizeMailError(availableTags.error, params.locale).message;
  return {
    ...detail,
    conversationId: params.conversationId,
    collaborationError: detail.collaborationError ?? availableTagsError,
    detailErrors: { ...detail.detailErrors, tags: detail.detailErrors.tags ?? availableTagsError },
    localTags: availableTags.ok ? availableTags.data : [],
    selectedSubject: detail.detailMessages.at(-1)?.subject ?? "",
  };
};

const loadSelectionDetail = async (params: {
  context: MailRequestContext;
  access: MailboxAccess;
  mailboxId: string;
  conversationId: string | null;
  messageId: string | null;
  preferredFolderId?: string | null;
  includeSummaries?: boolean;
  locale?: string | null;
}): Promise<MailSelectionDetail> => {
  if (params.conversationId) {
    return await loadConversationDetails(
      {
        context: params.context,
        mailboxId: params.mailboxId,
        conversationId: params.conversationId,
        preferredFolderId: params.preferredFolderId,
        includeSummaries: params.includeSummaries,
        locale: params.locale,
      },
      params.access,
    );
  }
  if (!params.messageId) return EMPTY_SELECTION_DETAIL;

  const detail = await messages.getMessage({
    context: params.context,
    mailboxId: params.mailboxId,
    messageId: params.messageId,
  });
  return detail.ok
    ? { ...EMPTY_SELECTION_DETAIL, detailMessages: [workspaceMessage(detail.data)] }
    : { ...EMPTY_SELECTION_DETAIL, detailError: localizeMailError(detail.error, params.locale).message };
};

const loadListItems = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  folderId: string | null;
  activeView: ConversationView | null;
  savedView: SavedConversationView | null;
  listMode: MailListMode;
  searchExpression: MailSearchExpression | null;
  searchSort: "relevance" | "newest";
  excludedFolderIds: readonly string[];
  cursor?: string;
}): Promise<MailListPage> => {
  const activeViewExpression = (): MailSearchExpression => {
    const notSnoozed: MailSearchExpression = { type: "snoozed", value: false };
    if (params.activeView === "needs_action")
      return { type: "and", expressions: [{ type: "work_status", value: "needs_action" }, notSnoozed] };
    if (params.activeView === "mine")
      return {
        type: "and",
        expressions: [{ type: "assigned_to_me" }, { type: "not", expression: { type: "work_status", value: "done" } }, notSnoozed],
      };
    if (params.activeView === "unassigned")
      return {
        type: "and",
        expressions: [{ type: "assignee", userId: null }, { type: "not", expression: { type: "work_status", value: "done" } }, notSnoozed],
      };
    if (params.activeView === "waiting") return { type: "and", expressions: [{ type: "work_status", value: "waiting" }, notSnoozed] };
    if (params.activeView === "done") return { type: "work_status", value: "done" };
    if (params.activeView === "kept") return { type: "kept" };
    if (params.activeView === "snoozed") return { type: "snoozed", value: true };
    return { type: "all" };
  };
  const messageModeExpression =
    params.searchExpression ??
    params.savedView?.filter.expression ??
    (params.folderId ? { type: "folder_id" as const, folderId: params.folderId } : activeViewExpression());
  // Send problems has no search condition: it lists the messages whose send needs attention.
  const sendProblems = !params.searchExpression && !params.savedView && !params.folderId && params.activeView === "send_problems";

  if (params.searchExpression || params.listMode === "messages") {
    const openOnly = await messages.listingOpenOnly({
      mailboxId: params.mailboxId,
      view: params.activeView,
      status: null,
      expression: messageModeExpression,
      folderId: params.folderId,
    });
    // All mail and folders count from the cached workspace counts; only a search or saved view counts its own condition.
    const rule = { openOnly, expression: params.searchExpression ?? params.savedView?.filter.expression ?? null };
    const result = await search.searchMessages({
      context: params.context,
      mailboxId: params.mailboxId,
      request: {
        expression: openOnly ? withOpenWork(messageModeExpression) : messageModeExpression,
        sort: params.searchExpression ? params.searchSort : (params.savedView?.filter.sort ?? "newest"),
        cursor: params.cursor,
        limit: 50,
      },
      groupByConversation: params.listMode === "conversations",
      excludedFolderIds: params.excludedFolderIds,
      sendProblems,
      aggregatedView: !params.searchExpression && !params.savedView && isAggregatedListing(params.folderId, params.activeView),
    });
    if (!result.ok) {
      return { items: [], nextCursor: null, error: params.searchExpression || params.savedView ? "search_failed" : "load_failed", ...rule };
    }
    const items = result.data.items.map((item) => searchHitToListItem(item, params.listMode));
    return attachRowDetails(params.context, params.mailboxId, items, result.data.nextCursor, rule);
  }

  if (params.savedView) {
    const result = await savedViews.listSavedViewConversations({
      context: params.context,
      mailboxId: params.mailboxId,
      viewId: params.savedView.id,
      cursor: params.cursor,
      limit: 50,
    });
    const expression = params.savedView.filter.expression;
    if (!result.ok) return { items: [], nextCursor: null, error: "search_failed", openOnly: false, expression };
    const items = result.data.items.map(conversationToListItem);
    return attachRowDetails(params.context, params.mailboxId, items, result.data.nextCursor, {
      openOnly: result.data.openOnly,
      expression,
    });
  }

  const result = await messages.listConversations({
    context: params.context,
    mailboxId: params.mailboxId,
    folderId: params.folderId,
    excludedFolderIds: params.excludedFolderIds,
    view: params.activeView,
    cursor: params.cursor,
    limit: 50,
  });
  if (!result.ok) return { items: [], nextCursor: null, error: "load_failed", openOnly: false, expression: null };
  const items = result.data.items.map(conversationToListItem);
  return attachRowDetails(params.context, params.mailboxId, items, result.data.nextCursor, {
    openOnly: result.data.openOnly,
    expression: null,
  });
};

/** Assigned to me's group counts from the cached view counts, never from the page: later pages keep the same headings. */
const loadAssignedGroups = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  countsBy: number;
}): Promise<MailAssignedGroups | null> => {
  try {
    const counts = await messages.getMailboxConversationCountsBy({
      context: params.context,
      mailboxId: params.mailboxId,
      until: params.countsBy,
    });
    if (!counts.ok || !counts.data) return null;
    const waiting = Math.min(counts.data.mineWaiting, counts.data.views.mine);
    return { needsAction: counts.data.views.mine - waiting, waiting };
  } catch (error) {
    log.warn("Failed to count the groups of a Mail Assigned to me list", {
      mailboxId: params.mailboxId,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
};

/**
 * The done conversations a work list leaves out, once it reached its end. All mail and folders read them from the
 * cached workspace counts; a search, tag, filter or saved view counts them once, bounded like a ranked search.
 */
const loadHiddenDone = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  folderId: string | null;
  list: MailListPage;
  excludedFolderIds: readonly string[];
  countsBy: number;
}): Promise<MailHiddenDone | null> => {
  if (!params.list.openOnly || params.list.error || params.list.nextCursor !== null) return null;
  try {
    if (params.list.expression) {
      const counted = await search.countDoneConversations({
        context: params.context,
        mailboxId: params.mailboxId,
        expression: params.list.expression,
        excludedFolderIds: params.excludedFolderIds,
      });
      return counted.ok ? counted.data : { count: null, more: false };
    }
    const counts = await messages.getMailboxConversationCountsBy({
      context: params.context,
      mailboxId: params.mailboxId,
      until: params.countsBy,
    });
    if (!counts.ok || !counts.data) return { count: null, more: false };
    return { count: params.folderId ? (counts.data.doneByFolder[params.folderId] ?? 0) : counts.data.views.done, more: false };
  } catch (error) {
    log.warn("Failed to count the done conversations a Mail list leaves out", {
      mailboxId: params.mailboxId,
      error: error instanceof Error ? error.message : String(error),
    });
    return { count: null, more: false };
  }
};

/** A workspace URL after its public IDs were resolved: resource parameters and search conditions carry internal IDs. */
export type MailWorkspaceRequest = { requestUrl: URL; search: ResolvedMailSearchRoute; publicSearch: ResolvedMailSearchRoute };

/**
 * Resolves the public IDs of a browser workspace URL once, for the SSR page and the workspace-route API alike.
 * Returns null when a saved view or folder parameter is not part of this mailbox; a conversation or message that is
 * not opens the view without it. A folder or tag condition whose folder or
 * tag no longer exists matches nothing, so a stale search link still opens and shows no results.
 * This runs before access checks, so a folder an assigned-only reader cannot see resolves and lists nothing while an
 * unknown one returns null: the difference reveals only that the folder ID exists, never its name or content.
 */
export const resolveWorkspaceRequest = async (publicUrl: URL, mailboxId: string): Promise<MailWorkspaceRequest | null> => {
  const requestUrl = new URL(publicUrl);
  const resources = [
    ["savedView", "savedViews"],
    ["folder", "folders"],
    ["conversation", "conversations"],
    ["message", "messages"],
  ] as const;
  for (const [name, table] of resources) {
    const shortId = requestUrl.searchParams.get(name);
    if (shortId === null) continue;
    const id = await publicResources.resolveMailboxPublicId(table, mailboxId, shortId);
    // A selection that no longer exists opens the view without it, exactly like one the reader may no longer see,
    // for example after an assignment ended; the page data drops the hidden one.
    if (!id && (name === "conversation" || name === "message")) {
      requestUrl.searchParams.delete(name);
      continue;
    }
    if (!id) return null;
    requestUrl.searchParams.set(name, id);
  }
  requestUrl.searchParams.delete(MAIL_SEARCH_PARAMETER);
  const search = resolveMailSearchRoute(publicUrl);
  if (!search.expression) return { requestUrl, search, publicSearch: search };
  const references = mailSearchReferences(search.expression);
  const [folders, tags] = await Promise.all([
    publicResources.resolveExistingMailboxPublicIds(
      "folders",
      mailboxId,
      references.flatMap((reference) => (reference.type !== "local_tag_id" ? [reference.folderId] : [])),
    ),
    publicResources.resolveExistingMailboxPublicIds(
      "tags",
      mailboxId,
      references.flatMap((reference) => (reference.type === "local_tag_id" ? [reference.tagId] : [])),
    ),
  ]);
  const expression = replaceMailSearchReferences(search.expression, (reference) => {
    const id = reference.type !== "local_tag_id" ? folders.get(reference.folderId) : tags.get(reference.tagId);
    if (!id) return MAIL_SEARCH_MATCHES_NOTHING;
    return reference.type !== "local_tag_id" ? { ...reference, folderId: id } : { ...reference, tagId: id };
  });
  return { requestUrl, search: { ...search, expression }, publicSearch: search };
};

export type MailboxListView = Pick<
  MailboxPageData,
  | "mailbox"
  | "permission"
  | "access"
  | "savedViews"
  | "scheduledMode"
  | "scheduledPage"
  | "scheduledError"
  | "draftsMode"
  | "draftsPage"
  | "draftsError"
  | "eventsMode"
  | "eventsPage"
  | "eventsError"
  | "activeView"
  | "savedViewId"
  | "listMode"
  | "folderId"
  | "query"
  | "search"
  | "listItems"
  | "listPeople"
  | "listCursor"
  | "nextListCursor"
  | "listError"
  | "hiddenDone"
  | "listOpenOnly"
  | "assignedGroups"
  | "listTitle"
> & { scheduledCount?: number };

type MailboxListParams = {
  context: MailRequestContext;
  mailboxId: string;
  requestUrl: URL;
  search: ResolvedMailSearchRoute;
  publicSearch: ResolvedMailSearchRoute;
  listMode?: MailListMode;
  locale?: string | null;
  /** Until when (epoch ms) the list waits for cold counts; the loaders set it once per request. */
  countsBy?: number;
};

/**
 * The feed's first page and the people its Person chip offers. Both need the collaboration read permission, so a
 * person who sees only assigned conversations gets the feed's refusal as its error.
 */
const loadEventsPage = async (
  context: MailRequestContext,
  mailboxId: string,
  filter: MailEventsFilter,
): Promise<Result<MailEventsPage>> => {
  const [page, people] = await Promise.all([
    collaboration.listActivity({
      context,
      mailboxId,
      limit: MAIL_EVENTS_PAGE_SIZE,
      kinds: mailEventsKinds(filter),
      actorId: filter.actorId,
      mine: filter.mine,
    }),
    collaboration.listAssignableUsers({ context, mailboxId, limit: MAIL_EVENTS_PEOPLE_LIMIT }),
  ]);
  if (!page.ok) return page;
  return ok({
    ...page.data,
    filter,
    people: people.ok
      ? people.data.map((person) => ({ id: person.id, displayName: person.displayName, avatarHash: person.avatarHash, type: person.type }))
      : [],
  });
};

/**
 * Which counts of the cached snapshot a route shows: the groups of Assigned to me (its tab without a search, in the
 * conversation list) and the done conversations a folder or All mail leaves out (no search or saved view, whose done
 * count is a search of its own). The snapshot and the browser's later ask for pending counts follow the same rule.
 */
export const workspaceRouteCounts = (requestUrl: URL, search: Pick<ResolvedMailSearchRoute, "expression" | "error">) => {
  const plainList =
    !search.expression && !search.error && requestUrl.searchParams.get("scheduled") !== "1" && !isMailEventsRoute(requestUrl);
  return {
    groups: plainList && requestUrl.searchParams.get("view") === "mine",
    doneLeftOut: plainList && !requestUrl.searchParams.get("savedView"),
  };
};

const buildMailboxListView = async (
  params: MailboxListParams,
  folderResult: Awaited<ReturnType<typeof messages.listWorkspaceFolders>>,
  savedViewResult: Awaited<ReturnType<typeof savedViews.listSavedConversationViews>>,
): Promise<Omit<MailboxListView, "mailbox" | "permission" | "access" | "savedViews">> => {
  const t = workspaceMessages.resolve([params.locale ?? "en"]).t;
  const scheduledMode = params.requestUrl.searchParams.get("scheduled") === "1";
  // Events is a tab like a view, so it excludes folder, saved view, and search as views do.
  const eventsMode = !scheduledMode && isMailEventsRoute(params.requestUrl);
  const parsedView = conversationViewSchema.safeParse(params.requestUrl.searchParams.get("view") ?? undefined);
  const activeView = parsedView.success ? parsedView.data : null;
  const savedViewId = activeView || eventsMode ? null : optionalUuidSearchParam(params.requestUrl, "savedView");
  const resolvedSearch = params.search;
  const { query, expression: searchExpression, sort: searchSort } = resolvedSearch;
  const listCursor = params.requestUrl.searchParams.get("cursor");
  const folders = folderResult.ok ? folderResult.data : [];
  const folderId =
    activeView || savedViewId || eventsMode
      ? null
      : (optionalUuidSearchParam(params.requestUrl, "folder") ??
        (params.requestUrl.searchParams.get("inbox") === "1" ? (mailInbox(folders)?.id ?? null) : null));
  const activeSavedView = savedViewResult.ok ? (savedViewResult.data.find((view) => view.id === savedViewId) ?? null) : null;
  const listMode = params.listMode ?? "conversations";
  const activeFolder = folders.find((folder) => folder.id === folderId);
  const fields = parseMailQuickSearchFields(params.requestUrl);
  const draftsMode =
    !scheduledMode &&
    (!searchExpression || (query.length > 0 && Bun.deepEquals(searchExpression, simpleMailSearchExpression(query, fields)))) &&
    !resolvedSearch.error &&
    !!activeFolder &&
    messages.isEffectiveDraftsFolder(activeFolder, folders);
  const excludedFolderIds = mailListingExcludesTrashAndJunk({
    viewFolderId: folderId,
    activeView,
    hasSearch: !!searchExpression,
    hasSavedView: !!activeSavedView,
    scheduledMode,
  })
    ? folders.filter((folder) => folder.role === "trash" || folder.role === "junk").map((folder) => folder.id)
    : [];
  const [list, scheduledPageResult, draftsPageResult, eventsPageResult] = await Promise.all([
    scheduledMode || draftsMode || eventsMode
      ? Promise.resolve({ items: [], nextCursor: null, error: null })
      : resolvedSearch.error
        ? Promise.resolve({
            items: [],
            nextCursor: null,
            error: "invalid_search" as const,
          })
        : loadListItems({
            context: params.context,
            mailboxId: params.mailboxId,
            folderId,
            activeView,
            savedView: activeSavedView,
            listMode,
            searchExpression,
            searchSort,
            excludedFolderIds,
            cursor: listCursor ?? undefined,
          }),
    scheduledMode
      ? scheduledSends.listScheduledSends({
          context: params.context,
          mailboxId: params.mailboxId,
          cursor: listCursor ?? undefined,
          limit: 50,
        })
      : Promise.resolve(null),
    draftsMode
      ? drafts.listDraftFolder({
          context: params.context,
          mailboxId: params.mailboxId,
          search: { query, fields },
          cursor: listCursor ?? undefined,
          limit: 50,
        })
      : Promise.resolve(null),
    eventsMode ? loadEventsPage(params.context, params.mailboxId, readMailEventsFilter(params.requestUrl)) : Promise.resolve(null),
  ]);
  // The same listing the service sorts by group: the Assigned to me tab without a search or another list mode.
  const grouped = workspaceRouteCounts(params.requestUrl, resolvedSearch).groups && listMode === "conversations";
  const countsBy = params.countsBy ?? Date.now() + FIRST_RENDER_COUNT_WAIT_MS;
  const [hiddenDone, assignedGroups] = await Promise.all([
    "openOnly" in list
      ? loadHiddenDone({ context: params.context, mailboxId: params.mailboxId, folderId, list, excludedFolderIds, countsBy })
      : null,
    grouped && !list.error ? loadAssignedGroups({ context: params.context, mailboxId: params.mailboxId, countsBy }) : null,
  ]);
  return {
    scheduledMode,
    ...(scheduledPageResult?.ok ? { scheduledCount: scheduledPageResult.data.total } : {}),
    scheduledPage: scheduledPageResult?.ok ? scheduledPageResult.data : null,
    scheduledError:
      scheduledPageResult && !scheduledPageResult.ok ? localizeMailError(scheduledPageResult.error, params.locale).message : null,
    draftsMode,
    draftsPage: draftsPageResult?.ok ? draftsPageResult.data : null,
    draftsError: draftsPageResult && !draftsPageResult.ok ? localizeMailError(draftsPageResult.error, params.locale).message : null,
    eventsMode,
    eventsPage: eventsPageResult?.ok ? eventsPageResult.data : null,
    eventsError: eventsPageResult && !eventsPageResult.ok ? localizeMailError(eventsPageResult.error, params.locale).message : null,
    activeView,
    savedViewId,
    listMode,
    folderId,
    query,
    search: params.publicSearch,
    listItems: list.items,
    listPeople: ("people" in list && list.people) || {},
    listCursor,
    nextListCursor: list.nextCursor,
    listError: list.error,
    hiddenDone,
    listOpenOnly: "openOnly" in list && list.openOnly,
    assignedGroups,
    listTitle: scheduledMode
      ? t.scheduled
      : eventsMode
        ? t.events
        : resolvedSearch.error
          ? t.search
          : searchExpression
            ? query
              ? t.resultsFor({ query })
              : t.filteredSearch
            : activeView
              ? t.view({ view: activeView })
              : (activeSavedView?.name ?? (activeFolder ? mailFolderNames(params.locale ?? "en")(activeFolder) : t.allMail)),
  };
};

export const loadMailboxListView = async (listParams: MailboxListParams): Promise<Result<MailboxListView>> => {
  // cold counts may hold the list only for a fixed wait from the start of the request
  const params = { ...listParams, context: forMailboxView(listParams.context), countsBy: Date.now() + FIRST_RENDER_COUNT_WAIT_MS };
  const permission = await requireMailboxAccess(params.context, params.mailboxId, "read");
  if (!permission.ok) return fail(permission.error);
  const [mailboxResult, folderResult, savedViewResult] = await Promise.all([
    mailboxes.getMailbox(params.context, params.mailboxId),
    messages.listWorkspaceFolders(params.context, params.mailboxId),
    savedViews.listSavedConversationViews({ context: params.context, mailboxId: params.mailboxId }),
  ]);
  if (!mailboxResult.ok) return fail(mailboxResult.error);
  return ok({
    ...(await buildMailboxListView(params, folderResult, savedViewResult)),
    mailbox: mailboxResult.data,
    permission: permission.data.permission,
    access: { scope: permission.data.scope, permission: permission.data.permission },
    savedViews: savedViewResult.ok ? savedViewResult.data : [],
  });
};

/** The mailbox's own sidebar beside its Code page: folders, counts, and the person's access, without any list. */
export type MailboxCodePageData = {
  mailbox: Mailbox;
  access: MailboxAccess;
  folders: MailFolderView[];
  viewCounts: ConversationViewCounts;
  scheduledCount: number;
  receivingAddress: string | null;
};

export const loadMailboxCodePageData = async (context: MailRequestContext, mailboxId: string): Promise<Result<MailboxCodePageData>> => {
  const access = await requireMailboxAccess(context, mailboxId, "read");
  if (!access.ok) return fail(access.error);
  const [mailbox, folders, viewCounts, scheduledCount, receivingAddress] = await Promise.all([
    mailboxes.getMailbox(context, mailboxId),
    messages.listFolders(context, mailboxId),
    // the workspace's cached snapshot: every step of the Code page (history day, entry, run) is a page load of its own
    messages.getConversationViewCounts({ context, mailboxId, cached: true }),
    scheduledSends.countScheduledSends({ context, mailboxId }),
    mailboxes.getMailboxReceivingAddress(mailboxId),
  ]);
  if (!mailbox.ok) return fail(mailbox.error);
  return ok({
    mailbox: mailbox.data,
    access: access.data,
    // CountRefreshBusy propagates to the page so contention renders 503 instead of misleading zero badges.
    folders: folders.ok ? folders.data : [],
    viewCounts: viewCounts.ok ? viewCounts.data : EMPTY_VIEW_COUNTS,
    scheduledCount: scheduledCount.ok ? scheduledCount.data : 0,
    receivingAddress,
  });
};

/**
 * The drag's people for a page load, or null. A failed or throwing lookup leaves the page working without them: the
 * drag then offers no people, and the assignment search still works.
 */
export const loadDropAssigneesOrNull = async (
  load: () => Promise<Result<MailDropAssignees>>,
  mailboxId: string,
): Promise<MailDropAssignees | null> => {
  try {
    const result = await load();
    if (result.ok) return result.data;
    log.warn("Failed to load the drag's people", { mailboxId, code: result.error.code });
  } catch (error) {
    log.warn("Failed to load the drag's people", { mailboxId, error: error instanceof Error ? error.message : String(error) });
  }
  return null;
};

export const loadMailboxPageData = async (pageParams: {
  context: MailRequestContext;
  mailboxId: string;
  requestUrl: URL;
  search: ResolvedMailSearchRoute;
  publicSearch: ResolvedMailSearchRoute;
  listMode?: MailListMode;
  includeSummaries?: boolean;
  locale?: string | null;
  /**
   * "keep": the browser already holds the drag's people for this mailbox, so a reload of the same mailbox skips them
   * and answers null; the first load and a mailbox switch load them ("load", the default).
   */
  dropAssignees?: "load" | "keep";
  /**
   * "load": the mails per day in `timeZone` when the cache holds them; the page never waits for a count. Without it the answer leaves them out (null).
   */
  receivedPerDay?: "load" | "keep";
  timeZone?: string;
}): Promise<Result<MailboxPageData>> => {
  // cold counts may hold the page only for a fixed wait from the start of the request
  const params = { ...pageParams, context: forMailboxView(pageParams.context), countsBy: Date.now() + FIRST_RENDER_COUNT_WAIT_MS };
  const permission = await requireMailboxAccess(params.context, params.mailboxId, "read");
  if (!permission.ok) return fail(permission.error);

  let initialLiveCursor: string | null = null;
  try {
    initialLiveCursor = await mailLive.cursor();
  } catch (error) {
    log.warn("Failed to capture the initial Mail live cursor", {
      mailboxId: params.mailboxId,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  const folders = messages.listFolders(params.context, params.mailboxId);
  const saved = savedViews.listSavedConversationViews({ context: params.context, mailboxId: params.mailboxId });
  // The list needs folders and saved views, but not identities, counts, tags or the receiving address.
  const list = Promise.all([folders, saved]).then(([folderResult, savedViewResult]) =>
    buildMailboxListView(params, folderResult, savedViewResult),
  );

  const [
    mailboxResult,
    folderResult,
    identityResult,
    viewCountsResult,
    savedViewResult,
    localTagResult,
    scheduledCountResult,
    receivingAddress,
    listView,
    viewPreference,
    workspacePreference,
    doneTodayCounts,
    dropAssigneesResult,
    receivedPerDay,
  ] = await Promise.all([
    mailboxes.getMailbox(params.context, params.mailboxId),
    folders,
    senderIdentities.listSenderIdentities(params.context, params.mailboxId),
    messages.getConversationViewCountsBy({ context: params.context, mailboxId: params.mailboxId, until: params.countsBy }),
    saved,
    localTags.listLocalTags(params.context, params.mailboxId),
    scheduledSends.countScheduledSends({
      context: params.context,
      mailboxId: params.mailboxId,
    }),
    mailboxes.getMailboxReceivingAddress(params.mailboxId),
    list,
    getMailboxViewPreference(params.context, params.mailboxId),
    getMailboxWorkspacePreference(params.context, params.mailboxId),
    getMailboxDoneTodayCounts(params.context, params.mailboxId),
    permission.data.scope === "mailbox" && permission.data.permission !== "read" && pageParams.dropAssignees !== "keep"
      ? loadDropAssigneesOrNull(
          () => collaboration.listDropAssignees({ context: params.context, mailboxId: params.mailboxId }),
          params.mailboxId,
        )
      : null,
    // only from the cache: the page never waits for a year count
    pageParams.receivedPerDay === "load" && pageParams.timeZone
      ? peekReceivedPerDay({ mailboxId: params.mailboxId, access: permission.data, timeZone: pageParams.timeZone })
      : null,
  ]);
  if (!mailboxResult.ok) return fail(mailboxResult.error);
  if (!viewPreference.ok) return viewPreference;
  if (!workspacePreference.ok) return workspacePreference;
  if (!doneTodayCounts.ok) return doneTodayCounts;

  const { scheduledMode, draftsMode, folderId } = listView;
  let selectedConversationId = optionalUuidSearchParam(params.requestUrl, "conversation");
  let selectedMessageId = optionalUuidSearchParam(params.requestUrl, "message");
  if (selectedConversationId && !(await requireVisibleConversation(permission.data, selectedConversationId)).ok)
    selectedConversationId = null;
  if (selectedMessageId && !(await requireVisibleMessages(permission.data, [selectedMessageId])).ok) selectedMessageId = null;
  const selectedListItem = listView.listItems.find((item) =>
    item.selectionKind === "message" ? item.id === selectedMessageId : item.conversationId === selectedConversationId,
  );
  const preferredFolderId = selectedListItem?.sourceFolderId ?? folderId;
  // The Events tab keeps the reader: a click on an event opens its conversation beside the feed.
  const selection =
    scheduledMode || draftsMode
      ? EMPTY_SELECTION_DETAIL
      : await loadSelectionDetail({
          context: params.context,
          access: permission.data,
          mailboxId: params.mailboxId,
          conversationId: selectedConversationId,
          messageId: selectedMessageId,
          preferredFolderId,
          includeSummaries: params.includeSummaries,
          locale: params.locale,
        });

  const selectedSubject = selection.detailMessages.at(-1)?.subject || selectedListItem?.subject || "";

  return ok({
    ...listView,
    mailbox: mailboxResult.data,
    receivingAddress,
    viewPreference: viewPreference.data,
    workspacePreference: workspacePreference.data,
    doneTodayCounts: doneTodayCounts.data,
    permission: permission.data.permission,
    access: { scope: permission.data.scope, permission: permission.data.permission },
    initialLiveCursor,
    folders: folderResult.ok ? folderResult.data : [],
    identities: identityResult.ok ? identityResult.data : [],
    scheduledCount: listView.scheduledPage ? listView.scheduledPage.total : scheduledCountResult.ok ? scheduledCountResult.data : 0,
    localTags: localTagResult.ok ? localTagResult.data : [],
    dropAssignees: dropAssigneesResult ?? null,
    receivedPerDay,
    savedViews: savedViewResult.ok ? savedViewResult.data : [],
    viewCounts: viewCountsResult.ok && viewCountsResult.data ? viewCountsResult.data : EMPTY_VIEW_COUNTS,
    ...(viewCountsResult.ok && !viewCountsResult.data ? { viewCountsPending: true as const } : {}),
    selectedConversationId,
    selectedMessageId,
    ...selection,
    selectedSubject,
  });
};
