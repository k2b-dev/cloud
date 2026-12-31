import { sql } from "@k2b/cloud";
import { authorizedId } from "@k2b/cloud/server";
import { type StoredActor, serviceAccounts } from "@k2b/cloud/services";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { convert } from "html-to-text";
import { z } from "zod";
import type { ConversationView, ConversationWorkStatus, FolderDisplay, MailSearchExpression } from "../contracts";
import { FILING_FOLDER_ROLES, isAggregatedListing, mailListingOpenOnly, mailSearchOpenWorkTerms } from "../folder-display-rules";
import { messageHasSource } from "../message-repair-indexes";
import type { MailSecurityAssessment } from "../security-contracts";
import {
  admitConversations,
  conversationRule,
  conversationVisibleTo,
  draftVisibleTo,
  type MailboxAccess,
  mailboxStillOpen,
  messageVisibleTo,
  requireMailboxAccess,
  requireVisibleConversation,
} from "./access";
import { attachmentMimeOrder } from "./attachment-order";
import { type MailRequestContext, personalPrincipal } from "./auth";
import { type MailObject, readableMailObject } from "./blob-objects";
import { isUnassignedConversation, type LapsedAssignee, listLapsedAssignees } from "./collaborators";
import {
  type ConversationCursorGroup,
  type ConversationCursorScope,
  decodeConversationCursor,
  encodeConversationCursor,
} from "./conversation-cursor";
import { isKeptConversation, isKeptMessage } from "./conversation-keep-rules";
import { hasSendProblem, isUnsentOutboundMessage } from "./conversation-timeline";
import { resolveMailExecution } from "./execution";
import {
  type AggregatedViewScope,
  type FolderDisplayState,
  folderDisplayStates,
  loadAggregatedViewScope,
  staysInAggregatedViews,
} from "./folder-display";
import { FOLLOW_UP_VIEWS, isFollowUpConversation, isOpenConversation } from "./follow-up-scope";
import { listParticipantsQuery, mapListParticipants } from "./list-participants";
import { mailingListMetadata } from "./mailing-list-metadata";
import type { OpenRange } from "./message-blobs";
import { parseMessageProtocolFacts } from "./message-protocol";
import { missingMessageTextSql, repairMessageText } from "./message-text-repair";
import {
  areAttachmentsStored,
  attachmentsNotLoaded,
  isMessageTextStored,
  type MessageAttachmentsState,
  messageAttachmentsState,
  readableHydrationStatus,
} from "./message-text-state";
import { OUTBOX_MAX_ATTEMPTS } from "./outbound-delivery";
import { type MessageRemoteContent, resolveMessagesRemoteContent } from "./remote-content";
import { assessMessages, attachmentsBlocked, messageLinksDisabled } from "./security";
import { cachedConversationViewCounts, cachedConversationViewCountsBy } from "./view-count-cache";
import { type MailboxConversationCounts, queryConversationViewCounts } from "./view-count-query";

type DateCursor = { version: 1; date: string; id: string };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const encodeCursor = (cursor: DateCursor): string => Buffer.from(JSON.stringify(cursor)).toString("base64url");

const decodeCursor = (value: string | undefined): Result<DateCursor | null> => {
  if (!value) return ok(null);
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Partial<DateCursor>;
    if (
      parsed.version !== 1 ||
      typeof parsed.date !== "string" ||
      !Number.isFinite(Date.parse(parsed.date)) ||
      typeof parsed.id !== "string" ||
      !UUID_PATTERN.test(parsed.id)
    ) {
      return fail(err.badInput("Invalid pagination cursor"));
    }
    return ok(parsed as DateCursor);
  } catch {
    return fail(err.badInput("Invalid pagination cursor"));
  }
};

const parseJsonArray = <T>(value: T[] | string): T[] => (typeof value === "string" ? (JSON.parse(value) as T[]) : value);
const parseDeliveryRecipients = (value: Record<string, unknown> | string | null): { accepted: string[]; rejected: string[] } => {
  if (!value) return { accepted: [], rejected: [] };
  try {
    const parsed = typeof value === "string" ? (JSON.parse(value) as Record<string, unknown>) : value;
    const addresses = (key: "accepted" | "rejected") =>
      Array.isArray(parsed[key]) ? parsed[key].filter((address): address is string => typeof address === "string") : [];
    return { accepted: addresses("accepted"), rejected: addresses("rejected") };
  } catch {
    return { accepted: [], rejected: [] };
  }
};
const toIso = (value: Date | string): string => (value instanceof Date ? value : new Date(value)).toISOString();

export type MailFolderView = FolderDisplayState & {
  id: string;
  parentId: string | null;
  name: string;
  role: string;
  providerRole: string;
  configuredRole: string | null;
  selectable: boolean;
  /** The folder's own display; `effectiveDisplay` also applies its parents'. */
  display: FolderDisplay;
  namespaceKinds: Array<"personal" | "other_users" | "shared">;
  discoveryState: "active" | "missing" | "ambiguous";
  missingSince: string | null;
  syncStatus: string;
  total: number;
  unread: number;
};

type FolderRoles = Pick<MailFolderView, "providerRole" | "configuredRole">;

/**
 * Whether sync treats this folder as the Drafts folder (see `isEffectiveDraftsFolder` in sync-runtime): the
 * folder an administrator mapped as Drafts, otherwise the provider's Drafts folder. Sync hands that folder
 * to the draft projection instead of message placements, so Mail lists the mailbox's drafts there.
 */
export const isEffectiveDraftsFolder = (folder: FolderRoles, folders: FolderRoles[]): boolean =>
  folder.configuredRole === "drafts" ||
  (folder.providerRole === "drafts" && !folders.some((candidate) => candidate.configuredRole === "drafts"));

type ListingFolder = Omit<MailFolderView, "unread" | "total">;

export const listFolders = (context: MailRequestContext, mailboxId: string) => readFolders(context, mailboxId, "sidebar");

/** Switching lists keeps the sidebar. Only the folder roles and display rules can affect the new page. */
export const listWorkspaceFolders = (context: MailRequestContext, mailboxId: string) => readFolders(context, mailboxId, "listing");

