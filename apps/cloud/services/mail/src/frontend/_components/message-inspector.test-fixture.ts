import type { MessageInspector } from "../../contracts";

export const imap = {
  folderId: "Fold01",
  folderName: "Inbox",
  remotePath: "INBOX",
  uid: "42",
  uidValidity: "10",
  modseq: null,
  flags: [],
  keywords: [],
};
export const jmap = { folderId: "Fold02", folderName: "Archive", remotePath: "Archive", remoteId: "email_alpha", flags: [], keywords: [] };
export const inspector: MessageInspector = {
  id: "Mesg01",
  messageId: "<fixture@example.test>",
  inReplyTo: null,
  referenceIds: [],
  subject: "Locator fixture",
  internalDate: "2026-11-19T12:00:00.000Z",
  sentAt: null,
  sizeBytes: 0,
  hydrationStatus: "envelope",
  hydrationErrorCode: null,
  contentHash: "a".repeat(64),
  sourceHash: null,
  contentType: null,
  source: { available: false, exact: false, byteLength: null, contentHash: null },
  headers: [],
  rawHeaders: "",
  headersComplete: false,
  placements: [],
  parts: [],
  attachments: [],
  mailingList: null,
  spam: { flag: null, status: null, score: null },
  warnings: [],
};
