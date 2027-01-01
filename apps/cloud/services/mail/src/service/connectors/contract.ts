import type { Readable } from "node:stream";
import type {
  ConnectorVerification,
  ImapRemoteMessageRef,
  MailEndpoint,
  ProviderConnectionInput,
  ProviderLimitSnapshot,
  ProviderSecret,
  RemoteFolder,
  RemoteMessageRef,
  SmtpTransportCapabilities,
} from "../../contracts";
import type { MessageProtocolFacts } from "../message-protocol";

// Matches the IMAP envelope fetch budget in sync-runtime.ts. Kept here for connector readers;
// that runtime can adopt this shared constant when its next slice permits changes.
export const ENVELOPE_BATCH_SIZE = 200;

export type ConnectorAddress = {
  name: string | null;
  address: string;
};

export type ConnectorProtocolFacts = MessageProtocolFacts;

export type ConnectorEnvelope = {
  remoteRef: ImapRemoteMessageRef;
  providerMessageId: string | null;
  providerThreadId: string | null;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  protocolFacts?: ConnectorProtocolFacts;
  subject: string;
  sentAt: Date | null;
  internalDate: Date;
  sizeBytes: number;
  flags: string[];
  labels: string[];
  addresses: {
    from: ConnectorAddress[];
    replyTo: ConnectorAddress[];
    to: ConnectorAddress[];
    cc: ConnectorAddress[];
    bcc: ConnectorAddress[];
  };
  mimeStructure: Record<string, unknown>;
};

/** Content projection accepts either locator; IMAP transport batches stay UID-addressed. */
export type ProjectionEnvelope = Omit<ConnectorEnvelope, "remoteRef"> & {
  remoteRef: RemoteMessageRef;
};

export type EnvelopeBatchRequest = {
  folderPath: string;
  folderStableKey: string;
  uidValidity: string;
  highUid: number;
  lowUid?: number;
  limit: number;
  /** Fetch exactly these UIDs instead of selecting a window; used to re-import gaps found while reconciling. */
  uids?: number[];
};

export type EnvelopeBatch = {
  messages: ConnectorEnvelope[];
  nextHighUid: number | null;
};

export type SourceDownloadRequest = {
  key: string;
  uidValidity: string;
  uid: number;
};

export type SourceDownload = SourceDownloadRequest & {
  /** The provider's RFC822.SIZE, or null when the FETCH response carried none. */
  expectedSize: number | null;
  stream: Readable;
};

export type MessageEndsRequest = {
  uidValidity: string;
  uid: number;
  /** How much to fetch after the header of the message. */
  beginningBytes: number;
  /** The first byte to fetch at the end of the message, and the most to fetch there. */
  endStart: number;
  endBytes: number;
};

export type SourcePieceRequest = { uidValidity: string; uid: number; start: number; maxBytes: number };

export type SmallSourcesRequest = {
  uidValidity: string;
  /** The messages to fetch, with the size the provider announced for each. */
  messages: { uid: number; sizeBytes: number }[];
  /** A source above this many bytes is not delivered. */
  maxBytes: number;
};

export type FolderStatusSnapshot = {
  uidValidity: string;
  uidNext: number;
  highestModseq: string | null;
  messages: number;
};

export type FlagChange = {
  uid: number;
  modseq: string | null;
  flags: string[];
  labels: string[];
};

export type SendRequest = {
  from: { name?: string | null; address: string };
  replyTo?: string | null;
  envelopeFrom?: string | null;
  to: Array<{ name?: string | null; address: string }>;
  cc?: Array<{ name?: string | null; address: string }>;
  bcc?: Array<{ name?: string | null; address: string }>;
  subject: string;
  text: string;
  html?: string | null;
  messageId: string;
  inReplyTo?: string | null;
  references?: string[];
};

export type SendResult = {
  accepted: string[];
  rejected: string[];
  response: string;
  messageId: string;
};

export type RemoteMutationTarget = {
  folderPath: string;
  uidValidity: string;
  uid: number;
};

export type RemoteCopyResult = {
  destinationUidValidity: string | null;
  destinationUid: number | null;
};

/** Messages of one folder generation, addressed by UID. */
export type RemoteMessageSet = {
  folderPath: string;
  uidValidity: string;
  uids: number[];
};

export type RemoteMoveResult = {
  /**
   * Whether the provider accepted the move. A refused move may still have moved some of the
   * messages, so only a check of the source tells which ones are gone.
   */
  completed: boolean;
  destinationUidValidity: string | null;
  /** The destination UID of each moved source UID that the provider reported through COPYUID. */
  destinationUids: Map<number, number>;
};