function readFolders(context: MailRequestContext, mailboxId: string, mode: "sidebar"): Promise<Result<MailFolderView[]>>;
function readFolders(context: MailRequestContext, mailboxId: string, mode: "listing"): Promise<Result<ListingFolder[]>>;
async function readFolders(context: MailRequestContext, mailboxId: string, mode: "sidebar" | "listing"): Promise<Result<ListingFolder[]>> {
  // The folder projection is local, including when synchronization is paused.
  const access = await requireMailboxAccess(context, mailboxId, "read");
  if (!access.ok) return access;
  const visibility = access.data;
  // Assigned-only access hides empty folders. Test for one visible placement even without the
  // sidebar, never count all the messages of a mailbox just to navigate to a different folder.
  const sidebar = mode === "sidebar";
  const checkContents = sidebar || visibility.scope === "assigned";
  const totals = checkContents
    ? sql`
    LEFT JOIN LATERAL (
      SELECT ${sidebar ? sql`COUNT(*)::int` : sql`1`} AS total
      FROM mail.message_placements placement
      WHERE placement.folder_id = f.id
        AND placement.deleted_at IS NULL
        AND ${messageVisibleTo(visibility, sql`placement.message_id`)}
      LIMIT 1
    ) placement_counts ON true
  `
    : sql``;
  const unread = sidebar
    ? sql`
    LEFT JOIN LATERAL (
      SELECT COUNT(*)::int AS unread
      FROM mail.message_placements placement
      WHERE placement.folder_id = f.id
        AND placement.deleted_at IS NULL
        AND ${messageVisibleTo(visibility, sql`placement.message_id`)}
        AND NOT ('\\Seen' = ANY(placement.flags))
        -- Like the folder's list, a work folder counts only open conversations; filing folders count everything.
        AND (
          COALESCE(role_override.role, f.role) IN (SELECT value FROM jsonb_array_elements_text(${FILING_FOLDER_ROLES}::jsonb))
          OR NOT EXISTS (
            SELECT 1
            FROM mail.conversation_messages closed_cm
            JOIN mail.conversations closed_c ON closed_c.id = closed_cm.conversation_id
            WHERE closed_cm.message_id = placement.message_id
              AND NOT ${isOpenConversation(sql`closed_c`)}
          )
        )
    ) unread_counts ON true
  `
    : sql``;
  const rows = await sql<
    {
      id: string;
      parent_id: string | null;
      name: string;
      role: string;
      provider_role: string;
      configured_role: string | null;
      selectable: boolean;
      display: FolderDisplay;
      provider_collection: boolean;
      namespace_kinds: MailFolderView["namespaceKinds"];
      discovery_state: MailFolderView["discoveryState"];
      missing_since: Date | string | null;
      sync_status: string;
      total: number;
      unread: number;
    }[]
  >`
    SELECT
      f.id,
      f.parent_id,
      f.name,
      COALESCE(role_override.role, f.role) AS role,
      f.role AS provider_role,
      role_override.role AS configured_role,
      f.selectable,
      f.display,
      f.provider_collection,
      ARRAY(
        SELECT DISTINCT ref.namespace_kind
        FROM mail.binding_folder_refs ref
        WHERE ref.folder_id = f.id AND ref.missing_since IS NULL AND ref.namespace_kind IS NOT NULL
        ORDER BY ref.namespace_kind
      ) AS namespace_kinds,
      f.discovery_state,
      f.missing_since,
      f.sync_status,
      ${checkContents ? sql`COALESCE(placement_counts.total, 0)::int` : sql`0`} AS total,
      ${sidebar ? sql`COALESCE(unread_counts.unread, 0)::int` : sql`0`} AS unread
    FROM mail.folders f
    JOIN mail.remote_resources rr ON rr.id = f.remote_resource_id
    LEFT JOIN mail.folder_role_overrides role_override
      ON role_override.mailbox_id = rr.mailbox_id
     AND role_override.folder_id = f.id
    ${totals}
    ${unread}
    WHERE rr.mailbox_id = ${mailboxId}::uuid
      AND ${mailboxStillOpen(mailboxId)}
      AND NOT (f.discovery_state = 'missing' AND f.dismissed_at IS NOT NULL)
    ORDER BY
      CASE f.role
        WHEN 'inbox' THEN 0
        WHEN 'drafts' THEN 1
        WHEN 'sent' THEN 2
        WHEN 'archive' THEN 3
        WHEN 'trash' THEN 4
        WHEN 'junk' THEN 5
        ELSE 6
      END,
      f.name,
      f.id
  `;
  // Sync hands the Drafts folder to the draft projection, not to placements: it holds the mailbox's drafts.
  const roles = rows.map((row) => ({ providerRole: row.provider_role, configuredRole: row.configured_role }));
  const draftsFolders = roles.map((folder) => isEffectiveDraftsFolder(folder, roles));
  const [draftCount] =
    checkContents && draftsFolders.includes(true)
      ? await sql<{ total: number }[]>`
        SELECT ${sidebar ? sql`COUNT(*)::int` : sql`1`} AS total
        FROM mail.drafts d
        WHERE d.mailbox_id = ${mailboxId}::uuid AND d.origin = 'user' AND d.state = 'draft'
          AND ${draftVisibleTo(visibility, sql`d`)}
        LIMIT 1
      `
      : [];
  const displayStates = folderDisplayStates(
    rows.map((row) => ({
      id: row.id,
      parentId: row.parent_id,
      name: row.name,
      display: row.display,
      role: row.role,
      providerRole: row.provider_role,
      providerCollection: row.provider_collection,
    })),
  );
  return ok(
    rows.flatMap((row, index) => {
      const draftsFolder = draftsFolders[index];
      const total = draftsFolder ? (draftCount?.total ?? 0) : row.total;
      if (visibility.scope === "assigned" && !total) return [];
      const folder = {
        ...displayStates.get(row.id)!,
        id: row.id,
        parentId: row.parent_id,
        name: row.name,
        role: row.role,
        providerRole: row.provider_role,
        configuredRole: row.configured_role,
        selectable: row.selectable,
        display: row.display,
        namespaceKinds: row.namespace_kinds,
        discoveryState: row.discovery_state,
        missingSince: row.missing_since ? toIso(row.missing_since) : null,
        syncStatus: row.sync_status,
      };
      return [sidebar ? { ...folder, total, unread: draftsFolder ? 0 : row.unread } : folder];
    }),
  );
}

export type ConversationSummary = {
  kept: boolean;
  id: string;
  primaryReference: string | null;
  subject: string;
  participantSummary: string;
  participantLabels: string[];
  participantAddress?: string;
  latestMessageAt: string;
  workStatus: "needs_action" | "waiting" | "done";
  assigneeUserIds: string[];
  snoozedUntil: string | null;
  revision: number;
  updatedAt: string;
  unread: boolean;
  activeFolderIds: string[];
  flagged: boolean;
  hasAttachments: boolean;
  attachmentCount: number;
  messageCount: number;
  preview: string | null;
  /** The folder in view, or the conversation's only folder in a folderless view; otherwise `null`. */
  folderId: string | null;
  unreadFolderIds: string[];
};

type DbConversation = {
  kept: boolean;
  id: string;
  primary_reference: string | null;
  subject: string;
  participant_summary: string;
  participant_labels: unknown;
  participant_address: string | null;
  latest_message_at: Date | string;
  work_status: ConversationSummary["workStatus"];
  assignee_user_ids: string[];
  snoozed_until: Date | string | null;
  revision: string | number;
  updated_at: Date | string;
  sort_date: Date | string;
  unread: boolean;
  active_folder_ids: string[];
  flagged: boolean;
  attachment_count: number;
  message_count: number;
  preview: string | null;
  folder_id: string | null;
  unread_folder_ids: unknown;
};

const unreadFolderIdsSchema = z.array(z.uuid());

const includedPlacementCondition = (excludedFolderIds: readonly string[]) => (folderId: Bun.SQL.Query<unknown>) =>
  excludedFolderIds.length === 0
    ? sql`true`
    : sql`
  NOT (${folderId} IN (
    SELECT value::uuid FROM jsonb_array_elements_text(${excludedFolderIds}::jsonb)
  ))
`;

/** The roles of these folders of a mailbox, by their configured role or else the provider's, as the folder list shows them. */
export const folderRoles = async (mailboxId: string, folderIds: readonly string[]): Promise<string[]> => {
  if (folderIds.length === 0) return [];
  const rows = await sql<{ role: string }[]>`
    SELECT COALESCE(role_override.role, f.role) AS role
    FROM mail.folders f
    JOIN mail.remote_resources rr ON rr.id = f.remote_resource_id
    LEFT JOIN mail.folder_role_overrides role_override
      ON role_override.mailbox_id = rr.mailbox_id
     AND role_override.folder_id = f.id
    WHERE rr.mailbox_id = ${mailboxId}::uuid
      AND f.id IN (SELECT value::uuid FROM jsonb_array_elements_text(${[...new Set(folderIds)]}::jsonb))
  `;
  return rows.map((row) => row.role);
};

/**
 * Whether this listing shows open conversations only (`mailListingOpenOnly`), with the roles of the folders it is
 * limited to: the open folder and the folder conditions of its search.
 */
export const listingOpenOnly = async (params: {
  mailboxId: string;
  view: ConversationView | null;
  status: ConversationWorkStatus | null;
  expression: MailSearchExpression | null;
  folderId: string | null;
  includeDone?: boolean;
}): Promise<boolean> => {
  if (params.includeDone) return false;
  const terms = params.expression ? mailSearchOpenWorkTerms(params.expression) : { status: false, text: false, folderIds: [] };
  const scope = { activeView: params.view, explicitStatus: params.status !== null || terms.status, textSearch: terms.text };
  if (!mailListingOpenOnly({ ...scope, folderRoles: [] })) return false;
  const folderIds = [...(params.folderId ? [params.folderId] : []), ...terms.folderIds];
  return mailListingOpenOnly({ ...scope, folderRoles: await folderRoles(params.mailboxId, folderIds) });
};

/** The indexed column a listing sorts by. A plain column, never a CASE on a parameter, lets PostgreSQL read the index in order and stop at the page. */
const conversationSortColumn = (view: ConversationView | null) =>
  view === "recently_active" ? sql`c.updated_at` : sql`c.latest_message_at`;

