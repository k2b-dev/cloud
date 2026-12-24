import type { SQL } from "bun";
import type { MailMessage } from "../../contracts/outgoing-mail";
import { lockMailCall, type MailAcceptanceCall, startMailAcceptance } from "./acceptance";
import {
  cancelMailStreams,
  deleteMailObjects,
  MAIL_ATTACHMENT_UPLOAD_MS,
  type UploadedAttachments,
  uploadMailAttachments,
} from "./attachments";
import { mailBacklogFull, mailBatchId } from "./bulk";
import {
  type AcceptedProfile,
  allowedMailProfile,
  insertMailMessage,
  type MailAcceptanceOptions,
  MailQuotaError,
  type MessageRow,
  mailQuotaUsed,
  outgoingMailMessages,
  recordMailBatch,
} from "./messages";
import { OutgoingMailError } from "./store";
import { mailAttachments, mailDrainJob, mailSettled, submitMailDrain } from "./sync";

type BatchItem = { id: string; message: MailMessage; existing?: MessageRow; uploaded: UploadedAttachments };
type AcceptedBatch = { batchId: string; rows: MessageRow[]; created: MessageRow[] };
const lockBatchApp = async (db: SQL, appId: string, call: MailAcceptanceCall) => {
  // One app lock serializes batches with batches and keyed sends without per-key locks.
  // Lock order: policy -> app -> key (send only) -> quota -> backlog -> call.
  await db`SELECT pg_advisory_xact_lock_shared(hashtextextended('outgoing_mail.policy', 0))`;
  await call.bound(db);
  await db`SELECT pg_advisory_xact_lock(hashtextextended(${appId}, 5))`;
};
/** Retain uploads when a lost COMMIT response cannot be resolved by a recovery read. */
export class MailAcceptanceUnknown extends OutgoingMailError {
  constructor() {
    super("mail_unavailable", "Outgoing mail acceptance could not be determined. Retry with the same keys.", 502);
  }
}
const checkBatch = async (db: SQL, appId: string, items: readonly BatchItem[], call: MailAcceptanceCall) => {
  const profiles = new Map<string, AcceptedProfile>();
  // Stable order for batches that request multiple profiles.
  for (const key of [...new Set(items.map((item) => item.message.profile))].sort()) {
    await call.bound(db);
    profiles.set(key ?? "", await allowedMailProfile(db, appId, key));
  }
  const totals = new Map<string, { profile: AcceptedProfile; recipients: number; count: number }>();
  for (const item of items) {
    const profile = profiles.get(item.message.profile ?? "")!;
    if (item.uploaded.metadata.reduce((sum, attachment) => sum + attachment.size, 0) > profile.max_attachment_bytes)
      throw new OutgoingMailError("attachments_too_large", "Attachments exceed the profile's total byte limit.");
    const total = totals.get(profile.id) ?? { profile, recipients: 0, count: 0 };
    total.recipients += item.message.to.length;
    total.count++;
    totals.set(profile.id, total);
  }
  for (const id of [...totals.keys()].sort()) {
    const { profile, recipients, count } = totals.get(id)!;
    // Same quota lock as immediate acceptance, plus a profile-wide backlog lock across apps.
    await call.bound(db);
    await db`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify([appId, id])}, 2))`;
    await call.bound(db);
    await db`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 3))`;
    const used = await mailQuotaUsed(db, appId, id);
    if (profile.daily_recipient_limit !== null && used + recipients > profile.daily_recipient_limit)
      throw new MailQuotaError(profile.daily_recipient_limit, used, recipients);
    const [backlog] = await db<{ queued: number }[]>`SELECT count(*)::int AS queued FROM outgoing_mail.messages
      WHERE profile_id = ${id}::uuid AND lane = 'bulk' AND status = 'queued'`;
    if (mailBacklogFull(backlog?.queued ?? 0, count, profile.pace_per_minute))
      throw new OutgoingMailError("backlog_full", "The profile's bulk queue exceeds 24 hours of delivery capacity.", 409);
  }
  return profiles;
};
export const outgoingMailBatches = {
  async accept(
    appId: string,
    proposed: string,
    items: readonly BatchItem[],
    options: MailAcceptanceOptions | undefined,
    call: MailAcceptanceCall,
  ): Promise<AcceptedBatch> {
    let result: AcceptedBatch | undefined;
    try {
      return await call.record(async (tx) => {
        await lockBatchApp(tx, appId, call);
        const known: (MessageRow | undefined)[] = [];
        for (const item of items) {
          call.check();
          known.push(await outgoingMailMessages.known(appId, item.message.key, tx));
        }
        const fresh = items.filter((_, index) => !known[index]);
        if (fresh.some((item) => item.existing))
          throw new OutgoingMailError(
            "mail_unavailable",
            "An idempotent mail record expired during acceptance. Retry with fresh attachments.",
          );
        const profiles = await checkBatch(tx, appId, fresh, call);
        await lockMailCall(tx, proposed);
        let batchId = mailBatchId(proposed, known);
        const rows: MessageRow[] = [];
        const created: MessageRow[] = [];
        for (const [index, item] of items.entries()) {
          call.check();
          let row = known[index];
          if (!row) {
            row = await insertMailMessage(
              tx,
              appId,
              item.id,
              item.message,
              item.uploaded,
              profiles.get(item.message.profile ?? "")!,
              batchId,
              options,
            );
            if (row) created.push(row);
            else row = await outgoingMailMessages.known(appId, item.message.key, tx);
          }
          if (!row) throw new Error("Outgoing mail batch insert returned no row");
          rows.push(row);
        }
        if (!created.length) batchId = mailBatchId(proposed, rows);
        await recordMailBatch(
          appId,
          items.map((item) => item.message),
          rows,
          batchId,
          tx,
        );
        result = { batchId, rows, created };
        return result;
      });
    } catch (error) {
      const recorded = result?.created[0];
      if (result && recorded && call.acceptance === "unknown") {
        // COMMIT may have lost its response, so the batch counts as recorded if its first new message is.
        try {
          if (await call.settle(proposed, (tx) => outgoingMailMessages.read(recorded.id, appId, tx))) return result;
        } catch {
          throw new MailAcceptanceUnknown();
        }
      }
      throw error;
    }
  },
};
const deleteUploads = async (items: readonly BatchItem[]) => {
  for (const item of items) await deleteMailObjects(item.uploaded.refs).catch(() => {});
};
export const enqueueMail = async (
  appId: string,
  messages: readonly MailMessage[],
  options?: MailAcceptanceOptions,
  call: MailAcceptanceCall = startMailAcceptance({ keyed: messages.some((message) => message.key !== undefined) }),
): Promise<{ batchId: string; ids: string[] }> => {
  const items: BatchItem[] = [];
  try {
    for (const message of messages) {
      items.push({ id: crypto.randomUUID(), message, uploaded: { metadata: [], refs: [] } });
    }
    const profiles = await call.transaction(async (tx) => {
      await lockBatchApp(tx, appId, call);
      for (const item of items) {
        call.check();
        item.existing = await outgoingMailMessages.known(appId, item.message.key, tx);
        if (item.existing) cancelMailStreams(item.message.attachments);
      }
      // Earlier calls with these keys have ended; what they recorded is known now.
      call.nothingRecorded();
      return checkBatch(
        tx,
        appId,
        items.filter((item) => !item.existing),
        call,
      );
    });
    const fresh = items.filter((item) => !item.existing);
    if (fresh.length) await call.within(() => Promise.all([mailDrainJob().ready(), mailSettled().ready(), mailAttachments().ready()]));
    const deadline = Date.now() + MAIL_ATTACHMENT_UPLOAD_MS;
    for (const item of fresh)
      item.uploaded = await call.within(() =>
        uploadMailAttachments(
          item.id,
          item.message.attachments ?? [],
          profiles.get(item.message.profile ?? "")!.max_attachment_bytes,
          deadline,
          call.signal,
        ),
      );
    const accepted = await outgoingMailBatches.accept(appId, crypto.randomUUID(), items, options, call);
    const createdIds = new Set(accepted.created.map((row) => row.id));
    await call.tidy(deleteUploads(items.filter((item) => !createdIds.has(item.id))));
    for (const id of new Set(accepted.created.flatMap((row) => (row.profile_id ? [row.profile_id] : []))))
      void submitMailDrain(id).catch(() => {});
    return { batchId: accepted.batchId, ids: accepted.rows.map((row) => row.id) };
  } catch (error) {
    for (const message of messages) cancelMailStreams(message.attachments);
    // Only an indeterminate COMMIT retains objects for the 48-hour expiry.
    if (call.acceptance === "not_accepted") await call.tidy(deleteUploads(items));
    throw error;
  }
};
