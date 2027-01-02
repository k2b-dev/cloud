import { sql } from "@k2b/cloud";
import { logger } from "@k2b/cloud/services";
import { publishMessageReceived } from "../app-events";
import { databaseErrorFacts } from "./database-errors";
import { isAllMailFolder, isTrashOrJunkFolder } from "./follow-up-scope";
import { lockMessageSource } from "./message-source-lock";
import { isMessageTextStored, MAX_HYDRATION_ATTEMPTS } from "./message-text-state";

/**
 * When Mail starts the `message.received` event of a message.
 *
 * `remote_message_refs.received_event_started` is the mark. It sits on the copy that the mailbox
 * received: `false` while the event waits, `true` once it has started, and NULL on every other
 * copy, on all mail from before the mark, and on copies of such mail. Copies move to the remaining
 * message when two are merged, also when a process of an earlier release merges them, so the
 * remaining message has every mark of both.
 *
 * Ask for a waiting mark with `IS FALSE`. Almost every copy has NULL, and only for this form does
 * Postgres count those out. With `= false` it expects the whole table and leaves the index aside.
 *
 * `message_contents.receipt_pending` is something else: the message arrived in All Mail, and its first
 * new copy in another folder will receive it.
 */

type SqlFragment = Bun.SQL.Query<unknown>;

const log = logger("mail:received-event");

/** How many waiting messages one query looks at. */
const WAITING_PER_PAGE = 500;
/** No event waits longer than this, also when Mail cannot even try to load a text, such as in a paused mailbox. */
const LONGEST_WAIT = "1 hour";

/** Whether a message has or had a copy outside All Mail. */
const wasFiled = (message: SqlFragment): SqlFragment => sql`EXISTS (
  SELECT 1 FROM mail.remote_message_refs copy WHERE copy.message_id = ${message}.id AND NOT ${isAllMailFolder(sql`copy.folder_id`)}
)`;

/** Whether one of its copies received a message under this release, so an event started or waits. */
const hasReceivedCopy = (message: SqlFragment): SqlFragment =>
  sql`EXISTS (SELECT 1 FROM mail.remote_message_refs copy WHERE copy.message_id = ${message}.id AND copy.received_event_started IS NOT NULL)`;

const hasStartedMark = (message: SqlFragment): SqlFragment =>
  sql`EXISTS (SELECT 1 FROM mail.remote_message_refs copy WHERE copy.message_id = ${message}.id AND copy.received_event_started)`;

const isJmap = (message: SqlFragment): SqlFragment =>
  sql`EXISTS (SELECT 1 FROM mail.remote_message_refs jmap WHERE jmap.message_id = ${message}.id AND jmap.remote_id IS NOT NULL)`;

/**
 * Whether `condition` holds for this message or for another one with the same source. Two messages
 * with one source stay apart when they are in different conversations. Two JMAP messages are never
 * the same.
 */
const holdsForSource = (message: SqlFragment, condition: (known: SqlFragment) => SqlFragment): SqlFragment => sql`(
  ${condition(message)} OR EXISTS (
    SELECT 1 FROM mail.message_contents known
    WHERE known.mailbox_id = ${message}.mailbox_id AND known.source_hash = ${message}.source_hash AND known.id <> ${message}.id
      AND known.hydration_status = 'complete' AND ${condition(sql`known`)}
      AND NOT ${isJmap(message)} AND NOT ${isJmap(sql`known`)}
  )
)`;

/** Whether a copy still lies where Mail found it, so a text can come from it. */
const isLiveCopy = (copy: SqlFragment): SqlFragment => sql`(
  ${copy}.stale_at IS NULL AND EXISTS (
    SELECT 1 FROM mail.message_placements placement WHERE placement.remote_message_ref_id = ${copy}.id AND placement.deleted_at IS NULL
  )
)`;

const hasLiveCopy = (message: SqlFragment): SqlFragment =>
  sql`EXISTS (SELECT 1 FROM mail.remote_message_refs copy WHERE copy.message_id = ${message}.id AND ${isLiveCopy(sql`copy`)})`;