const conversationViewCondition = (
  view: ConversationView | null,
  currentUserId: string,
  lapsedAssignees: LapsedAssignee[],
): Bun.SQL.Query<unknown> => {
  const notSnoozed = sql`(c.snoozed_until IS NULL OR c.snoozed_until <= now())`;
  switch (view) {
    case "needs_action":
      return sql`c.work_status = 'needs_action' AND ${notSnoozed}`;
    case "mine":
      return sql`EXISTS (SELECT 1 FROM mail.conversation_assignees a WHERE a.conversation_id = c.id AND a.principal_id = ${currentUserId}::uuid)
        AND c.work_status <> 'done' AND ${notSnoozed}`;
    case "unassigned":
      return sql`${isUnassignedConversation(lapsedAssignees)} AND c.work_status <> 'done' AND ${notSnoozed}`;
    case "waiting":
      return sql`c.work_status = 'waiting' AND ${notSnoozed}`;
    case "done":
      return sql`c.work_status = 'done'`;
    case "snoozed":
      return sql`c.snoozed_until > now()`;
    case "send_problems":
      return sql`EXISTS (
        SELECT 1
        FROM mail.conversation_messages problem_cm
        WHERE problem_cm.conversation_id = c.id
          AND ${hasSendProblem(sql`problem_cm.message_id`)}
      )`;
    case "kept":
      return isKeptConversation(sql`c.id`);
    default:
      return sql`true`;
  }
};

/**
 * One page of a mailbox's conversations, before enrichment. Filters that do not apply stay out of the
 * statement instead of being switched off by a parameter: a condition like `$1 IS NULL OR ...` or a sort
 * on a CASE makes a reused plan read and sort the whole mailbox, seconds in one with 46,000 conversations.
 * So does a parameter as `LIMIT`: a generic plan assumes it keeps a tenth of the rows, so the limit is written
 * into the statement. It is a whole number the caller computed, never request text.
 */
export const conversationCandidatesQuery = (params: {
  mailboxId: string;
  visibility: MailboxAccess;
  currentUserId: string;
  folderId: string | null;
  excludedFolderIds: readonly string[];
  status: ConversationWorkStatus | null;
  view: ConversationView | null;
  unread: boolean | null;
  lapsedAssignees: LapsedAssignee[];
  aggregatedScope: AggregatedViewScope | null;
  /** Leave out done and snoozed conversations (`mailListingOpenOnly`). */
  openOnly?: boolean;
  cursor: { date: string; id: string } | null;
  limit: number;
}): Bun.SQL.Query<unknown> => {
  const { folderId, view, cursor, unread } = params;
  const includedPlacement = includedPlacementCondition(params.excludedFolderIds);
  const hasUnreadPlacement = () => sql`EXISTS (
    SELECT 1
    FROM mail.conversation_messages unread_cm
    JOIN mail.message_placements unread_mp ON unread_mp.message_id = unread_cm.message_id
    WHERE unread_cm.conversation_id = c.id
      AND unread_mp.deleted_at IS NULL
      AND ${includedPlacement(sql`unread_mp.folder_id`)}
      AND NOT ('\\Seen' = ANY(unread_mp.flags))
      AND ${folderId ? sql`unread_mp.folder_id = ${folderId}::uuid` : sql`true`}
  )`;
  const folderPlacement = (folder: string) => sql`
    SELECT 1
    FROM mail.conversation_messages folder_cm
    JOIN mail.message_placements folder_mp ON folder_mp.message_id = folder_cm.message_id
    WHERE folder_cm.conversation_id = c.id
      AND folder_mp.folder_id = ${folder}::uuid
      AND folder_mp.deleted_at IS NULL
  `;
  return sql`
    SELECT c.*
    FROM mail.conversations c
    WHERE c.mailbox_id = ${params.mailboxId}::uuid
      AND ${mailboxStillOpen(params.mailboxId)}
      AND ${conversationVisibleTo(params.visibility, sql`c.id`)}
      AND ${params.openOnly ? isOpenConversation(sql`c`) : sql`true`}
      AND ${params.status ? sql`c.work_status = ${params.status}` : sql`true`}
      AND ${conversationViewCondition(view, params.currentUserId, params.lapsedAssignees)}
      AND ${view && FOLLOW_UP_VIEWS.includes(view) ? isFollowUpConversation(sql`c.id`) : sql`true`}
      AND ${params.aggregatedScope ? staysInAggregatedViews(sql`c.id`, params.aggregatedScope) : sql`true`}
      AND ${
        !folderId
          ? sql`true`
          : params.openOnly
            ? // A per-row check, never a join: a reused plan would otherwise start at the folder's placements and read
              // every done conversation in a large folder, instead of the open ones newest first up to the page.
              sql`(${folderPlacement(folderId)} LIMIT 1) IS NOT NULL`
            : sql`EXISTS (${folderPlacement(folderId)})`
      }
      AND ${unread === null ? sql`true` : unread ? hasUnreadPlacement() : sql`NOT ${hasUnreadPlacement()}`}
      AND ${
        view === "kept"
          ? sql`true`
          : sql`EXISTS (
              SELECT 1
              FROM mail.conversation_messages visible_cm
              LEFT JOIN mail.message_placements visible_mp
                ON visible_mp.message_id = visible_cm.message_id
               AND visible_mp.deleted_at IS NULL
               AND ${includedPlacement(sql`visible_mp.folder_id`)}
              LEFT JOIN mail.outbox_submissions visible_outbox
                ON visible_outbox.message_id = visible_cm.message_id
               AND visible_outbox.state <> 'cancelled'
              WHERE visible_cm.conversation_id = c.id
                AND (
                  visible_mp.message_id IS NOT NULL
                  OR (
                    visible_outbox.id IS NOT NULL
                    AND NOT EXISTS (
                      SELECT 1
                      FROM mail.message_placements any_visible_mp
                      WHERE any_visible_mp.message_id = visible_cm.message_id
                        AND any_visible_mp.deleted_at IS NULL
                    )
                  )
                )
            )`
      }
      AND ${cursor ? sql`(${conversationSortColumn(view)}, c.id) < (${cursor.date}::timestamptz, ${cursor.id}::uuid)` : sql`true`}
    ORDER BY ${conversationSortColumn(view)} DESC, c.id DESC
    LIMIT ${sql.unsafe(String(Math.trunc(params.limit)))}
  `;
};

