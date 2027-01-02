import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { sql } from "@k2b/cloud";
import { logger, toPgTextArray } from "@k2b/cloud/services";
import { toPgUuidArray } from "@k2b/cloud/services/postgres";
import type { TransactionSQL } from "bun";
import type { ProviderConnectionInput } from "../contracts";
import { type ConnectorEnvelope, imapSmtpConnector, MAX_IMAP_LITERAL_BYTES } from "./connectors";
import { databaseErrorFacts } from "./database-errors";
import { isSentFolder } from "./follow-up-scope";
import { enqueueMailInvalidation } from "./live";
import {
  hydrationHtmlBytes,
  lockMessageConversations,
  type MessageTextContent,
  readFirstText,
  readMessageText,
  storeMessageText,
} from "./message-hydration";
import { lockMessageSource } from "./message-source-lock";
import { isMessageTextStored } from "./message-text-state";
import { estimateHydrationWorkingSet, withProcessingMemory } from "./processing-memory-budget";
import { providerErrorCode } from "./provider-errors";
import { providerLeaseWaitedForByCommand } from "./provider-operation-lock";
import { startReceivedEvent } from "./received-event";
import { endBytes, type FirstTextPlan, LARGE_MESSAGE_BYTES, planFirstText, readWithoutLargeFiles } from "./text-first";

const log = logger("mail:arrival");

/** More new messages than this at once show their senders and subjects first. */
export const ARRIVAL_TEXT_MESSAGES = 20;
/** How long new messages wait for their text, from the moment Mail knows their senders and subjects. */
export const ARRIVAL_TEXT_WAIT_MS = 3_000;
const ARRIVAL_SOURCES_BYTES = 8 * 1024 * 1024;
/** A message with more HTML than this appears first, and the hydration job loads its text. */
const ARRIVAL_HTML_BYTES = 256 * 1024;
const PARALLEL_READS = 4;
/** A server that takes longer to send everything around the attachments loses its turn to send them ahead. */
const FIRST_TEXT_FETCH_MS = 15_000;
const COMMAND_CHECK_MS = 100;

/** The texts of arriving messages, by UID. */
export type ArrivalTexts = ReadonlyMap<string, MessageTextContent>;

type Arrival = {
  uid: string;
  message: ConnectorEnvelope;
  /** How to fetch the text of a large message. A small one is fetched whole. */
  plan: FirstTextPlan | null;
};

/**
 * Fetches and reads the text of a large message without its attachments. Null when the server no
 * longer has it, or when it is not divided as the server announced: the whole message then brings the
 * text.
 */
export const loadFirstText = async (params: {
  runtime: ProviderConnectionInput;
  folderPath: string;
  uidValidity: string;
  uid: number;
  mimeStructure: Record<string, unknown>;
  plan: FirstTextPlan;
  signal: AbortSignal;
  /** See `readFirstText`. */
  mayConvert?: () => boolean;
}): Promise<MessageTextContent | null> => {
  const { plan, mimeStructure, signal } = params;
  const tooSlow = AbortSignal.timeout(FIRST_TEXT_FETCH_MS);
  const fetchSignal = AbortSignal.any([signal, tooSlow]);
  const message = { uidValidity: params.uidValidity, uid: params.uid };
  const fetchSource = async (): Promise<Buffer | null> => {
    const ends = await imapSmtpConnector.fetchMessageEnds(
      params.runtime,
      params.folderPath,
      { ...message, beginningBytes: plan.stretches[0]?.maxBytes ?? 0, endStart: plan.endStart, endBytes: endBytes(plan) },
      fetchSignal,
    );
    return (
      ends &&
      readWithoutLargeFiles(plan, ends, async (start, maxBytes) => {
        const piece = await imapSmtpConnector.fetchSourcePiece(
          params.runtime,
          params.folderPath,
          { ...message, start, maxBytes },
          fetchSignal,
        );
        return piece?.bytes ?? null;
      })
    );
  };
  const source = await fetchSource().catch((error: unknown) => {
    if (signal.aborted || !tooSlow.aborted) throw error;
    throw Object.assign(new Error("The mail server did not send the text of a message in time"), { code: "ETIMEOUT", cause: error });
  });
  if (!source) return null;
  return withProcessingMemory(
    {
      weightBytes: estimateHydrationWorkingSet({
        sourceBytes: source.length,
        htmlBytes: hydrationHtmlBytes(mimeStructure, source.length),
      }),
      label: "first text",
      signal,
    },
    () => readFirstText({ source, plan, mimeStructure, signal, mayConvert: params.mayConvert }),
  );
};