/** Whether Mail has not given up on loading the whole message. */
const mayStillLoad = (message: SqlFragment): SqlFragment => sql`(
  ${message}.hydration_status = 'hydrating'
  OR (${message}.hydration_status <> 'complete' AND ${message}.hydration_attempt < ${MAX_HYDRATION_ATTEMPTS})
)`;

/**
 * Whether another message of the mailbox could have the same source, by what the server said about
 * both, and `condition` holds for it. Each branch has its own index. Mail without a Message-ID and
 * without a subject has none: nothing tells its copies apart from other mail, and Mail never merges
 * them, because each has a conversation of its own.
 */
const hasPossibleCopy = (message: SqlFragment, condition: SqlFragment): SqlFragment => {
  const other = (sameIdentity: SqlFragment): SqlFragment => sql`EXISTS (
    SELECT 1 FROM mail.message_contents other
    WHERE other.mailbox_id = ${message}.mailbox_id AND other.id <> ${message}.id AND other.size_bytes = ${message}.size_bytes
      AND ${sameIdentity} AND NOT ${isJmap(sql`other`)} AND ${condition}
  )`;
  return sql`(CASE
    WHEN ${message}.message_id IS NOT NULL
      THEN ${other(sql`other.message_id IS NOT NULL AND lower(other.message_id) = lower(${message}.message_id)`)}
    WHEN ${message}.normalized_subject <> ''
      THEN ${other(sql`other.message_id IS NULL AND other.normalized_subject <> '' AND other.normalized_subject = ${message}.normalized_subject`)}
    ELSE false
  END)`;
};

/** How many messages each look for an unread twin reads at most. */
const TWIN_LOOKUP = 200;

/**
 * Whether the mailbox has an unread message that could be the same as `known`, although neither has a
 * Message-ID or a subject, and `condition` holds for it. No index finds every such message. Mail looks
 * at those with the arrival time of `waiting`, which a move or copy keeps, and through those whose
 * source is still to come. With too many of them it cannot tell, and says yes.
 */
const hasUnreadTwin = (known: SqlFragment, waiting: SqlFragment, condition: (unread: SqlFragment) => SqlFragment): SqlFragment => {
  const isTwin = (unread: SqlFragment): SqlFragment => sql`(
    ${unread}.hydration_status <> 'complete' AND ${unread}.id <> ${known}.id AND ${unread}.size_bytes = ${known}.size_bytes
    AND ${unread}.message_id IS NULL AND ${unread}.normalized_subject = '' AND ${condition(unread)}
  )`;
  const isAmong = (messages: SqlFragment): SqlFragment =>
    sql`(SELECT count(*) = ${TWIN_LOOKUP} OR bool_or(${isTwin(sql`unread`)}) FROM (${messages} LIMIT ${TWIN_LOOKUP}) unread) IS TRUE`;
  // Each one has the conditions and the order of its index, so that Postgres uses it.
  const sameTime = sql`
    SELECT dated.* FROM mail.message_contents dated
    WHERE dated.mailbox_id = ${known}.mailbox_id AND dated.internal_date = ${waiting}.internal_date
    ORDER BY dated.internal_date DESC, dated.id DESC
  `;
  const queued = sql`
    SELECT queued.* FROM mail.message_contents queued
    WHERE queued.mailbox_id = ${known}.mailbox_id AND (
      queued.hydration_status = ANY (ARRAY['envelope'::text, 'headers'::text, 'body'::text])
      OR (queued.hydration_status = 'failed'::text AND queued.hydration_attempt < 5)
    )
    ORDER BY queued.hydration_status, queued.internal_date DESC, queued.id
  `;
  const loading = sql`
    SELECT 1 FROM mail.message_contents loading
    WHERE loading.hydration_status = 'hydrating' AND loading.mailbox_id = ${known}.mailbox_id AND ${isTwin(sql`loading`)}
  `;
  return sql`(${isAmong(sameTime)} OR EXISTS (${loading}) OR ${isAmong(queued)})`;
};

/**
 * When Mail stored the copy with which the mailbox received a message that has no mark, or NULL.
 * That is its first copy outside All Mail, unless it lies in Trash or Junk. References keep every
 * copy a message ever had, so a message that was moved still has it.
 *
 * A process of an earlier release can merge a copy that waits into such a message. The copies that
 * the message began with still tell then. The first copy would not: of two copies that arrive at
 * the same time, the one without the mark can be the first.
 */