export const listConversations = async ({
  ...input
}: {
  context: MailRequestContext;
  mailboxId: string;
  folderId?: string | null;
  excludedFolderIds?: readonly string[];
  status?: ConversationWorkStatus | null;
  view?: ConversationView | null;
  unread?: boolean | null;
  /** Also list done and snoozed conversations where the list would leave them out. */
  includeDone?: boolean;
  cursor?: string;
  limit?: number;
}): Promise<Result<{ items: ConversationSummary[]; nextCursor: string | null; openOnly: boolean }>> => {
  const access = await admitConversations(input.context, input.mailboxId, "read");
  if (!access.ok) return access;
  const params = { ...input, mailboxId: authorizedId(access.data.proof, conversationRule, "read") };
  const visibility = access.data.access;
  const limit = Math.min(Math.max(Math.floor(params.limit ?? 50), 1), 100);
  const currentUserId = personalPrincipal(params.context).id;
  const view = params.view ?? null;
  const folderId = params.folderId ?? null;
  const excludedFolderIds = view === "kept" ? [] : [...new Set(params.excludedFolderIds ?? [])].sort();
  const includedPlacement = includedPlacementCondition(excludedFolderIds);
  const openOnly = await listingOpenOnly({
    mailboxId: params.mailboxId,
    view,
    status: params.status ?? null,
    expression: null,
    folderId,
    includeDone: params.includeDone,
  });
  const cursorScope: ConversationCursorScope = {
    mailboxId: params.mailboxId,
    folderId,
    excludedFolderIds,
    status: params.status ?? null,
    view,
    unread: params.unread ?? null,
    userId: currentUserId,
    openOnly,
  };
  const cursor = decodeConversationCursor(params.cursor, cursorScope);
  if (!cursor.ok) return cursor;
  // Assigned to me lists the conversations that need action before those waiting for a reply, each newest first.
  const grouped = view === "mine" && !params.status;
  if (grouped && cursor.data && !cursor.data.group) return fail(err.badInput("Invalid pagination cursor"));
  const lapsedAssignees = view === "unassigned" ? await listLapsedAssignees({ mailboxIds: [params.mailboxId] }) : [];
  const aggregatedScope = isAggregatedListing(folderId, view) ? await loadAggregatedViewScope([params.mailboxId]) : null;
  // Bound all access, placement, view and cursor filters before enriching the selected page.
  const candidatesFor = (status: ConversationWorkStatus | null, pageCursor: { date: string; id: string } | null) =>
    conversationCandidatesQuery({
      mailboxId: params.mailboxId,
      visibility,
      currentUserId,
      folderId,
      excludedFolderIds,
      status,
      view,
      unread: params.unread ?? null,
      lapsedAssignees,
      aggregatedScope,
      openOnly,
      cursor: pageCursor,
      limit: limit + 1,
    });
  // Each group reads its own status newest first, so both keep the plain sort column and stop at the page. The waiting
  // ones are read only when those that need action do not fill the page (a one-time filter: otherwise the plan never
  // runs them), and a page that ended among the waiting ones continues there.
  const pageSize = () => sql.unsafe(String(Math.trunc(limit + 1)));
  const candidates = !grouped
    ? candidatesFor(params.status ?? null, cursor.data ?? null)
    : cursor.data?.group === "waiting"
      ? candidatesFor("waiting", cursor.data)
      : sql`
          WITH needs_page AS MATERIALIZED (${candidatesFor("needs_action", cursor.data ?? null)})
          SELECT c.*
          FROM (
            SELECT * FROM needs_page
            UNION ALL
            SELECT * FROM (${candidatesFor("waiting", null)}) waiting_page
            WHERE (SELECT count(*) FROM needs_page) < ${pageSize()}
          ) c
          ORDER BY c.work_status = 'waiting', ${conversationSortColumn(view)} DESC, c.id DESC
          LIMIT ${pageSize()}
        `;
  const rows = await sql<(DbConversation & { cursor_at: string })[]>`
    WITH candidates AS MATERIALIZED (${candidates})
    SELECT
      c.id,
      ${isKeptConversation(sql`c.id`)} AS kept,
      primary_reference.value AS primary_reference,
      c.subject,
      c.participant_summary,
      participant_state.labels AS participant_labels,
      participant_state.address AS participant_address,
      c.latest_message_at,
      c.work_status,
      COALESCE((SELECT array_agg(a.principal_id::text ORDER BY a.assigned_at, a.principal_id) FROM mail.conversation_assignees a WHERE a.conversation_id = c.id), ARRAY[]::text[]) AS assignee_user_ids,
      c.snoozed_until,
      c.revision,
      c.updated_at,
      ${conversationSortColumn(view)} AS sort_date,
      to_char(${conversationSortColumn(view)} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at,
      cardinality(placement.unread) > 0 AS unread,
      placement.unread AS unread_folder_ids,
      placement.folder_ids AS active_folder_ids,
      COALESCE(placement.flagged, false) AS flagged,
      COALESCE(attachment_state.count, 0) AS attachment_count,
      (
        SELECT COUNT(*)::int FROM mail.conversation_messages count_cm WHERE count_cm.conversation_id = c.id
      ) AS message_count,
      latest.preview,
      -- The folder actions on this row start from: the folder in view, or the one folder a
      -- folderless view finds the conversation in. Never the newest message's folder, which is
      -- often Sent or Gmail's All Mail rather than the folder the user acts on.
      CASE
        WHEN ${folderId}::uuid IS NOT NULL THEN ${folderId}::uuid
        WHEN cardinality(placement.folder_ids) = 1 THEN placement.folder_ids[1]::uuid
        ELSE NULL
      END AS folder_id
    FROM candidates c
    -- Unread, flagged and source folders all refer to the same visible copies of this page.
    LEFT JOIN LATERAL (
      SELECT
        COALESCE(array_agg(DISTINCT mp.folder_id::text ORDER BY mp.folder_id::text), ARRAY[]::text[]) AS folder_ids,
        COALESCE(array_agg(DISTINCT mp.folder_id::text ORDER BY mp.folder_id::text)
          FILTER (WHERE NOT ('\\Seen' = ANY(mp.flags))), ARRAY[]::text[]) AS unread,
        bool_or('\\Flagged' = ANY(mp.flags)) AS flagged
      FROM mail.conversation_messages cm
      JOIN mail.message_placements mp ON mp.message_id = cm.message_id
      WHERE cm.conversation_id = c.id
        AND mp.deleted_at IS NULL
        AND ${includedPlacement(sql`mp.folder_id`)}
        AND ${folderId ? sql`mp.folder_id = ${folderId}::uuid` : sql`true`}
    ) placement ON true
    LEFT JOIN LATERAL (
      SELECT reference.value
      FROM mail.conversation_references reference
      WHERE reference.conversation_id = c.id AND reference.role = 'primary'
      ORDER BY reference.allocated_at, reference.id
      LIMIT 1
    ) primary_reference ON true
    LEFT JOIN LATERAL (
      SELECT
        mc.id AS message_id,
        LEFT(COALESCE(mc.plain_text, ''), 320) AS preview
      FROM mail.conversation_messages cm
      JOIN mail.message_contents mc ON mc.id = cm.message_id
      WHERE cm.conversation_id = c.id
        AND mc.mailbox_id = c.mailbox_id
        AND NOT ${isUnsentOutboundMessage(sql`mc.id`)}
      ORDER BY mc.internal_date DESC, mc.id DESC
      LIMIT 1
    ) latest ON true
    LEFT JOIN LATERAL (
      ${listParticipantsQuery(sql`latest.message_id`, sql`c.mailbox_id`)}
    ) participant_state ON true
    LEFT JOIN LATERAL (
      SELECT COUNT(*)::int AS count
      FROM mail.conversation_messages attachment_cm
      JOIN mail.attachments attachment ON attachment.message_id = attachment_cm.message_id
      WHERE attachment_cm.conversation_id = c.id
    ) attachment_state ON true
    ORDER BY ${grouped ? sql`c.work_status = 'waiting',` : sql``} ${conversationSortColumn(view)} DESC, c.id DESC
  `;
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const items = pageRows.map((row) => ({
    kept: row.kept,
    id: row.id,
    primaryReference: row.primary_reference,
    subject: row.subject,
    participantSummary: row.participant_summary,
    ...mapListParticipants(row),
    latestMessageAt: toIso(row.latest_message_at),
    workStatus: row.work_status,
    assigneeUserIds: row.assignee_user_ids,
    snoozedUntil: row.snoozed_until ? toIso(row.snoozed_until) : null,
    revision: Number(row.revision),
    updatedAt: toIso(row.updated_at),
    unread: row.unread,
    activeFolderIds: row.active_folder_ids,
    flagged: row.flagged,
    hasAttachments: row.attachment_count > 0,
    attachmentCount: row.attachment_count,
    messageCount: row.message_count,
    preview: row.preview || null,
    folderId: row.folder_id,
    unreadFolderIds: unreadFolderIdsSchema.parse(row.unread_folder_ids),
  }));
  const last = items.at(-1);
  const lastRow = pageRows.at(-1);
  return ok({
    items,
    nextCursor:
      hasMore && last && lastRow
        ? encodeConversationCursor({
            scope: cursorScope,
            date: lastRow.cursor_at,
            id: last.id,
            ...(grouped
              ? { group: (lastRow.work_status === "waiting" ? "waiting" : "needs_action") satisfies ConversationCursorGroup }
              : {}),
          })
        : null,
    openOnly,
  });
};

/** Complete state for row reconciliation, independent of the bounded message-detail page. */
export type ConversationRowState = {
  revision: number;
  messageCount: number;
  activeFolderIds: string[];
  unreadFolderIds: string[];
  flaggedFolderIds: string[];
};

