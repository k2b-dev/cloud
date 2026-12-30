import { spyOn, test } from "bun:test";
import { startProcessSync } from "@k2b/cloud";
import { createAppEventTestHarness } from "@k2b/cloud/events/testing";
import { initializeTestPlatform } from "../../../../../../scripts/fixtures/platform";
import { mailCapabilities } from "../capabilities";
import * as arrivalText from "./arrival-text";
import { type ConnectorEnvelope, imapSmtpConnector } from "./connectors";
import * as providerLock from "./provider-operation-lock";
import { syncFolderBatch } from "./sync-runtime";

/** What `arrival-text.integration.test.ts` hands to the process that it kills. */
export type KilledTurn = {
  stopAt: "fetch" | "read" | "transaction" | "committed";
  databaseUrl: string;
  namespace: string;
  folderId: string;
  folderStableKey: string;
  mails: { envelope: Omit<ConnectorEnvelope, "remoteRef" | "internalDate" | "sentAt">; date: string; source: string }[];
};

test("one folder turn that stops where it is told to", async () => {
  const turn = JSON.parse(process.env.MAIL_ARRIVAL_KILLED_TURN ?? "") as KilledTurn;
  // The preload of the repository gives this process a database of its own; it works in the parent's.
  process.env.DATABASE_URL = turn.databaseUrl;
  process.env.SYNC_NAMESPACE = turn.namespace;
  await initializeTestPlatform("mail");
  createAppEventTestHarness("mail", mailCapabilities);
  await startProcessSync({ application: "mail" });

  const reach = async (step: KilledTurn["stopAt"]): Promise<void> => {
    if (step !== turn.stopAt) return;
    console.log("REACHED");
    await new Promise<never>(() => undefined);
  };
  const sources = turn.mails.map((mail) => Buffer.from(mail.source, "base64"));
  spyOn(imapSmtpConnector, "getFolderStatus").mockResolvedValue({
    uidValidity: "10",
    uidNext: sources.length + 1,
    highestModseq: "1",
    messages: sources.length,
  });
  spyOn(imapSmtpConnector, "fetchEnvelopeBatch").mockResolvedValue({
    messages: turn.mails.map(({ envelope, date }, index) => ({
      ...envelope,
      internalDate: new Date(date),
      sentAt: new Date(date),
      remoteRef: { kind: "imap", folderStableKey: turn.folderStableKey, uidValidity: "10", uid: String(index + 1), modseq: null },
    })),
    nextHighUid: null,
  });
  spyOn(imapSmtpConnector, "fetchSmallSources").mockImplementation(async (_config, _path, request, deliver) => {
    await reach("fetch");
    for (const { uid } of request.messages) deliver(uid, sources[uid - 1]!);
  });

  const { acquireProviderLease } = providerLock;
  spyOn(providerLock, "acquireProviderLease").mockImplementation(async (params) => {
    const lease = await acquireProviderLease(params);
    // The parent gives the lease back, as its time limit does for a real killed process.
    console.log(`LEASE ${JSON.stringify(lease.lock, (_key, value) => (typeof value === "bigint" ? `${value}n` : value))}`);
    return lease;
  });
  const { loadArrivalTexts, storeArrivalTexts } = arrivalText;
  spyOn(arrivalText, "loadArrivalTexts").mockImplementation(async (params) => {
    const texts = await loadArrivalTexts(params);
    await reach("read");
    return texts;
  });
  spyOn(arrivalText, "storeArrivalTexts").mockImplementation(async (tx, params) => {
    const stored = await storeArrivalTexts(tx, params);
    await reach("transaction");
    return stored;
  });
  spyOn(providerLock, "releaseProviderLease").mockImplementation(() => reach("committed"));
  await syncFolderBatch(turn.folderId, async () => undefined);
}, 60_000);