/**
 * The messages whose text this turn fetches: small ones whole, and of a large one the text without
 * the attachments, unless its parts do not name the text. It leaves out a message with much HTML,
 * and one that Mail already holds with its text, such as one that another program moved here. A
 * wrong guess only leaves the text to the hydration job. The commit decides exactly.
 */
const arrivalsToFetch = async (mailboxId: string, folderId: string, messages: ConnectorEnvelope[]): Promise<Arrival[]> => {
  const messageIds = messages.flatMap((message) => (message.messageId ? [message.messageId.toLowerCase()] : []));
  const [folder] = await sql<{ sent: boolean; known: { id: string; size: number }[] }[]>`
    SELECT ${isSentFolder(sql`${folderId}::uuid`)} AS sent, COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', lower(known.message_id), 'size', known.size_bytes))
      FROM mail.message_contents known
      WHERE known.mailbox_id = ${mailboxId}::uuid AND known.message_id IS NOT NULL
        AND lower(known.message_id) = ANY(${toPgTextArray(messageIds)}::text[]) AND ${isMessageTextStored(sql`known`)}
    ), '[]'::jsonb) AS known
  `;
  if (!folder || folder.sent) return [];
  const known = new Set(folder.known.map((message) => `${message.size}:${message.id}`));
  let bytes = 0;
  return messages.flatMap((message) => {
    if (message.remoteRef.kind !== "imap") return [];
    if (hydrationHtmlBytes(message.mimeStructure, message.sizeBytes) > ARRIVAL_HTML_BYTES) return [];
    if (message.messageId && known.has(`${message.sizeBytes}:${message.messageId.toLowerCase()}`)) return [];
    const plan = message.sizeBytes > LARGE_MESSAGE_BYTES ? planFirstText(message.mimeStructure, message.sizeBytes) : null;
    if (message.sizeBytes > LARGE_MESSAGE_BYTES && !plan) return [];
    const fetchedBytes = plan ? plan.maxBytes : message.sizeBytes;
    if (bytes + fetchedBytes > ARRIVAL_SOURCES_BYTES) return [];
    bytes += fetchedBytes;
    return [{ uid: String(message.remoteRef.uid), message, plan }];
  });
};

/** Hands a source to the parser in pieces, so one large message does not keep the process busy in one go. */
const inPieces = (source: Buffer): Readable =>
  Readable.from(
    (async function* () {
      for (let offset = 0; offset < source.length; offset += 64 * 1024) {
        yield source.subarray(offset, offset + 64 * 1024);
        await new Promise((resolve) => setImmediate(resolve));
      }
    })(),
    { highWaterMark: 1 },
  );

/**
 * Fetches and reads the text of messages that just arrived, over the connection that found them.
 *
 * It returns what is ready when all are read, when a person's action waits for the mailbox, or
 * ARRIVAL_TEXT_WAIT_MS after `knownSince`, whichever comes first. From then on it starts no step
 * that converts a text. The hydration job loads the rest. It never opens a connection, and stopping
 * early closes the one it uses, so a caller does the rest of its provider work first. A message that
 * cannot be fetched or read never fails the others or the turn.
 */