export const getConversationRowState = async ({
  ...input
}: {
  context: MailRequestContext;
  mailboxId: string;
  conversationId: string;
}): Promise<Result<ConversationRowState>> => {
  const access = await resolveMailExecution({
    mailboxId: input.mailboxId,
    operation: "actorRead",
    conversationScoped: true,
    context: input.context,
  });
  if (!access.ok) return access;
  const params = { ...input, mailboxId: access.data.mailboxId };
  const visibility = access.data.access;
  if (!visibility) return fail(err.forbidden("Access denied"));
  // Check visibility in the aggregate query too: the state belongs to this mailbox and current reader.
  const [row] = await sql<
    {
      revision: string | number;
      message_count: number;
      active_folder_ids: string[];
      unread_folder_ids: string[];
      flagged_folder_ids: string[];
    }[]
  >`
    SELECT c.revision,
      COUNT(DISTINCT cm.message_id)::int AS message_count,
      COALESCE(array_agg(DISTINCT mp.folder_id::text ORDER BY mp.folder_id::text)
        FILTER (WHERE mp.folder_id IS NOT NULL), ARRAY[]::text[]) AS active_folder_ids,
      COALESCE(array_agg(DISTINCT mp.folder_id::text ORDER BY mp.folder_id::text)
        FILTER (WHERE mp.folder_id IS NOT NULL AND NOT ('\\Seen' = ANY(mp.flags))), ARRAY[]::text[]) AS unread_folder_ids,
      COALESCE(array_agg(DISTINCT mp.folder_id::text ORDER BY mp.folder_id::text)
        FILTER (WHERE mp.folder_id IS NOT NULL AND '\\Flagged' = ANY(mp.flags)), ARRAY[]::text[]) AS flagged_folder_ids
    FROM mail.conversations c
    LEFT JOIN mail.conversation_messages cm ON cm.conversation_id = c.id
    LEFT JOIN mail.message_placements mp ON mp.message_id = cm.message_id AND mp.deleted_at IS NULL
    WHERE c.id = ${params.conversationId}::uuid AND c.mailbox_id = ${params.mailboxId}::uuid
      AND ${conversationVisibleTo(visibility, sql`c.id`)}
    GROUP BY c.id
  `;
  if (!row) return fail(err.notFound("Conversation"));
  return ok({
    revision: Number(row.revision),
    messageCount: row.message_count,
    activeFolderIds: row.active_folder_ids,
    unreadFolderIds: row.unread_folder_ids,
    flaggedFolderIds: row.flagged_folder_ids,
  });
};

export type ConversationViewCounts = Record<ConversationView, number>;

export const getConversationViewCounts = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  /** Workspace snapshots reuse counts; standalone reads stay authoritative. */
  cached?: boolean;
}): Promise<Result<ConversationViewCounts>> => {
  const counts = await getMailboxConversationCounts(params);
  return counts.ok ? ok(counts.data.views) : counts;
};

/** The view counts and the done conversations each folder's list leaves out, from one query and one cached snapshot. */
export const getMailboxConversationCounts = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  cached?: boolean;
}): Promise<Result<MailboxConversationCounts>> => {
  const counting = await prepareConversationCounts(params);
  if (!counting.ok) return counting;
  return ok(params.cached ? await cachedConversationViewCounts(counting.data) : await counting.data.load());
};

/**
 * The cached counts as a page or workspace snapshot reads them: a cold count is awaited only until `until` (epoch ms,
 * see `FIRST_RENDER_COUNT_WAIT_MS`), then null while it goes on and fills the cache.
 */
export const getMailboxConversationCountsBy = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  until: number;
}): Promise<Result<MailboxConversationCounts | null>> => {
  const counting = await prepareConversationCounts(params);
  if (!counting.ok) return counting;
  return ok(await cachedConversationViewCountsBy({ ...counting.data, until: params.until }));
};

/** The view counts a page or workspace snapshot shows: null while they are still cold at `until` (epoch ms). */
export const getConversationViewCountsBy = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  until: number;
}): Promise<Result<ConversationViewCounts | null>> => {
  const counts = await getMailboxConversationCountsBy(params);
  return counts.ok ? ok(counts.data?.views ?? null) : counts;
};

const prepareConversationCounts = async ({
  ...input
}: {
  context: MailRequestContext;
  mailboxId: string;
}): Promise<Result<{ mailboxId: string; load: () => Promise<MailboxConversationCounts>; reader: string }>> => {
  const access = await resolveMailExecution({
    mailboxId: input.mailboxId,
    operation: "actorRead",
    conversationScoped: true,
    context: input.context,
  });
  if (!access.ok) return access;
  const params = { ...input, mailboxId: access.data.mailboxId };
  const visibility = access.data.access;
  if (!visibility) return fail(err.forbidden("Access denied"));
  const currentUserId = personalPrincipal(params.context).id;
  const load = () =>
    sql.begin(async (tx) => {
      // The correlated folder/assignee checks overestimate cost enough to trigger expensive JIT.
      await tx`SET LOCAL jit = off`;
      await tx`SET LOCAL statement_timeout = '30s'`;
      return queryConversationViewCounts({ mailboxId: params.mailboxId, currentUserId, visibility }, tx);
    });
  const principal = personalPrincipal(params.context);
  const reader = JSON.stringify([
    principal.kind,
    principal.id,
    visibility.scope,
    visibility.scope === "assigned" ? (visibility.userId ?? visibility.serviceAccountId) : null,
  ]);
  return ok({ mailboxId: params.mailboxId, load, reader });
};

export type MessageSummary = {
  id: string;
  subject: string;
  preview: string | null;
  hasAttachments: boolean;
  messageId: string | null;
  internalDate: string;
  sentAt: string | null;
  from: Array<{ name: string | null; address: string }>;
  to: Array<{ name: string | null; address: string }>;
  flags: string[];
  keywords: string[];
  /** `body` as soon as the text is stored; `attachmentsState` says whether the attachments are, too. */
  hydrationStatus: string;
  attachmentsState: MessageAttachmentsState;
  remoteAvailable: boolean;
  folderId: string | null;
};

type DbMessageSummary = {
  id: string;
  subject: string;
  preview: string | null;
  has_attachments: boolean;
  message_id: string | null;
  internal_date: Date | string;
  sent_at: Date | string | null;
  from_addresses: Array<{ name: string | null; address: string }> | string;
  to_addresses: Array<{ name: string | null; address: string }> | string;
  flags: string[] | null;
  keywords: string[] | null;
  hydration_status: string;
  hydration_attempt: number;
  hydration_error_code: string | null;
  text_stored: boolean;
  attachments_stored: boolean;
  remote_available: boolean;
  remote_message_ref_id: string | null;
  folder_id: string | null;
};

const mapMessageSummary = (row: DbMessageSummary): MessageSummary => ({
  id: row.id,
  subject: row.subject,
  preview: row.preview || null,
  hasAttachments: row.has_attachments,
  messageId: row.message_id,
  internalDate: toIso(row.internal_date),
  sentAt: row.sent_at ? toIso(row.sent_at) : null,
  from: parseJsonArray(row.from_addresses),
  to: parseJsonArray(row.to_addresses),
  flags: row.flags ?? [],
  keywords: row.keywords ?? [],
  hydrationStatus: readableHydrationStatus({ hydrationStatus: row.hydration_status, textStored: row.text_stored }),
  attachmentsState: messageAttachmentsState({
    attachmentsStored: row.attachments_stored,
    hydrationStatus: row.hydration_status,
    hydrationAttempt: row.hydration_attempt,
    hydrationErrorCode: row.hydration_error_code,
  }),
  remoteAvailable: row.remote_available,
  folderId: row.folder_id,
});

const messageSummarySelect = () => sql`
  mc.id,
  mc.subject,
  NULLIF(LEFT(COALESCE(mc.plain_text, ''), 240), '') AS preview,
  EXISTS (SELECT 1 FROM mail.attachments attachment WHERE attachment.message_id = mc.id) AS has_attachments,
  mc.message_id,
  mc.internal_date,
  mc.sent_at,
  COALESCE(from_rows.addresses, '[]'::jsonb) AS from_addresses,
  COALESCE(to_rows.addresses, '[]'::jsonb) AS to_addresses,
  COALESCE(placement.flags, ARRAY[]::text[]) AS flags,
  COALESCE(placement.keywords, ARRAY[]::text[]) AS keywords,
  mc.hydration_status,
  mc.hydration_attempt,
  mc.hydration_error_code,
  ${isMessageTextStored(sql`mc`)} AS text_stored,
  ${areAttachmentsStored(sql`mc`)} AS attachments_stored,
  placement.remote_message_ref_id,
  placement.folder_id,
  EXISTS (
    SELECT 1 FROM mail.message_placements available
    JOIN mail.remote_message_refs available_ref ON available_ref.id = available.remote_message_ref_id
    WHERE available.message_id = mc.id AND available.deleted_at IS NULL AND available_ref.stale_at IS NULL
  ) AS remote_available
`;