export type RemoteAppendResult = {
  uidValidity: string | null;
  uid: number | null;
};

export type ConnectorChangeHint =
  | {
      type: "folder_changed";
      cause: "exists" | "flags" | "vanished" | "uidvalidity_changed";
      folderPath: string;
      uid: number | null;
      modseq: string | null;
    }
  | {
      type: "overflow";
      folderPath: string;
    }
  | {
      type: "disconnected";
      folderPath: string;
      reason: "closed" | "error";
    };

export type ConnectorChangeListenerMode = "qresync" | "idle" | "poll";

export type ConnectorChangeListenerRequest = {
  folderPath: string;
  uidValidity: string;
  highestModseq: string | null;
  maxPendingHints: number;
};

export type ConnectorChangeListener = {
  mode: ConnectorChangeListenerMode;
  hints: AsyncIterable<ConnectorChangeHint>;
  close(): Promise<void>;
};

export type RemoteMessageState = {
  exists: boolean;
  flags: string[];
  keywords: string[];
  messageId: string | null;
  modseq: string | null;
};

export type RemoteMessageStateChange = {
  addFlags: string[];
  removeFlags: string[];
  addKeywords: string[];
  removeKeywords: string[];
};

export type SendSourceRequest = {
  /**
   * The message. The connector starts reading it only after the SMTP session is connected and
   * authenticated, so a rejected send that left it unread transmitted none of it.
   */
  source: Readable;
  envelopeFrom: string | null;
  recipients: string[];
  messageId: string;
  deliveryStatusNotification?: {
    id: string;
  };
  signal?: AbortSignal;
};

export type SmtpConnectionConfig = {
  username: string;
  smtp: MailEndpoint;
  secret: ProviderSecret;
};