export const loadArrivalTexts = async (params: {
  runtime: ProviderConnectionInput;
  remoteResourceId: string;
  mailboxId: string;
  folderId: string;
  folderPath: string;
  uidValidity: string;
  messages: ConnectorEnvelope[];
  /** `performance.now()` when Mail knew the senders and subjects. */
  knownSince: number;
  signal: AbortSignal;
}): Promise<ArrivalTexts> => {
  const texts = new Map<string, MessageTextContent>();
  const waitMs = (): number => params.knownSince + ARRIVAL_TEXT_WAIT_MS - performance.now();
  const commandWaits = () => providerLeaseWaitedForByCommand(params.remoteResourceId);
  const arrivals = await arrivalsToFetch(params.mailboxId, params.folderId, params.messages);
  if (arrivals.length === 0 || waitMs() <= 0 || (await commandWaits())) return texts;

  const stop = new AbortController();
  const signal = AbortSignal.any([params.signal, stop.signal]);
  const small = arrivals.filter((arrival) => !arrival.plan);
  const byUid = new Map(small.map((arrival) => [Number(arrival.uid), arrival]));
  const fetched: { arrival: Arrival; source: Buffer }[] = [];
  const reads: Promise<void>[] = [];
  /** Asked before each step. It reads the clock itself and does not rely on the timer of `giveUp`. */
  const mayConvert = (): boolean => {
    if (waitMs() <= 0) stop.abort();
    return !signal.aborted;
  };
  const failed = (error: unknown): void => {
    if (!signal.aborted)
      log.warn("Mail left the text of new messages to the hydration job", { code: providerErrorCode(error, "ARRIVAL_TEXT_FAILED") });
  };
  const readNext = async (): Promise<void> => {
    for (let next = fetched.shift(); next && mayConvert(); next = fetched.shift()) {
      const { arrival, source } = next;
      const { mimeStructure } = arrival.message;
      try {
        const text = await withProcessingMemory(
          {
            weightBytes: estimateHydrationWorkingSet({
              sourceBytes: source.length,
              htmlBytes: hydrationHtmlBytes(mimeStructure, source.length),
            }),
            label: "arrival",
            signal,
          },
          () => readMessageText({ source: inPieces(source), mimeStructure, signal, mayConvert }),
        );
        if (!signal.aborted) texts.set(arrival.uid, text);
      } catch (error) {
        failed(error);
      }
    }
  };
  let reading = 0;
  let bytes = 0;
  const loadSmall = (): Promise<void> =>
    imapSmtpConnector
      .fetchSmallSources(
        params.runtime,
        params.folderPath,
        {
          uidValidity: params.uidValidity,
          messages: small.map(({ uid, message }) => ({ uid: Number(uid), sizeBytes: message.sizeBytes })),
          maxBytes: LARGE_MESSAGE_BYTES,
        },
        (uid, source) => {
          const arrival = byUid.get(uid);
          bytes += source.length;
          if (!arrival || bytes > ARRIVAL_SOURCES_BYTES) return;
          fetched.push({ arrival, source });
          if (reading >= PARALLEL_READS) return;
          reading += 1;
          reads.push(
            readNext().finally(() => {
              reading -= 1;
            }),
          );
        },
        signal,
      )
      .catch(failed);
  const load = async (): Promise<void> => {
    if (small.length > 0) await loadSmall();
    for (const { uid, message, plan } of arrivals) {
      if (!plan || !mayConvert()) continue;
      try {
        const text = await loadFirstText({
          runtime: params.runtime,
          folderPath: params.folderPath,
          uidValidity: params.uidValidity,
          uid: Number(uid),
          mimeStructure: message.mimeStructure,
          plan,
          signal,
          mayConvert,
        });
        if (text && !signal.aborted) texts.set(uid, text);
      } catch (error) {
        failed(error);
      }
    }
    // No read starts another one, so the list is complete once the sources are here.
    await Promise.all(reads);
  };
  const giveUp = async (): Promise<void> => {
    while (waitMs() > 0) {
      await delay(Math.min(COMMAND_CHECK_MS, waitMs()), undefined, { signal });
      if (await commandWaits()) return;
    }
  };
  try {
    await Promise.race([load(), giveUp().catch(() => undefined)]);
  } finally {
    stop.abort();
  }
  params.signal.throwIfAborted();
  // A read that ends after this point must not change what the caller stores.
  return new Map(texts);
};

