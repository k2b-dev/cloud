import type { MailMessage, MailRecord } from "../../contracts/outgoing-mail";
import { type MailAcceptanceCall, startMailAcceptance } from "./acceptance";
import { cancelMailStreams, deleteMailObjects, uploadMailAttachments } from "./attachments";
import {
  allowedMailProfile,
  lockMailKey,
  type MailAcceptanceOptions,
  MailQuotaError,
  type MessageRow,
  mailActors,
  mailQuotaUsed,
  messageRecord,
  outgoingMailMessages,
  recordMailSend,
} from "./messages";
import { mailAttachments, mailSendJob, mailSettled, submitMail } from "./sync";

export const MAIL_WAIT_MS = 30_000;
export const waitForMail = async (appId: string, initial: MailRecord, signal?: AbortSignal): Promise<MailRecord> => {
  if (signal?.aborted || !["queued", "sending"].includes(initial.status)) return initial;
  const controller = new AbortController();
  let wake: (() => void) | undefined;
  const abort = () => {
    controller.abort();
    wake?.();
  };
  signal?.addEventListener("abort", abort, { once: true });
  const deadline = setTimeout(abort, MAIL_WAIT_MS);
  // A lost wakeup cannot lose a result: Postgres is polled independently.
  const follower = (async () => {
    try {
      for await (const _event of mailSettled().follow({ tenantId: initial.id, signal: controller.signal })) wake?.();
    } catch {
      /* Postgres polling remains authoritative while Sync is unavailable. */
    }
  })();
  const read = async () => {
    if (controller.signal.aborted) return undefined;
    let release: (() => void) | undefined;
    const stopped = new Promise<undefined>((resolve) => {
      release = () => resolve(undefined);
      controller.signal.addEventListener("abort", release, { once: true });
    });
    try {
      return await Promise.race([outgoingMailMessages.read(initial.id, appId).catch(() => undefined), stopped]);
    } finally {
      if (release) controller.signal.removeEventListener("abort", release);
    }
  };
  let current = initial;
  try {
    while (!controller.signal.aborted) {
      const row = await read();
      if (row) current = { ...messageRecord(row), ...(initial.actor ? { actor: initial.actor } : {}) };
      if (!row || (current.status !== "sending" && (current.status !== "queued" || row.attempt_count > 0))) return current;
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          wake = undefined;
          resolve();
        };
        const timer = setTimeout(finish, 2000);
        wake = finish;
        if (controller.signal.aborted) finish();
      });
    }
    return current;
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener("abort", abort);
    controller.abort();
    void follower;
  }
};
/** The mail is accepted already, so an answer without a name is better than a failure. */
const namedRecord = async (row: MessageRow): Promise<MailRecord> =>
  messageRecord(row, row.actor_id ? (await mailActors([row]).catch(() => []))[0] : null);
export const sendMail = async (
  appId: string,
  message: MailMessage,
  signal?: AbortSignal,
  options?: MailAcceptanceOptions,
  call: MailAcceptanceCall = startMailAcceptance({ keyed: message.key !== undefined }),
): Promise<MailRecord> => {
  const known = async (row: MessageRow) => {
    cancelMailStreams(message.attachments);
    await call.tidy(recordMailSend(appId, message, row));
    return namedRecord(row);
  };
  const existing = await call.within(() => outgoingMailMessages.known(appId, message.key));
  if (existing) return known(existing);
  const checked = await call.transaction(async (tx) => {
    if (message.key !== undefined) {
      // An earlier call with this key can still be committing. Its locks end with it, so this read settles the key.
      await lockMailKey(tx, appId, message.key, call);
      const existing = await outgoingMailMessages.known(appId, message.key, tx);
      if (existing) return { existing };
      call.nothingRecorded();
      await call.bound(tx);
    }
    const profile = await allowedMailProfile(tx, appId, message.profile);
    if (profile.daily_recipient_limit !== null) {
      const used = await mailQuotaUsed(tx, appId, profile.id);
      if (used + message.to.length > profile.daily_recipient_limit)
        throw new MailQuotaError(profile.daily_recipient_limit, used, message.to.length);
    }
    return { profile };
  });
  if (checked.existing) return known(checked.existing);
  // Ensure coordination storage is reachable before accepting durable mail.
  await call.within(() => Promise.all([mailSendJob().ready(), mailSettled().ready(), mailAttachments().ready()]));
  const id = crypto.randomUUID();
  const uploaded = await call.within(() =>
    uploadMailAttachments(id, message.attachments ?? [], checked.profile.max_attachment_bytes, undefined, call.signal),
  );
  let accepted: Awaited<ReturnType<typeof outgoingMailMessages.accept>>;
  try {
    accepted = await outgoingMailMessages.accept(appId, id, message, uploaded, options, call);
  } catch (error) {
    // If the commit reply was lost, or another call won while this transaction
    // failed, an existing record still owns the outcome and its objects.
    const own =
      call.acceptance === "unknown"
        ? await call.settle(id, (tx) => outgoingMailMessages.read(id, appId, tx)).catch(() => undefined)
        : undefined;
    const recovered = own ?? (await call.within(() => outgoingMailMessages.known(appId, message.key)).catch(() => undefined));
    if (recovered) {
      if (recovered.id !== id) {
        await call.tidy(deleteMailObjects(uploaded.refs));
        await call.tidy(recordMailSend(appId, message, recovered));
      }
      void submitMail(recovered.id).catch(() => {});
      const record = await namedRecord(recovered);
      return waitForMail(appId, record, signal).catch(() => record);
    }
    // While the outcome is open, the transaction can still commit; keep its objects until their TTL.
    if (call.acceptance === "not_accepted") await call.tidy(deleteMailObjects(uploaded.refs));
    throw error;
  }
  if (!accepted.created) {
    await call.tidy(recordMailSend(appId, message, accepted.row));
    await call.tidy(deleteMailObjects(uploaded.refs));
    return namedRecord(accepted.row);
  }
  // From this point a row exists. A failed wakeup is recovered by Core.
  void submitMail(id).catch(() => {});
  const record = await namedRecord(accepted.row);
  return waitForMail(appId, record, signal).catch(() => record);
};