export interface MailConnector {
  verify(config: ProviderConnectionInput, signal?: AbortSignal): Promise<ConnectorVerification>;
  verifySmtp(config: SmtpConnectionConfig): Promise<SmtpTransportCapabilities>;
  discoverLimits(config: ProviderConnectionInput): Promise<ProviderLimitSnapshot>;
  discoverFolders(config: ProviderConnectionInput, signal?: AbortSignal): Promise<RemoteFolder[]>;
  getFolderStatus(config: ProviderConnectionInput, folderPath: string, signal?: AbortSignal): Promise<FolderStatusSnapshot>;
  /**
   * The STATUS of many folders with one command and without selecting any of them, for a look into
   * quiet folders. A folder whose status the server refuses or leaves out comes as `null`. Without
   * LIST-STATUS, the server is asked nothing and the answer is empty. A server may answer for a folder
   * that is open on the connection with its old state, so that folder is refreshed first. The
   * connection is closed when this settles.
   */
  getFolderStatuses(
    config: ProviderConnectionInput,
    folderPaths: readonly string[],
    signal?: AbortSignal,
  ): Promise<ReadonlyMap<string, FolderStatusSnapshot | null>>;
  fetchEnvelopeBatch(config: ProviderConnectionInput, request: EnvelopeBatchRequest, signal?: AbortSignal): Promise<EnvelopeBatch>;
  fetchFlagChanges(
    config: ProviderConnectionInput,
    folderPath: string,
    uidValidity: string,
    sinceModseq: string,
    lowUid: number,
    highUid: number,
    signal?: AbortSignal,
  ): Promise<FlagChange[]>;
  fetchUidWindow(
    config: ProviderConnectionInput,
    folderPath: string,
    uidValidity: string,
    lowUid: number,
    highUid: number,
    signal?: AbortSignal,
  ): Promise<FlagChange[]>;
  /** Messages in the folder flagged `\Draft`, up to `maxUid`. */
  countDraftMessages(
    config: ProviderConnectionInput,
    folderPath: string,
    uidValidity: string,
    maxUid: number,
    signal?: AbortSignal,
  ): Promise<number>;
  /**
   * Streams the requested sources in request order. `consume` resolves "stop" to end the batch
   * before the next source is requested; the remaining requests are not fetched.
   */
  downloadSourceBatch(
    config: ProviderConnectionInput,
    folderPath: string,
    requests: SourceDownloadRequest[],
    consume: (source: SourceDownload) => Promise<void | "stop">,
    signal?: AbortSignal,
  ): Promise<void>;
  /**
   * Fetches the whole sources of a few small messages with one command and delivers each as it
   * arrives. A message that is gone, empty, larger than allowed, or cut short is not delivered.
   * Aborting closes the connection; what was delivered before stays valid.
   */
  fetchSmallSources(
    config: ProviderConnectionInput,
    folderPath: string,
    request: SmallSourcesRequest,
    deliver: (uid: number, source: Buffer) => void,
    signal?: AbortSignal,
  ): Promise<void>;
  /**
   * Fetches the beginning of one message, with its whole header, and its end, both as sent and with
   * one command. An end shorter than asked for is the end of the message. Null when the message is
   * gone, its header is too large, or an answer is missing or cut short.
   */
  fetchMessageEnds(
    config: ProviderConnectionInput,
    folderPath: string,
    request: MessageEndsRequest,
    signal?: AbortSignal,
  ): Promise<{ beginning: Buffer; end: Buffer } | null>;
  /**
   * Fetches one piece of a message's source. `size` is the size the server announces for the whole
   * source. A piece shorter than asked for is the last one. Null when the message is gone or has no
   * source; an answer that proves neither fails.
   */
  fetchSourcePiece(
    config: ProviderConnectionInput,
    folderPath: string,
    request: SourcePieceRequest,
    signal?: AbortSignal,
  ): Promise<{ bytes: Buffer; size: number | null } | null>;
  send(config: ProviderConnectionInput, request: SendRequest): Promise<SendResult>;
  sendSource(config: SmtpConnectionConfig, request: SendSourceRequest): Promise<SendResult>;
  setFlags(config: ProviderConnectionInput, target: RemoteMutationTarget, flags: string[]): Promise<void>;
  changeMessageState(
    config: ProviderConnectionInput,
    target: RemoteMutationTarget,
    change: RemoteMessageStateChange,
  ): Promise<RemoteMessageState>;
  copy(config: ProviderConnectionInput, target: RemoteMutationTarget, destinationPath: string): Promise<RemoteCopyResult>;
  /**
   * Moves the messages of `source` with one UID MOVE, or without MOVE with UID COPY, a \Deleted flag,
   * and UID EXPUNGE of exactly those UIDs, which needs UIDPLUS.
   */
  moveMessages(config: ProviderConnectionInput, source: RemoteMessageSet, destinationPath: string): Promise<RemoteMoveResult>;
  delete(config: ProviderConnectionInput, target: RemoteMutationTarget): Promise<void>;
  appendSource(
    config: ProviderConnectionInput,
    folderPath: string,
    source: Readable,
    byteLength: number,
    flags?: string[],
    internalDate?: Date,
    signal?: AbortSignal,
  ): Promise<RemoteAppendResult>;
  findMessageById(config: ProviderConnectionInput, folderPath: string, messageId: string, signal?: AbortSignal): Promise<number[]>;
  getMessageState(config: ProviderConnectionInput, target: RemoteMutationTarget): Promise<RemoteMessageState>;
  /** Reads the state of every message of `messages` with one UID FETCH; a UID the folder no longer has is missing from the result. */
  getMessageStates(config: ProviderConnectionInput, messages: RemoteMessageSet): Promise<Map<number, RemoteMessageState>>;
  createFolder(config: ProviderConnectionInput, path: string, subscribe: boolean): Promise<void>;
  renameFolder(config: ProviderConnectionInput, path: string, newPath: string): Promise<void>;
  deleteFolder(config: ProviderConnectionInput, path: string): Promise<void>;
  setFolderSubscription(config: ProviderConnectionInput, path: string, subscribed: boolean): Promise<void>;
  /**
   * Runs `fn` with a copy of `config` whose IMAP operations share one connection: it opens on the first
   * operation and closes when `fn` settles. An operation that finds the connection closed or failed opens
   * a new one, so each operation behaves as it would on its own connection, only without a login per step.
   */
  /**
   * Runs `fn` with one shared IMAP connection. With `reuseKey`, the connection may come from, and be
   * kept for, the previous and next session with the same key; the key must name the same account
   * and credential revision. `keep`, asked once after `fn` succeeded, can decline keeping it.
   * A `look` runs beside other work of the account, so it keeps none and logs in only once.
   */
  withSession<C extends ProviderConnectionInput, T>(
    config: C,
    fn: (session: C) => Promise<T>,
    options?: { reuseKey?: string; keep?: () => Promise<boolean>; look?: boolean },
  ): Promise<T>;
  listenForChanges?(config: ProviderConnectionInput, request: ConnectorChangeListenerRequest): Promise<ConnectorChangeListener>;
}