const messageSummaryJoins = (preferredFolderId?: string | null) => sql`
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object('name', ma.display_name, 'address', ma.email) ORDER BY ma.position) AS addresses
    FROM mail.message_addresses ma
    WHERE ma.message_id = mc.id AND ma.role = 'from'
  ) from_rows ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object('name', ma.display_name, 'address', ma.email) ORDER BY ma.position) AS addresses
    FROM mail.message_addresses ma
    WHERE ma.message_id = mc.id AND ma.role = 'to'
  ) to_rows ON true
  LEFT JOIN LATERAL (
    SELECT mp.flags, mp.keywords, mp.remote_message_ref_id, mp.folder_id
    FROM mail.message_placements mp
    WHERE mp.message_id = mc.id AND mp.deleted_at IS NULL
    ORDER BY (mp.folder_id = ${preferredFolderId ?? null}::uuid) DESC, mp.updated_at DESC
    LIMIT 1
  ) placement ON true
`;

export const listConversationMessages = async ({
  ...input
}: {
  context: MailRequestContext;
  mailboxId: string;
  conversationId: string;
  cursor?: string;
  limit?: number;
  latest?: boolean;
}): Promise<Result<{ items: MessageSummary[]; nextCursor: string | null }>> => {
  const access = await resolveMailExecution({
    mailboxId: input.mailboxId,
    operation: "actorRead",
    conversationScoped: true,
    context: input.context,
  });
  if (!access.ok) return access;
  const params = { ...input, mailboxId: access.data.mailboxId };
  const visibility = access.data.access;
  if (!visibility) return fail(err.forbidden("Access denied"));
  const visible = await requireVisibleConversation(visibility, params.conversationId);
  if (!visible.ok) return visible;
  const cursor = decodeCursor(params.cursor);
  if (!cursor.ok) return cursor;
  const limit = Math.min(Math.max(Math.floor(params.limit ?? 50), 1), 100);
  const [conversation] = await sql<{ id: string }[]>`
    SELECT id FROM mail.conversations WHERE id = ${params.conversationId}::uuid AND mailbox_id = ${params.mailboxId}::uuid
  `;
  if (!conversation) return fail(err.notFound("Conversation"));
  const rows = params.latest
    ? await sql<DbMessageSummary[]>`
        SELECT ${messageSummarySelect()}
        FROM mail.conversation_messages cm
        JOIN mail.message_contents mc ON mc.id = cm.message_id
        ${messageSummaryJoins()}
        WHERE cm.conversation_id = ${params.conversationId}::uuid
          AND (${cursor.data?.id ?? null}::uuid IS NULL OR (mc.internal_date, mc.id) < (${cursor.data?.date ?? null}::timestamptz, ${cursor.data?.id ?? null}::uuid))
        ORDER BY mc.internal_date DESC, mc.id DESC
        LIMIT ${limit + 1}
      `
    : await sql<DbMessageSummary[]>`
        SELECT ${messageSummarySelect()}
        FROM mail.conversation_messages cm
        JOIN mail.message_contents mc ON mc.id = cm.message_id
        ${messageSummaryJoins()}
        WHERE cm.conversation_id = ${params.conversationId}::uuid
          AND (${cursor.data?.id ?? null}::uuid IS NULL OR (mc.internal_date, mc.id) > (${cursor.data?.date ?? null}::timestamptz, ${cursor.data?.id ?? null}::uuid))
        ORDER BY mc.internal_date, mc.id
        LIMIT ${limit + 1}
      `;
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const cursorItem = pageRows.at(-1);
  const items = (params.latest ? pageRows.toReversed() : pageRows).map(mapMessageSummary);
  return ok({
    items,
    nextCursor: hasMore && cursorItem ? encodeCursor({ version: 1, date: toIso(cursorItem.internal_date), id: cursorItem.id }) : null,
  });
};

export type MessageDeliveryState =
  | "scheduled"
  | "undo_window"
  | "sending"
  | "accepted"
  | "sent_sync_pending"
  | "sent"
  | "failed"
  | "cancelled"
  | "unknown"
  | "reconciled_accepted"
  | "reconciled_unsent"
  | "needs_attention";

export type MessageDetail = MessageSummary & {
  hydrationErrorCode?: string | null;
  deletedOnServer: boolean;
  contentType: string | null;
  sizeBytes: number;
  replyTo: Array<{ name: string | null; address: string }>;
  cc: Array<{ name: string | null; address: string }>;
  plainText: string | null;
  sanitizedHtml: string | null;
  forwardText: string;
  selectedHeaders: Record<string, unknown>;
  sourceAvailable: boolean;
  mailingList: ReturnType<typeof mailingListMetadata>;
  remoteContent: MessageRemoteContent;
  security?: MailSecurityAssessment;
  delivery: {
    submissionId: string;
    draftId: string;
    state: MessageDeliveryState;
    attempt: number;
    maxAttempts: number;
    scheduledAt: string;
    undoUntil: string | null;
    acceptedAt: string | null;
    lastErrorCode: string | null;
    lastErrorMessage: string | null;
    acceptedRecipients: string[];
    rejectedRecipients: string[];
  } | null;
  attachments: Array<{
    id: string;
    filename: string | null;
    contentType: string;
    sizeBytes: number;
    contentId: string | null;
    checksum: string | null;
  }>;
};

type DbMessageDetail = DbMessageSummary & {
  hydration_error_code: string | null;
  text_repair_needed: boolean;
  deleted_on_server: boolean;
  content_type: string | null;
  size_bytes: string | number;
  reply_to_addresses: Array<{ name: string | null; address: string }> | string;
  cc_addresses: Array<{ name: string | null; address: string }> | string;
  plain_text: string | null;
  sanitized_html: string | null;
  selected_headers: Record<string, unknown> | string;
  protocol_facts: Record<string, unknown> | string;
  source_available: boolean;
  delivery_submission_id: string | null;
  delivery_draft_id: string | null;
  delivery_state: MessageDeliveryState | null;
  delivery_attempt: string | number | null;
  delivery_scheduled_at: Date | string | null;
  delivery_undo_until: Date | string | null;
  delivery_accepted_at: Date | string | null;
  delivery_error_code: string | null;
  delivery_error_message: string | null;
  delivery_provider_response: Record<string, unknown> | string | null;
  attachments: MessageDetail["attachments"] | string;
};

export const messageForwardText = (plainText: string | null, sanitizedHtml: string | null): string => {
  if (plainText?.trim()) return plainText;
  if (!sanitizedHtml) return "";
  try {
    return convert(sanitizedHtml, {
      wordwrap: false,
      selectors: [{ selector: "a", options: { hideLinkHrefIfSameAsText: true } }],
    }).trimEnd();
  } catch {
    return "";
  }
};

export const mapMessageDetail = (row: DbMessageDetail): MessageDetail => ({
  ...mapMessageSummary(row),
  hydrationErrorCode: row.hydration_error_code,
  deletedOnServer: row.deleted_on_server,
  contentType: row.content_type,
  sizeBytes: Number(row.size_bytes),
  replyTo: parseJsonArray(row.reply_to_addresses),
  cc: parseJsonArray(row.cc_addresses),
  plainText: row.plain_text,
  sanitizedHtml: row.sanitized_html,
  forwardText: messageForwardText(row.plain_text, row.sanitized_html),
  selectedHeaders:
    typeof row.selected_headers === "string" ? (JSON.parse(row.selected_headers) as Record<string, unknown>) : row.selected_headers,
  sourceAvailable: row.source_available,
  mailingList: mailingListMetadata(parseMessageProtocolFacts(row.protocol_facts)),
  remoteContent: {
    imageIds: [],
    allowedByRule: false,
    allowRules: [],
    sender: null,
    domain: null,
  },
  delivery:
    row.delivery_submission_id && row.delivery_draft_id
      ? (() => {
          const recipients = parseDeliveryRecipients(row.delivery_provider_response);
          return {
            submissionId: row.delivery_submission_id,
            draftId: row.delivery_draft_id,
            state: row.delivery_state!,
            attempt: Number(row.delivery_attempt ?? 0),
            maxAttempts: OUTBOX_MAX_ATTEMPTS,
            scheduledAt: toIso(row.delivery_scheduled_at!),
            undoUntil: row.delivery_undo_until ? toIso(row.delivery_undo_until) : null,
            acceptedAt: row.delivery_accepted_at ? toIso(row.delivery_accepted_at) : null,
            lastErrorCode: row.delivery_error_code,
            lastErrorMessage: row.delivery_error_message,
            acceptedRecipients: recipients.accepted,
            rejectedRecipients: recipients.rejected,
          };
        })()
      : null,
  attachments: parseJsonArray(row.attachments),
});