const receivedWithoutMarkAt = (message: SqlFragment): SqlFragment => sql`(CASE
  WHEN NOT ${hasReceivedCopy(message)} THEN (
    SELECT CASE WHEN NOT ${isTrashOrJunkFolder(sql`copy.folder_id`)} THEN copy.first_seen_at END
    FROM mail.remote_message_refs copy
    WHERE copy.message_id = ${message}.id AND NOT ${isAllMailFolder(sql`copy.folder_id`)}
    ORDER BY copy.first_seen_at, copy.id
    LIMIT 1
  )
  ELSE (
    SELECT CASE WHEN bool_and(copy.received_event_started IS NULL)
      AND bool_or(NOT ${isAllMailFolder(sql`copy.folder_id`)} AND NOT ${isTrashOrJunkFolder(sql`copy.folder_id`)})
      THEN min(copy.first_seen_at) END
    FROM mail.remote_message_refs copy
    WHERE copy.message_id = ${message}.id AND copy.first_seen_at = ${message}.created_at
  )
END)`;

const hasCopyUntil = (message: SqlFragment, time: SqlFragment): SqlFragment =>
  sql`EXISTS (SELECT 1 FROM mail.remote_message_refs copy WHERE copy.message_id = ${message}.id AND copy.first_seen_at <= ${time})`;

/**
 * Whether Mail may have stored the new message that `waiting` belongs to before, or together with,
 * the copy that `known` was received with at `time`. Every folder counts, and so does a copy without
 * a mark. What could be a copy of the new message counts like one, because the event starts in doubt:
 * - a copy of `waiting`;
 * - an older copy of `known`, such as one in All Mail or one that a merge brought;
 * - a copy of a third message with the same source, or of one whose source is not there yet.
 */
const mayHaveArrivedBy = (waiting: SqlFragment, known: SqlFragment, time: SqlFragment): SqlFragment => {
  const isThird = (other: SqlFragment): SqlFragment => sql`(${other}.id <> ${waiting}.id AND ${hasCopyUntil(other, time)})`;
  return sql`(
    (${waiting}.id <> ${known}.id AND ${hasCopyUntil(waiting, time)})
    OR EXISTS (
      SELECT 1 FROM mail.remote_message_refs older WHERE older.message_id = ${known}.id AND older.first_seen_at < ${time}
    )
    OR EXISTS (
      SELECT 1 FROM mail.message_contents third
      WHERE third.mailbox_id = ${known}.mailbox_id AND third.source_hash = ${known}.source_hash AND third.id <> ${known}.id
        AND third.hydration_status = 'complete' AND ${isThird(sql`third`)}
    )
    OR ${hasPossibleCopy(known, sql`(other.hydration_status <> 'complete' AND ${isThird(sql`other`)})`)}
    OR (CASE WHEN ${known}.message_id IS NULL AND ${known}.normalized_subject = '' THEN ${hasUnreadTwin(known, waiting, isThird)} ELSE false END)
  )`;
};

/**
 * Mail without a mark has no record of an event: mail from before the mark, and a copy that Mail
 * found when it read a folder for the first time or caught up on one. Such a copy replaces the event
 * of a new message only if Mail stored it before the first copy of that message, in whichever folder
 * that one lies. This is the only place that compares the two.
 */
const comparedWithNewMail = (known: SqlFragment, waiting: SqlFragment, isEarlier: boolean): SqlFragment => sql`EXISTS (
  SELECT 1 FROM (SELECT ${receivedWithoutMarkAt(known)} AS at OFFSET 0) received
  WHERE received.at IS NOT NULL AND ${mayHaveArrivedBy(waiting, known, sql`received.at`)} = ${!isEarlier}::boolean
)`;

/** Whether the mailbox received `known`, which has no mark, before the mail that `waiting` brought. */
const wasReceivedEarlier = (known: SqlFragment, waiting: SqlFragment): SqlFragment =>
  sql`(NOT ${known}.receipt_pending AND ${comparedWithNewMail(known, waiting, true)})`;