/**
 * Stores the texts of messages that this transaction just projected, and returns the messages the
 * hydration job still has to load: those without their text, and those whose attachments follow. One
 * text the database refuses is left to that job, where it counts as a failed attempt, instead of
 * holding back the others.
 */
export const storeArrivalTexts = async (
  tx: TransactionSQL,
  params: { mailboxId: string; messages: { id: string; internalDate: Date; text: MessageTextContent | undefined }[] },
): Promise<{ withoutText: string[]; attachmentsFollow: string[]; withAttachments: string[] }> => {
  const withoutText = new Set(params.messages.filter((message) => !message.text).map((message) => message.id));
  const attachmentsFollow: string[] = [];
  const withAttachments: string[] = [];
  const arrived = params.messages
    .flatMap((message) => (message.text ? [{ ...message, text: message.text }] : []))
    // The newest message decides the work status, so its conversation changes once.
    .sort((left, right) => right.internalDate.getTime() - left.internalDate.getTime());
  if (arrived.length === 0) return { withoutText: [...withoutText], attachmentsFollow, withAttachments };

  await lockMessageSource(
    tx,
    params.mailboxId,
    ...arrived.flatMap((message) => (message.text.source ? [message.text.source.contentHash] : [])),
  );
  await lockMessageConversations(
    tx,
    arrived.map((message) => message.id),
  );
  const stored: string[] = [];
  for (const { id, text } of arrived) {
    try {
      const result = await tx.savepoint(async () => {
        // Only a message without any earlier try takes its text here: not a known message with its
        // text, and not one that Mail sent.
        const [fresh] = await tx<{ size_bytes: string | number }[]>`
          UPDATE mail.message_contents
          SET source_blob_id = ${text.source?.id ?? null}::uuid, source_hash = ${text.source?.contentHash ?? null},
            hydration_attempt = ${text.source ? 1 : 0}
          WHERE id = ${id}::uuid AND hydration_status = 'envelope' AND hydration_attempt = 0
          RETURNING size_bytes
        `;
        if (!fresh) return null;
        const tooLarge = !text.source && Number(fresh.size_bytes) > MAX_IMAP_LITERAL_BYTES;
        const stored = await storeMessageText(tx, { messageId: id, mailboxId: params.mailboxId, text, arrives: true, tooLarge });
        return { ...stored, attachmentsFollow: !text.source && !tooLarge };
      });
      if (!result) {
        withoutText.add(id);
        continue;
      }
      stored.push(result.canonicalMessageId ?? id);
      if (result.attachmentsFollow) attachmentsFollow.push(id);
      else if (text.source && result.hasAttachments) withAttachments.push(id);
    } catch (error) {
      log.warn("Mail left the text of a new message to the hydration job", { messageId: id, ...databaseErrorFacts(error) });
      withoutText.add(id);
    }
  }
  // A copy of a message that has its text already starts the event here. The others wait for their text.
  for (const { id } of arrived) if (withoutText.has(id)) await startReceivedEvent(tx, id);
  // An open conversation reads its messages again only when it is named.
  if (stored.length > 0) {
    const conversations = await tx<{ conversation_id: string }[]>`
      SELECT DISTINCT conversation_id FROM mail.conversation_messages WHERE message_id = ANY(${toPgUuidArray(stored)}::uuid[])
    `;
    for (const { conversation_id } of conversations) {
      await enqueueMailInvalidation(tx, { mailboxId: params.mailboxId, conversationId: conversation_id });
    }
  }
  return { withoutText: [...withoutText], attachmentsFollow, withAttachments };
};