const attachRemoteContent = async (
  context: MailRequestContext,
  mailboxId: string,
  messages: MessageDetail[],
): Promise<Result<MessageDetail[]>> => {
  const metadata = await resolveMessagesRemoteContent({ context, mailboxId, messages });
  if (!metadata.ok) return metadata;
  return ok(
    messages.map((message) => ({
      ...message,
      remoteContent: metadata.data.get(message.id) ?? message.remoteContent,
    })),
  );
};

const attachSecurity = async (mailboxId: string, messages: MessageDetail[]): Promise<Result<MessageDetail[]>> => {
  const assessments = await assessMessages(
    mailboxId,
    messages.map((message) => message.id),
  );
  if (!assessments.ok) return assessments;
  return ok(
    messages.map((message) => ({
      ...message,
      security: assessments.data.get(message.id) ?? message.security,
    })),
  );
};

const attachMessageMetadata = async (
  context: MailRequestContext,
  mailboxId: string,
  messages: MessageDetail[],
): Promise<Result<MessageDetail[]>> => {
  const remote = await attachRemoteContent(context, mailboxId, messages);
  return remote.ok ? attachSecurity(mailboxId, remote.data) : remote;
};

const messageDetailSelect = () => sql`
  ${messageSummarySelect()},
  (${isKeptMessage(sql`mc.id`)}
    AND NOT EXISTS (SELECT 1 FROM mail.remote_message_refs live_ref WHERE live_ref.message_id = mc.id AND live_ref.stale_at IS NULL)
    AND EXISTS (SELECT 1 FROM mail.message_placements kept_placement WHERE kept_placement.message_id = mc.id AND kept_placement.deleted_at IS NULL)
  ) AS deleted_on_server,
  NULLIF(mc.protocol_facts->>'contentType', '') AS content_type,
  mc.size_bytes,
  mc.plain_text,
  mc.sanitized_html,
  ${missingMessageTextSql()} AS text_repair_needed,
  CASE WHEN mc.source_blob_id IS NOT NULL
    THEN EXISTS (
      SELECT 1
      FROM mail.message_part_blobs source_blob
      WHERE source_blob.id = mc.source_blob_id
        AND source_blob.complete = true
    )
    ELSE ${sql.unsafe(messageHasSource)}
  END AS source_available,
  COALESCE(reply_to_rows.addresses, '[]'::jsonb) AS reply_to_addresses,
  COALESCE(cc_rows.addresses, '[]'::jsonb) AS cc_addresses,
  mc.selected_headers,
  mc.protocol_facts,
  delivery.id AS delivery_submission_id,
  delivery.draft_id AS delivery_draft_id,
  delivery.state AS delivery_state,
  delivery.attempt AS delivery_attempt,
  delivery.scheduled_at AS delivery_scheduled_at,
  delivery.undo_until AS delivery_undo_until,
  delivery.accepted_at AS delivery_accepted_at,
  delivery.last_error_code AS delivery_error_code,
  delivery.last_error_message AS delivery_error_message,
  delivery.provider_response AS delivery_provider_response,
  COALESCE(attachment_rows.items, '[]'::jsonb) AS attachments
`;

const messageDetailAddressJoin = () => sql`
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object('name', ma.display_name, 'address', ma.email) ORDER BY ma.position) AS addresses
    FROM mail.message_addresses ma
    WHERE ma.message_id = mc.id AND ma.role = 'reply_to'
  ) reply_to_rows ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object('name', ma.display_name, 'address', ma.email) ORDER BY ma.position) AS addresses
    FROM mail.message_addresses ma
    WHERE ma.message_id = mc.id AND ma.role = 'cc'
  ) cc_rows ON true
`;

const messageDetailAttachmentJoin = () => sql`
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(
      jsonb_build_object(
        'id', attachment.id,
        'filename', attachment.filename,
        'contentType', attachment.content_type,
        'sizeBytes', attachment.size_bytes,
        'contentId', attachment.content_id,
        'checksum', attachment.checksum
      ) ORDER BY ${attachmentMimeOrder()}
    ) AS items
    FROM mail.attachments attachment
    JOIN mail.message_parts part ON part.id = attachment.part_id
    WHERE attachment.message_id = mc.id
  ) attachment_rows ON true
`;

const messageDetailDeliveryJoin = () => sql`
  LEFT JOIN mail.outbox_submissions delivery ON delivery.message_id = mc.id
`;

/** Single-message reads and repair rereads only: do not append a conversation join.
 * These seven joins already reach the default join_collapse_limit with mc. A ninth
 * item can leave mc unbounded; conversation reads must join selected_messages first. */
export const messageDetailReadQuery = (preferredFolderId?: string | null) => sql`
  SELECT ${messageDetailSelect()} FROM mail.message_contents mc
  ${messageSummaryJoins(preferredFolderId)}
  ${messageDetailAddressJoin()}
  ${messageDetailAttachmentJoin()}
  ${messageDetailDeliveryJoin()}
`;

/** One legacy source per reader request, using the repair lease and shared memory budget.
 * Healthy snapshots issue no extra SQL; repair errors require an explicit retry. */
const repairMissingMessageText = async ({
  mailboxId,
  rows,
  visibility,
  preferredFolderId,
  signal,
}: {
  mailboxId: string;
  rows: DbMessageDetail[];
  visibility: MailboxAccess;
  preferredFolderId?: string | null;
  signal?: AbortSignal;
}): Promise<DbMessageDetail[]> => {
  const legacy = rows.find((row) => row.text_repair_needed);
  if (!legacy) return rows;
  const state = await repairMessageText({ messageId: legacy.id, signal });
  if (state === "skipped") return rows;
  const [current] = await sql<DbMessageDetail[]>`
    ${messageDetailReadQuery(preferredFolderId)}
    WHERE mc.id = ${legacy.id}::uuid AND mc.mailbox_id = ${mailboxId}::uuid
      AND ${messageVisibleTo(visibility, sql`mc.id`)}
  `;
  return current ? rows.map((row) => (row.id === current.id ? current : row)) : rows.filter((row) => row.id !== legacy.id);
};

export const conversationMessageDetailsQuery = (params: {
  mailboxId: string;
  conversationId: string;
  preferredFolderId?: string | null;
  limit: number;
  reader?: StoredActor;
}) => sql`
    WITH selected_messages AS (
      SELECT conversation_message.message_id
      FROM mail.conversation_messages conversation_message
      JOIN mail.message_contents content ON content.id = conversation_message.message_id
      WHERE conversation_message.conversation_id = ${params.conversationId}::uuid
        AND content.mailbox_id = ${params.mailboxId}::uuid
      ORDER BY content.internal_date DESC, content.id DESC
      LIMIT ${params.limit}
    )
    SELECT ${messageDetailSelect()},
      COALESCE(NULLIF(mc.in_reply_to, ''), mc.reference_ids[array_upper(mc.reference_ids, 1)]) AS parent_header,
      CASE WHEN delivery.command_id IS NOT NULL THEN (
        SELECT jsonb_build_object('name', COALESCE(NULLIF(person.display_name, ''), person.uid, program.name), 'mine', sent.mine)
        FROM mail.commands command
        CROSS JOIN LATERAL (SELECT ${
          params.reader ? sql`(command.actor_kind, command.actor_id) IN ${serviceAccounts.ownActorsSql(params.reader)}` : sql`FALSE`
        } AS mine) sent
        LEFT JOIN auth.users person ON command.actor_kind = 'user' AND person.id = command.actor_id
        -- Only its own person learns that a program sent the message; everyone else sees the From address, as before.
        LEFT JOIN auth.service_accounts program
          ON sent.mine AND command.actor_kind = 'service_account' AND program.id = command.actor_id
        WHERE command.id = delivery.command_id AND command.mailbox_id = mc.mailbox_id
          AND (person.id IS NOT NULL OR program.id IS NOT NULL)
      ) END AS writer
    FROM selected_messages selected_message
    JOIN mail.message_contents mc ON mc.id = selected_message.message_id
    ${messageSummaryJoins(params.preferredFolderId)}
    ${messageDetailAddressJoin()}
    ${messageDetailAttachmentJoin()}
    ${messageDetailDeliveryJoin()}
    ORDER BY mc.internal_date, mc.id
`;