/**
 * Whether the event of a message has to wait, because what loads next can show that the message is a
 * copy and merge it away:
 * - its text is missing, and it loads right now or the received copy still lies where it arrived;
 * - its whole source is missing, and another message could have the same one. This is a large
 *   message that appeared with its text, or one that was moved before its text came;
 * - it is complete, and a message whose event has started could still turn out to be the same.
 * Mail that is given up on does not wait, and neither does a JMAP message, which is never merged.
 */
const hasToWait = (message: SqlFragment): SqlFragment => sql`(
  NOT ${isJmap(message)} AND EXISTS (
    SELECT 1 FROM mail.remote_message_refs received
    WHERE received.message_id = ${message}.id AND received.received_event_started IS FALSE
      AND received.first_seen_at > now() - ${LONGEST_WAIT}::interval
  ) AND (
    (${mayStillLoad(message)} AND (
      (NOT ${isMessageTextStored(message)} AND (${message}.hydration_status = 'hydrating' OR EXISTS (
        SELECT 1 FROM mail.remote_message_refs received
        WHERE received.message_id = ${message}.id AND received.received_event_started IS FALSE AND ${isLiveCopy(sql`received`)}
      )))
      OR (
        ${hasLiveCopy(message)}
        AND ${hasPossibleCopy(message, sql`(other.hydration_status = 'complete' OR ${mayStillLoad(sql`other`)})`)}
      )
    ))
    OR (
      ${message}.hydration_status = 'complete'
      AND ${hasPossibleCopy(message, sql`(${mayStillLoad(sql`other`)} AND ${hasStartedMark(sql`other`)} AND ${hasLiveCopy(sql`other`)})`)}
    )
  )
)`;

/**
 * After a merge: no copy of a message waits for an event that has started. `earlier`: no mark tells
 * of that event, so the copy gets none either, see `decideReceivedEvent`.
 */
export const settleReceivedEvent = (db: typeof sql, messageId: string, settled: "started" | "earlier") => db`
  UPDATE mail.remote_message_refs SET received_event_started = ${settled === "started" ? true : null}::boolean
  WHERE message_id = ${messageId}::uuid AND received_event_started IS FALSE
`;

/** What a merge has to know about the two messages before their copies become those of one. */
export const mergedReceivedEvent = (merged: SqlFragment, remaining: SqlFragment) => {
  /** Whether a message takes no event from the other one, which is only in All Mail so far. */
  const leavesEvent = (message: SqlFragment, other: SqlFragment): SqlFragment =>
    sql`(${message}.receipt_pending OR NOT ${wasFiled(message)} OR ${comparedWithNewMail(message, other, false)})`;
  return {
    /** One is only in All Mail and still waits for a new copy in another folder, and the other leaves it that. */
    waitsInAllMail: sql`(
      (${merged}.receipt_pending OR ${remaining}.receipt_pending)
      AND ${leavesEvent(merged, remaining)} AND ${leavesEvent(remaining, merged)}
      AND NOT ${hasReceivedCopy(merged)} AND NOT ${hasReceivedCopy(remaining)}
    )`,
    /** The event of one has started, so the one that waits for the other never does. */
    settled: sql`(CASE
      WHEN ${hasStartedMark(merged)} OR ${hasStartedMark(remaining)} THEN 'started'
      WHEN ${wasReceivedEarlier(merged, remaining)} OR ${wasReceivedEarlier(remaining, merged)} THEN 'earlier'
    END)`,
    /** Only the event of the message that goes away has started, so the remaining one takes its public ID. */
    namesMerged: sql`(${hasStartedMark(merged)} AND NOT ${hasStartedMark(remaining)} AND NOT ${wasReceivedEarlier(remaining, merged)})`,
  };
};

/**
 * Marks the copy that receives a new message, or notes that the message is only in All Mail. A copy
 * in Trash or Junk receives nothing.
 */
export const receiveNewMessage = async (
  db: typeof sql,
  copy: { messageId: string; folderId: string; remoteRefId: string },
): Promise<void> => {
  const folder = sql`${copy.folderId}::uuid`;
  await db`
    WITH unfiled AS (
      UPDATE mail.message_contents SET receipt_pending = true WHERE id = ${copy.messageId}::uuid AND ${isAllMailFolder(folder)}
    )
    UPDATE mail.remote_message_refs SET received_event_started = false
    WHERE id = ${copy.remoteRefId}::uuid AND NOT ${isAllMailFolder(folder)} AND NOT ${isTrashOrJunkFolder(folder)}
  `;
};

/**
 * The first copy outside All Mail receives a message that waited there. A copy in Trash or Junk, or one
 * that is not new mail (`arrives`), takes the event, and none starts.
 */
export const receiveWaitingMessage = async (
  db: typeof sql,
  copy: { messageId: string; folderId: string; remoteRefId: string; arrives: boolean },
): Promise<void> => {
  const folder = sql`${copy.folderId}::uuid`;
  await db`
    WITH taken AS (
      UPDATE mail.message_contents SET receipt_pending = false
      WHERE id = ${copy.messageId}::uuid AND receipt_pending AND NOT ${isAllMailFolder(folder)}
      RETURNING id
    )
    UPDATE mail.remote_message_refs received SET received_event_started = false
    FROM taken
    WHERE received.id = ${copy.remoteRefId}::uuid AND ${copy.arrives}::boolean AND NOT ${isTrashOrJunkFolder(folder)}
  `;
};

const isWaiting = (message: SqlFragment): SqlFragment =>
  sql`EXISTS (SELECT 1 FROM mail.remote_message_refs copy WHERE copy.message_id = ${message}.id AND copy.received_event_started IS FALSE)`;

/** Whether the event of a possible copy waits for this message. Nothing waits for mail without a mark. */
const isWaitedFor = (message: SqlFragment): SqlFragment =>
  sql`(CASE WHEN ${hasReceivedCopy(message)} THEN ${hasPossibleCopy(message, isWaiting(sql`other`))} ELSE false END)`;

/** After a merge: whether `startWaitingReceivedEvents` can find something to start. */
export const mayStartReceivedEvents = (message: SqlFragment): SqlFragment => sql`(${isWaiting(message)} OR ${isWaitedFor(message)})`;

export type DecidedReceivedEvent = {
  message: string;
  mailbox: string;
  state: "announced" | "earlier" | "waits" | "starts" | null;
  receipt_id: string | null;
  look_again: boolean;
};

/**
 * Decides on the event of one message and marks its copy, as part of the caller's statement: `found`
 * reads or updates `mail.message_contents` as `message` and ends with these columns. So a text that
 * is stored needs no further statement for it. `publishDecidedEvent` starts the event.
 *
 * Mail that was received `earlier` has no mark. Its new copy then loses its own instead of getting
 * `true`, which would say that an event of this release started. An older message that still waits
 * would take that for its own event.
 */
export const decideReceivedEvent = (found: (columns: SqlFragment) => SqlFragment): SqlFragment => {
  const message = sql`message`;
  const columns = sql`message.id, message.mailbox_id, message.short_id, ${isWaitedFor(message)} AS waited_for,
    (CASE WHEN NOT ${isWaiting(message)} THEN NULL
      WHEN ${holdsForSource(message, hasStartedMark)} THEN 'announced'
      WHEN ${holdsForSource(message, (known) => wasReceivedEarlier(known, message))} THEN 'earlier'
      WHEN ${hasToWait(message)} THEN 'waits' ELSE 'starts' END) AS state`;
  return sql`
    WITH found AS (${found(columns)}), marked AS (
      UPDATE mail.remote_message_refs copy SET received_event_started = CASE WHEN found.state <> 'earlier' THEN true END
      FROM found WHERE found.state IN ('announced', 'earlier', 'starts') AND copy.message_id = found.id AND copy.received_event_started IS FALSE
      RETURNING copy.id, copy.first_seen_at
    )
    SELECT found.short_id AS message, mailbox.short_id AS mailbox, found.state,
      (SELECT marked.id FROM marked ORDER BY marked.first_seen_at, marked.id LIMIT 1) AS receipt_id,
      (found.state IS NOT DISTINCT FROM 'waits' OR found.waited_for) AS look_again
    FROM found JOIN mail.mailboxes mailbox ON mailbox.id = found.mailbox_id
  `;
};

/**
 * Starts the event that `decideReceivedEvent` settled, unless the same mail was received before.
 * Returns whether the caller has to ask for `startWaitingReceivedEvents` after its commit: this
 * event still waits, or another one waited for this message. Two messages that load at the same
 * time do not see each other before that.
 */