// The shared From address does not identify a colleague. Only a recorded send can say who wrote it.
// No account ID or reference outside the visible conversation leaves the service.
export type ConversationMessageDetail = MessageDetail & {
  writer?: { name: string; mine: boolean };
  parentMessageId?: string;
};

export const listConversationMessageDetails = async ({
  ...input
}: {
  context: MailRequestContext;
  mailboxId: string;
  conversationId: string;
  preferredFolderId?: string | null;
  limit?: number;
}): Promise<Result<ConversationMessageDetail[]>> => {
  const access = await resolveMailExecution({
    mailboxId: input.mailboxId,
    operation: "actorRead",
    conversationScoped: true,
    context: input.context,
  });
  if (!access.ok) return access;
  const params = { ...input, mailboxId: access.data.mailboxId };
  const visibility = access.data.access;
  if (!visibility) return fail(err.forbidden("Access denied"));
  const visible = await requireVisibleConversation(visibility, params.conversationId);
  if (!visible.ok) return visible;
  const limit = Math.min(Math.max(Math.floor(params.limit ?? 50), 1), 100);
  const rows = await sql<
    (DbMessageDetail & { parent_header: string | null; writer: ConversationMessageDetail["writer"] | null })[]
  >`${conversationMessageDetailsQuery({
    mailboxId: params.mailboxId,
    conversationId: params.conversationId,
    preferredFolderId: params.preferredFolderId,
    reader: personalPrincipal(params.context),
    limit,
  })}`;
  const result = await attachMessageMetadata(
    params.context,
    params.mailboxId,
    (
      await repairMissingMessageText({
        mailboxId: params.mailboxId,
        rows,
        visibility,
        preferredFolderId: params.preferredFolderId,
        signal: params.context.signal,
      })
    ).map(mapMessageDetail),
  );
  if (!result.ok) return result;
  const byId = new Map(rows.map((row) => [row.id, row]));
  const visibleIds = new Set(result.data.map((message) => message.messageId));
  return ok(
    result.data.map((message) => {
      const row = byId.get(message.id);
      const parent = row?.parent_header;
      return {
        ...message,
        ...(row?.writer ? { writer: row.writer } : {}),
        ...(parent && visibleIds.has(parent) && parent !== message.messageId ? { parentMessageId: parent } : {}),
      };
    }),
  );
};

export const getMessage = async ({
  ...input
}: {
  context: MailRequestContext;
  mailboxId: string;
  messageId: string;
}): Promise<Result<MessageDetail>> => {
  const access = await resolveMailExecution({
    mailboxId: input.mailboxId,
    operation: "actorRead",
    conversationScoped: true,
    context: input.context,
  });
  if (!access.ok) return access;
  const params = { ...input, mailboxId: access.data.mailboxId };
  const visibility = access.data.access;
  if (!visibility) return fail(err.forbidden("Access denied"));
  const [row] = await sql<DbMessageDetail[]>`
    ${messageDetailReadQuery()}
    WHERE mc.id = ${params.messageId}::uuid AND mc.mailbox_id = ${params.mailboxId}::uuid
      AND ${messageVisibleTo(visibility, sql`mc.id`)}
  `;
  if (!row) return fail(err.notFound("Message"));
  const rows = await repairMissingMessageText({
    mailboxId: params.mailboxId,
    rows: [row],
    visibility,
    signal: params.context.signal,
  });
  if (!rows.length) return fail(err.notFound("Message"));
  const resolved = await attachMessageMetadata(params.context, params.mailboxId, rows.map(mapMessageDetail));
  return resolved.ok ? ok(resolved.data[0]!) : resolved;
};

export type AttachmentDownload = {
  object?: MailObject;
  /** Set when the bytes are built while they are sent. */
  open?: OpenRange;
  blobId: string;
  total: number;
  chunkSize: number;
  chunkCount: number;
  contentHash: string;
  contentType: string;
  filename: string | null;
};

export const openAttachment = async ({
  ...input
}: {
  context: MailRequestContext;
  mailboxId: string;
  messageId: string;
  attachmentId: string;
  /**
   * Whether to check the message's policy (default). A stream checks it when it opens and before its last chunk; its
   * re-check of each chunk in between passes `false` and keeps only the access check.
   */
  assess?: boolean;
}): Promise<Result<AttachmentDownload>> => {
  const access = await resolveMailExecution({
    mailboxId: input.mailboxId,
    operation: "actorRead",
    conversationScoped: true,
    context: input.context,
  });
  if (!access.ok) return access;
  const params = { ...input, mailboxId: access.data.mailboxId };
  const visibility = access.data.access;
  if (!visibility) return fail(err.forbidden("Access denied"));
  const { messageId, attachmentId } = params;
  const [attachment] = await sql<
    {
      blob_id: string;
      content_type: string;
      filename: string | null;
      content_hash: string;
      byte_length: string | number;
      chunk_size: number;
      chunk_count: number;
      object_id: string | null;
      object_bucket: string | null;
      copy_error: string | null;
      loaded: boolean;
      hydration_status: string;
      hydration_attempt: number;
      hydration_error_code: string | null;
    }[]
  >`
    SELECT
      a.blob_id,
      a.content_type,
      a.filename,
      blob.content_hash,
      blob.byte_length,
      blob.chunk_size,
      blob.chunk_count, blob.object_id, blob.object_bucket, blob.copy_error,
      blob.complete AS loaded, mc.hydration_status, mc.hydration_attempt, mc.hydration_error_code
    FROM mail.attachments a
    JOIN mail.message_contents mc ON mc.id = a.message_id
    JOIN mail.message_part_blobs blob ON blob.id = a.blob_id
    WHERE a.id = ${attachmentId}::uuid
      AND a.message_id = ${messageId}::uuid
      AND mc.mailbox_id = ${params.mailboxId}::uuid
      AND ${messageVisibleTo(visibility, sql`mc.id`)}
  `;
  if (!attachment) return fail(err.notFound("Attachment"));
  // A message whose links a policy turns off keeps its attachments closed as well, as remote content: the readers hide
  // them, and the download, the thumbnail and the capability read refuse them here.
  if (params.assess !== false) {
    const blocked = await messageLinksDisabled(params.mailboxId, messageId);
    if (!blocked.ok) return blocked;
    if (blocked.data) return attachmentsBlocked();
  }
  if (!attachment.loaded) {
    const state = messageAttachmentsState({
      attachmentsStored: attachment.hydration_status === "complete",
      hydrationStatus: attachment.hydration_status,
      hydrationAttempt: attachment.hydration_attempt,
      hydrationErrorCode: attachment.hydration_error_code,
    });
    return state === "complete" ? fail(err.notFound("Attachment")) : attachmentsNotLoaded(state);
  }
  const total = Number(attachment.byte_length);
  if (
    !Number.isSafeInteger(total) ||
    total < 0 ||
    !Number.isSafeInteger(attachment.chunk_size) ||
    attachment.chunk_size <= 0 ||
    !Number.isSafeInteger(attachment.chunk_count) ||
    attachment.chunk_count < 0 ||
    (!attachment.object_id && (total === 0 ? attachment.chunk_count !== 0 : attachment.chunk_count === 0))
  ) {
    return fail(err.internal("Attachment metadata is invalid"));
  }
  return ok({
    blobId: attachment.blob_id,
    total,
    chunkSize: attachment.chunk_size,
    chunkCount: attachment.chunk_count,
    object: readableMailObject(attachment),
    contentHash: attachment.content_hash,
    contentType: attachment.content_type,
    filename: attachment.filename,
  });
};

export { createAttachmentStream, readAttachmentPrefix } from "./message-blobs";