export const publishDecidedEvent = async (tx: typeof sql, decided: DecidedReceivedEvent | undefined): Promise<boolean> => {
  if (decided?.receipt_id && decided.state === "starts")
    await publishMessageReceived(tx, { message: decided.message, mailbox: decided.mailbox, receiptId: decided.receipt_id });
  return decided?.look_again === true;
};

/** Starts the event of a message in the caller's transaction, unless none waits or it has to wait longer. */
export const startReceivedEvent = async (tx: typeof sql, messageId: string): Promise<void> => {
  const [decided] = await tx<DecidedReceivedEvent[]>`${decideReceivedEvent(
    (columns) => sql`SELECT ${columns} FROM mail.message_contents message WHERE message.id = ${messageId}::uuid`,
  )}`;
  await publishDecidedEvent(tx, decided);
};

type WaitingMessage = { id: string; mailbox_id: string; source_hash: string | null; received_at: Date; is_candidate: boolean };

/**
 * One page of the messages whose event waits, in the order of their IDs. `is_candidate` leaves out
 * most of them at little cost: the text of a message that lies where it arrived is still to come.
 * `decideReceivedEvent` looks at the others one by one. It is too large a question for many rows:
 * Postgres then compiles it first, which takes seconds.
 */
export const waitingMessagesPage = (after: string | null): SqlFragment => {
  const message = sql`message`;
  return sql`
    SELECT message.id, message.mailbox_id, message.source_hash, waiting.first_seen_at AS received_at,
      (${isMessageTextStored(message)} OR NOT ${mayStillLoad(message)} OR NOT ${isLiveCopy(sql`waiting`)}
        OR waiting.first_seen_at <= now() - ${LONGEST_WAIT}::interval) AS is_candidate
    FROM (
      SELECT copy.id, copy.message_id, copy.first_seen_at, copy.stale_at FROM mail.remote_message_refs copy
      WHERE copy.received_event_started IS FALSE AND (${after}::uuid IS NULL OR copy.message_id > ${after}::uuid)
      ORDER BY copy.message_id LIMIT ${WAITING_PER_PAGE}
    ) waiting JOIN mail.message_contents message ON message.id = waiting.message_id
    ORDER BY message.id
  `;
};

/**
 * Starts every event that waits for nothing any more, of one mailbox or of all. What the database
 * holds is enough to find them: callers ask for it after they committed a text, a failure or a move,
 * and a regular pass finds what a stopped process or one of an earlier release left. Never throws.
 */
export const startWaitingReceivedEvents = async (mailboxId: string | null = null): Promise<void> => {
  try {
    const ready = new Map<string, WaitingMessage>();
    for (let after: string | null = null; ; ) {
      const page: WaitingMessage[] = await sql<WaitingMessage[]>`${waitingMessagesPage(after)}`;
      for (const message of page)
        if (message.is_candidate && (mailboxId === null || message.mailbox_id === mailboxId) && !ready.has(message.id))
          ready.set(message.id, message);
      const last: string | undefined = page.at(-1)?.id;
      if (!last || page.length < WAITING_PER_PAGE) break;
      after = last;
    }
    const inOrder = [...ready.values()].sort((left, right) => left.received_at.getTime() - right.received_at.getTime());
    for (const { id, mailbox_id, source_hash } of inOrder) {
      try {
        await sql.begin(async (tx) => {
          // In the order of `storeMessageText`, and one message at a time.
          if (source_hash) await lockMessageSource(tx, mailbox_id, source_hash);
          const [unchanged] = await tx`
            SELECT 1 FROM mail.message_contents
            WHERE id = ${id}::uuid AND source_hash IS NOT DISTINCT FROM ${source_hash}
            FOR UPDATE
          `;
          // Whoever stored another source since then asks again.
          if (unchanged) await startReceivedEvent(tx, id);
        });
      } catch (error) {
        // One message never holds back the others.
        log.warn("Mail starts the event of a received message later", { messageId: id, ...databaseErrorFacts(error) });
      }
    }
  } catch (error) {
    log.warn("Mail starts the events of received messages later", databaseErrorFacts(error));
  }
};
