import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { pipeline, type Readable, Transform } from "node:stream";
import { pinnedNetworkLookup } from "@k2b/cloud/services/network-security";
import {
  type DownloadObject,
  type FetchMessageObject,
  ImapFlow,
  type ImapFlowOptions,
  type ListResponse,
  type MessageAddressObject,
  type MessageStructureObject,
  type StatusObject,
} from "imapflow";
import { normalizePath } from "imapflow/lib/tools.js";
import { simpleParser } from "mailparser";
import nodemailer, { type Transporter } from "nodemailer";
import SMTPConnection from "nodemailer/lib/smtp-connection";
import type SMTPTransport from "nodemailer/lib/smtp-transport";
import { z } from "zod";
import type {
  ConnectorCapabilities,
  ConnectorVerification,
  FolderRole,
  ProviderConnectionInput,
  ProviderLimitSnapshot,
  ProviderTransportDiagnostic,
  ProviderTransportDiagnostics,
  RemoteFolder,
  RemoteNamespace,
  SmtpTransportCapabilities,
} from "../../contracts";
import { EMPTY_MESSAGE_PROTOCOL_FACTS, extractMessageProtocolFacts } from "../message-protocol";
import { isLoginRefusedForNow, isTemporaryLoginFailure, providerErrorDetail } from "../provider-errors";
import type {
  ConnectorAddress,
  ConnectorChangeListener,
  ConnectorChangeListenerRequest,
  ConnectorEnvelope,
  ConnectorProtocolFacts,
  EnvelopeBatch,
  EnvelopeBatchRequest,
  FlagChange,
  FolderStatusSnapshot,
  MailConnector,
  MessageEndsRequest,
  RemoteAppendResult,
  RemoteCopyResult,
  RemoteMessageSet,
  RemoteMessageState,
  RemoteMessageStateChange,
  RemoteMoveResult,
  RemoteMutationTarget,
  SendRequest,
  SendResult,
  SendSourceRequest,
  SmallSourcesRequest,
  SmtpConnectionConfig,
  SourceDownload,
  SourceDownloadRequest,
  SourcePieceRequest,
} from "./contract";
import { type ResolvedEndpoint, resolvePublicEndpoint } from "./endpoint-policy";
import { readImapAclRights, selectFallbackRights } from "./imap-acl";
import { appendStream } from "./imap-append-stream";
import { openImapChangeListener } from "./imap-listener";
import { MAX_IMAP_LITERAL_BYTES } from "./source-limits";

type NamespaceEntry = { prefix: string; delimiter: string | null };
type ImapFlowNamespaces = {
  personal?: NamespaceEntry[] | false;
  other?: NamespaceEntry[] | false;
  shared?: NamespaceEntry[] | false;
};
type ImapFlowWithNamespaces = ImapFlow & { namespaces?: ImapFlowNamespaces };

export { MAX_IMAP_LITERAL_BYTES } from "./source-limits";

const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");

const authForImap = (config: ProviderConnectionInput): NonNullable<ImapFlowOptions["auth"]> => ({
  user: config.username,
  pass: config.secret.password,
});

const authForSmtp = (config: SmtpConnectionConfig): SMTPTransport.Options["auth"] => ({
  user: config.username,
  pass: config.secret.password,
});

export type ImapSession = {
  client: ImapFlow;
  /** The cause of a connection that ImapFlow failed and closed, such as a socket timeout. */
  failure(): Error | null;
};

/**
 * Tracks connection failures of an ImapFlow client. ImapFlow reports a dead connection, such as a
 * command whose reply never arrives before the socket timeout, as an 'error' event and closes the
 * socket afterwards. An 'error' event without a listener throws and would crash the Mail process,
 * so every client Mail creates gets this listener before it connects.
 */
export const trackImapSession = (client: ImapFlow): ImapSession => {
  let failure: Error | null = null;
  client.on("error", (error: Error) => {
    failure ??= error;
  });
  return { client, failure: () => failure };
};

const createImapClient = (config: ProviderConnectionInput, endpoint: ResolvedEndpoint): ImapSession =>
  trackImapSession(
    new ImapFlow({
      host: endpoint.host,
      port: endpoint.port,
      secure: endpoint.tlsMode === "implicit",
      doSTARTTLS: endpoint.tlsMode === "starttls",
      servername: isIP(endpoint.host) ? undefined : endpoint.host,
      auth: authForImap(config),
      clientInfo: { name: "Cloud Mail", vendor: "Cloud", version: "1" },
      logger: false,
      logRaw: false,
      emitLogs: false,
      disableCompression: true,
      disableAutoIdle: true,
      qresync: true,
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 60_000,
      maxLineLength: 8 * 1024 * 1024,
      maxLiteralSize: MAX_IMAP_LITERAL_BYTES,
      tls: {
        rejectUnauthorized: true,
        minVersion: "TLSv1.2",
        lookup: pinnedNetworkLookup(endpoint.addresses),
      },
    }),
  );

type DisposableImapClient = Pick<ImapFlow, "close" | "logout" | "usable">;

export const disposeImapClient = async (client: DisposableImapClient): Promise<void> => {
  // ImapFlow has already closed the socket when `usable` is false. Calling
  // close() again rejects its drained request queue and can surface as an
  // unhandled NoConnection rejection.
  if (!client.usable) return;
  try {
    await client.logout();
  } catch {
    if (client.usable) client.close();
  }
};

const throwIfAborted = (signal: AbortSignal | undefined): void => {
  if (signal?.aborted) {
    throw signal.reason ?? Object.assign(new Error("IMAP operation was aborted"), { name: "AbortError" });
  }
};

/**
 * Names the failure of the session's connection as the cause of a rejection that only says the
 * connection is gone. ImapFlow rejects a command whose reply never arrived before the socket
 * timeout with NoConnection; the timeout itself is the connection's failure.
 */
const withConnectionFailure = (error: unknown, session: ImapSession): unknown => {
  const failure = session.failure();
  if (failure && failure !== error && error instanceof Error && error.cause === undefined) error.cause = failure;
  return error;
};

// A look into quiet folders (`getFolderStatuses`) may hold a connection beside the ones of push and of
// the work that has the mailbox. A server that allows no further one refuses a login for now. The look
// ends within a second, so this work logs in again after these pauses before it fails.
const LOGIN_AGAIN_AFTER_MS = [250, 750];

/** Runs `connect`, which uses a new client each time, again while the server refuses the login for now. */
export const connectPastLooks = async <T>(connect: () => Promise<T>): Promise<T> => {
  for (const pause of LOGIN_AGAIN_AFTER_MS) {
    try {
      return await connect();
    } catch (error) {
      if (!isLoginRefusedForNow(error)) throw error;
      await Bun.sleep(pause);
    }
  }
  return connect();
};

/** Connects the client; one that fails is disposed. */
const connectImapSession = async (session: ImapSession, signal?: AbortSignal): Promise<void> => {
  const abort = (): void => session.client.close();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    await session.client.connect();
    throwIfAborted(signal);
  } catch (error) {
    await disposeImapClient(session.client);
    throw withConnectionFailure(error, session);
  } finally {
    signal?.removeEventListener("abort", abort);
  }
};

/**
 * Connects, runs one operation, and disposes the client. ImapFlow rejects the commands of a failed
 * connection, but some, such as NOOP, resolve anyway, so an operation that completed over a failed
 * connection is rejected with the failure. A rejection of the operation itself stays as it is: it
 * carries what the operation knows, such as whether an APPEND may already have taken effect. Its
 * `cause` is the connection's failure, such as a socket timeout, when one is known.
 */
export const runImapSession = async <T>(
  createSession: () => ImapSession,
  fn: (client: ImapFlowWithNamespaces) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> => {
  const session = await connectPastLooks(async () => {
    const attempt = createSession();
    await connectImapSession(attempt, signal);
    return attempt;
  });
  const client = session.client as ImapFlowWithNamespaces;
  const abort = (): void => client.close();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    throwIfAborted(signal);
    const result = await fn(client);
    throwIfAborted(signal);
    const failure = session.failure();
    if (failure) throw failure;
    return result;
  } catch (error) {
    throw withConnectionFailure(error, session);
  } finally {
    signal?.removeEventListener("abort", abort);
    await disposeImapClient(client);
  }
};

type ImapOperationOptions = {
  /** The operation only asks for the status of these folders. Without it, the operation may read any folder. */
  statusOf?: readonly string[];
};
type SharedImapSession = <T>(
  fn: (client: ImapFlowWithNamespaces) => Promise<T>,
  signal?: AbortSignal,
  options?: ImapOperationOptions,
) => Promise<T>;

/** Configurations created by `withSharedImapSession`, and the connection their operations share. */
const sharedImapSessions = new WeakMap<ProviderConnectionInput, SharedImapSession>();

/**
 * A connection of a shared session; `connected` settles with the connect failure instead of rejecting.
 * Until then, another login may replace the session. `end` closes the connection. ImapFlow never settles
 * the connect of a client that is closed before its socket is connected, so `end` settles `connected` too.
 */
type SharedImapConnection = { session: ImapSession; connected: Promise<Error | null>; end: (reason: Error) => void };

/** `look`: a look into quiet folders, which keeps no connection and leaves a refused login to the folder jobs. */
type ImapSessionOptions = { reuseKey?: string; keep?: () => Promise<boolean>; look?: boolean };

/**
 * Connections a finished shared session left open for the next session with the same `reuseKey`,
 * such as the next folder check of the same mailbox in this minute. One per key, for at most
 * IMAP_SESSION_REUSE_MS, well inside the 60-second socket timeout of an idle connection.
 */
const reusableImapSessions = new Map<string, { session: ImapSession; timer: ReturnType<typeof setTimeout> }>();
const IMAP_SESSION_REUSE_MS = 30_000;

const takeReusableImapSession = (key: string): ImapSession | null => {
  const entry = reusableImapSessions.get(key);
  if (!entry) return null;
  reusableImapSessions.delete(key);
  clearTimeout(entry.timer);
  if (entry.session.client.usable && !entry.session.failure()) return entry.session;
  void disposeImapClient(entry.session.client);
  return null;
};

/** Keeps a usable connection for the next session with the key; returns whether it did. */
const keepReusableImapSession = (key: string, session: ImapSession): boolean => {
  if (reusableImapSessions.has(key) || !session.client.usable || session.failure()) return false;
  const timer = setTimeout(() => {
    if (reusableImapSessions.get(key)?.session !== session) return;
    reusableImapSessions.delete(key);
    void disposeImapClient(session.client);
  }, IMAP_SESSION_REUSE_MS);
  timer.unref?.();
  reusableImapSessions.set(key, { session, timer });
  return true;
};

/** Closes every kept connection, for example when the process stops. */
export const closeReusableImapSessions = async (): Promise<void> => {
  const entries = [...reusableImapSessions.values()];
  reusableImapSessions.clear();
  for (const entry of entries) clearTimeout(entry.timer);
  await Promise.all(entries.map((entry) => disposeImapClient(entry.session.client)));
};

/** How long a refresh may take before a new connection replaces the one that does not answer. */
const IMAP_REFRESH_TIMEOUT_MS = 5_000;

/** ImapFlow's own `noop()` hides whether the server accepted the command. */
type RefreshableImapFlow = ImapFlow & { run(command: "NOOP"): Promise<boolean> };

/**
 * Brings the open folder of a used connection up to date; returns whether the connection still serves.
 * A server may answer STATUS for the open folder with what it last told this connection about it (RFC 3501,
 * section 6.3.10), so new mail and flag changes stay hidden until then. NOOP changes nothing in the folder.
 * CLOSE, which ImapFlow's `mailboxClose` sends, would remove every message marked as deleted.
 * A connection that refuses, fails or does not answer in time is closed.
 */
const refreshOpenFolder = async (session: ImapSession, signal: AbortSignal | undefined): Promise<boolean> => {
  const client = session.client as RefreshableImapFlow;
  const close = (): void => {
    if (client.usable) client.close();
  };
  const timer = setTimeout(close, IMAP_REFRESH_TIMEOUT_MS);
  signal?.addEventListener("abort", close, { once: true });
  try {
    if ((await client.run("NOOP")) && client.usable && !session.failure()) return true;
  } catch {
    // The connection is gone; the caller opens a new one.
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", close);
  }
  close();
  return false;
};

/**
 * Runs `fn` with a copy of `config` whose operations share one connection, created by `createSession` on
 * first use and disposed when `fn` settles. With `reuseKey`, a connection the last session with that key
 * kept serves this one, and a usable connection outlives a successful `fn` for the next one. The folder
 * that is still open on a kept connection is refreshed before the first operation that may read it, and
 * the open folder of any connection before `getFolderStatus` or `getFolderStatuses` asks for its status.
 * Each operation is checked like one in `runImapSession`. An operation that finds the connection closed
 * or failed, for example by the idle socket timeout while the caller worked between two operations,
 * opens a new one, exactly as a step on its own connection would.
 */
export const withSharedImapSession = async <C extends ProviderConnectionInput, T>(
  config: C,
  createSession: () => Promise<ImapSession>,
  fn: (session: C) => Promise<T>,
  options: ImapSessionOptions = {},
): Promise<T> => {
  const opened: Promise<SharedImapConnection>[] = [];
  let current: Promise<SharedImapConnection> | undefined;
  const reused = options.reuseKey ? takeReusableImapSession(options.reuseKey) : null;
  if (reused) {
    current = Promise.resolve({ session: reused, connected: Promise.resolve(null), end: () => reused.client.close() });
    opened.push(current);
  }
  // The open folder of a kept connection may still show what the last session saw.
  let outdated = Boolean(reused?.client.mailbox);
  // The session succeeded and may hand its connection on.
  let succeeded = false;
  const open = async (): Promise<SharedImapConnection> => {
    const ended = Promise.withResolvers<Error>();
    let end: Error | null = null;
    const connection: SharedImapConnection = {
      session: await createSession(),
      connected: Promise.resolve(null),
      end: (reason) => {
        end = reason;
        connection.session.client.close();
        // Later than the error of ImapFlow itself, which says more, if there is one.
        setImmediate(() => ended.resolve(reason));
      },
    };
    let refused = false;
    const connect = async (): Promise<void> => {
      if (refused) {
        await disposeImapClient(connection.session.client);
        const session = await createSession();
        if (end) throw end;
        connection.session = session;
      }
      refused = true;
      await connection.session.client.connect();
    };
    connection.connected = Promise.race([
      (options.look ? connect() : connectPastLooks(connect)).then(
        () => null,
        (error: Error) => error,
      ),
      ended.promise,
    ]);
    return connection;
  };
  const usable = async (connection: Promise<SharedImapConnection>): Promise<boolean> => {
    const settled = await connection.catch(() => null);
    if (!settled || (await settled.connected)) return false;
    return settled.session.client.usable && !settled.session.failure();
  };
  const refreshed = async (
    connection: Promise<SharedImapConnection>,
    signal?: AbortSignal,
    statusOf?: readonly string[],
  ): Promise<boolean> => {
    const { session } = await connection;
    const folder = session.client.mailbox && session.client.mailbox.path;
    const reads = folder && (statusOf === undefined ? outdated : statusOf.some((path) => normalizePath(session.client, path) === folder));
    // The status of another folder leaves the open one as it is.
    if (!reads) return true;
    outdated = false;
    return refreshOpenFolder(session, signal);
  };
  const run: SharedImapSession = async (operation, signal, { statusOf } = {}) => {
    throwIfAborted(signal);
    // Opened on the first operation, so a caller that never reaches the provider opens nothing.
    if (!current || !(await usable(current)) || !(await refreshed(current, signal, statusOf))) {
      throwIfAborted(signal);
      outdated = false;
      current = open();
      opened.push(current);
    }
    const connection = await current;
    const abort = (): void => connection.end(signal?.reason);
    signal?.addEventListener("abort", abort, { once: true });
    // Aborted while the server's name was resolved: the connection that just started ends at once.
    if (signal?.aborted) abort();
    try {
      throwIfAborted(signal);
      const connectFailure = await connection.connected;
      if (connectFailure) throw connectFailure;
      throwIfAborted(signal);
      const result = await operation(connection.session.client as ImapFlowWithNamespaces);
      throwIfAborted(signal);
      const failure = connection.session.failure();
      if (failure) throw failure;
      return result;
    } catch (error) {
      throw withConnectionFailure(error, connection.session);
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  };
  const scoped = { ...config };
  sharedImapSessions.set(scoped, run);
  try {
    const result = await fn(scoped);
    // Asked once at the end, and only with a connection to keep: whether the caller's next work
    // may want it at all.
    succeeded =
      options.keep && options.reuseKey && opened.length > 0
        ? await Promise.resolve()
            .then(() => options.keep?.())
            .then(
              (keep) => keep === true,
              () => false,
            )
        : true;
    return result;
  } finally {
    sharedImapSessions.delete(scoped);
    for (const connection of opened) {
      const settled = await connection.catch(() => null);
      if (!settled) continue;
      const connectFailure = await settled.connected;
      if (
        succeeded &&
        !options.look &&
        options.reuseKey &&
        connection === current &&
        !connectFailure &&
        keepReusableImapSession(options.reuseKey, settled.session)
      ) {
        continue;
      }
      await disposeImapClient(settled.session.client);
    }
  }
};

const withImapClient = async <T>(
  config: ProviderConnectionInput,
  fn: (client: ImapFlowWithNamespaces) => Promise<T>,
  signal?: AbortSignal,
  options?: ImapOperationOptions,
): Promise<T> => {
  const shared = sharedImapSessions.get(config);
  if (shared) return shared(fn, signal, options);
  throwIfAborted(signal);
  const endpoint = await resolvePublicEndpoint(config.imap);
  return runImapSession(() => createImapClient(config, endpoint), fn, signal);
};

const withSession = <C extends ProviderConnectionInput, T>(
  config: C,
  fn: (session: C) => Promise<T>,
  options: ImapSessionOptions = {},
): Promise<T> => withSharedImapSession(config, async () => createImapClient(config, await resolvePublicEndpoint(config.imap)), fn, options);

const capability = (client: ImapFlow, name: string): boolean => client.capabilities.has(name) || client.enabled.has(name);

const mapCapabilities = (client: ImapFlow): ConnectorCapabilities => ({
  idle: capability(client, "IDLE"),
  condstore: capability(client, "CONDSTORE"),
  qresync: capability(client, "QRESYNC"),
  move: capability(client, "MOVE"),
  uidplus: capability(client, "UIDPLUS"),
  namespace: capability(client, "NAMESPACE"),
  listExtended: capability(client, "LIST-EXTENDED"),
  specialUse: capability(client, "SPECIAL-USE"),
  acl: capability(client, "ACL"),
  notify: capability(client, "NOTIFY"),
  quota: capability(client, "QUOTA"),
  gmailExtensions: capability(client, "X-GM-EXT-1"),
});

const unavailableImapLimits = (): ProviderLimitSnapshot["imap"] => ({
  status: "unavailable",
  storage: null,
  messages: null,
});

const imapQuotaResourceSchema = z
  .object({
    used: z.number().int().nonnegative().optional(),
    usage: z.number().int().nonnegative().optional(),
    limit: z.number().int().nonnegative(),
  })
  .refine((resource) => resource.used !== undefined || resource.usage !== undefined, "Quota usage is required");

const imapQuotaEvidenceSchema = z
  .object({
    storage: imapQuotaResourceSchema.optional(),
    messages: imapQuotaResourceSchema.optional(),
    message: imapQuotaResourceSchema.optional(),
  })
  .passthrough();

const normalizeQuotaResource = (resource: z.infer<typeof imapQuotaResourceSchema> | undefined): { used: number; limit: number } | null => {
  if (!resource) return null;
  const used = resource.used ?? resource.usage;
  return used === undefined ? null : { used, limit: resource.limit };
};

export const normalizeImapQuotaEvidence = (value: unknown): ProviderLimitSnapshot["imap"] | null => {
  const parsed = imapQuotaEvidenceSchema.safeParse(value);
  if (!parsed.success) return null;
  return {
    status: "supported",
    storage: normalizeQuotaResource(parsed.data.storage),
    messages: normalizeQuotaResource(parsed.data.messages ?? parsed.data.message),
  };
};

const readImapLimits = async (client: ImapFlow): Promise<ProviderLimitSnapshot["imap"]> => {
  if (!capability(client, "QUOTA")) {
    return { status: "unsupported", storage: null, messages: null };
  }
  try {
    const quota = await client.getQuota("INBOX");
    if (!quota) return unavailableImapLimits();
    return normalizeImapQuotaEvidence(quota) ?? unavailableImapLimits();
  } catch {
    return unavailableImapLimits();
  }
};

const mapNamespaces = (client: ImapFlowWithNamespaces): RemoteNamespace[] => {
  const namespaces = client.namespaces;
  const mapped: RemoteNamespace[] = [];
  for (const entry of namespaces?.personal || []) mapped.push({ kind: "personal", prefix: entry.prefix, delimiter: entry.delimiter });
  for (const entry of namespaces?.other || []) mapped.push({ kind: "other_users", prefix: entry.prefix, delimiter: entry.delimiter });
  for (const entry of namespaces?.shared || []) mapped.push({ kind: "shared", prefix: entry.prefix, delimiter: entry.delimiter });
  return mapped.length > 0 ? mapped : [{ kind: "personal", prefix: "", delimiter: null }];
};

const verifyImap = async (
  config: ProviderConnectionInput,
  signal?: AbortSignal,
): Promise<
  Omit<ConnectorVerification, "accounts" | "limits"> & {
    namespaces: RemoteNamespace[];
    limits: ProviderLimitSnapshot["imap"];
  }
> =>
  withImapClient(
    config,
    async (client) => {
      const limits = await readImapLimits(client);
      return {
        authenticatedPrincipal: typeof client.authenticated === "string" ? client.authenticated : config.username,
        serverIdentity: {
          host: config.imap.host,
          port: config.imap.port,
          tlsMode: config.imap.tlsMode,
          secureConnection: client.secureConnection,
          serverInfo: client.serverInfo ?? {},
          advertisedCapabilities: [...client.capabilities.keys()].sort(),
        },
        capabilities: mapCapabilities(client),
        namespaces: mapNamespaces(client),
        limits,
      };
    },
    signal,
  );

const smtpOptions = (config: SmtpConnectionConfig, endpoint: ResolvedEndpoint, address: string): SMTPTransport.Options => ({
  host: address,
  port: endpoint.port,
  secure: endpoint.tlsMode === "implicit",
  requireTLS: endpoint.tlsMode === "starttls",
  ignoreTLS: false,
  auth: authForSmtp(config),
  name: "cloud-mail",
  logger: false,
  debug: false,
  connectionTimeout: 15_000,
  greetingTimeout: 15_000,
  socketTimeout: 60_000,
  disableFileAccess: true,
  disableUrlAccess: true,
  tls: {
    rejectUnauthorized: true,
    minVersion: "TLSv1.2",
    servername: isIP(endpoint.host) ? undefined : endpoint.host,
  },
});

const withSmtpTransport = async <T>(
  config: SmtpConnectionConfig,
  fn: (transport: Transporter<SMTPTransport.SentMessageInfo>) => Promise<T>,
  options: { allowAddressFailover?: boolean; signal?: AbortSignal } = {},
): Promise<T> => {
  const throwIfAborted = (): void => {
    if (options.signal?.aborted) {
      throw options.signal.reason ?? Object.assign(new Error("SMTP operation was aborted"), { name: "AbortError" });
    }
  };
  throwIfAborted();
  const endpoint = await resolvePublicEndpoint(config.smtp);
  let lastError: unknown;
  const addresses = options.allowAddressFailover ? endpoint.addresses : endpoint.addresses.slice(0, 1);
  for (const resolved of addresses) {
    throwIfAborted();
    const transport = nodemailer.createTransport(smtpOptions(config, endpoint, resolved.address));
    const abort = (): void => transport.close();
    options.signal?.addEventListener("abort", abort, { once: true });
    try {
      return await fn(transport);
    } catch (error) {
      throwIfAborted();
      lastError = error;
    } finally {
      options.signal?.removeEventListener("abort", abort);
      transport.close();
    }
  }
  throw lastError ?? new Error("SMTP endpoint did not provide a usable address");
};

const verifySmtp = async (config: SmtpConnectionConfig, signal?: AbortSignal): Promise<void> =>
  withSmtpTransport(
    config,
    async (transport) => {
      await transport.verify();
    },
    { allowAddressFailover: true, signal },
  );

const smtpCapabilityEvidenceSchema = z.object({
  extensions: z.array(z.string()),
  maxAllowedSize: z.number().int().nonnegative(),
});

type SmtpConnectionCapabilityEvidence = {
  _supportedExtensions?: unknown;
  _maxAllowedSize?: unknown;
};

const readSmtpCapabilityEvidence = (connection: SMTPConnection): z.infer<typeof smtpCapabilityEvidenceSchema> => {
  // Nodemailer parses RFC 1870 but does not expose the result in its public types.
  const internal = connection as SMTPConnection & SmtpConnectionCapabilityEvidence;
  const parsed = smtpCapabilityEvidenceSchema.safeParse({
    extensions: internal._supportedExtensions,
    maxAllowedSize: internal._maxAllowedSize,
  });
  if (!parsed.success) throw Object.assign(new Error("SMTP capability evidence is unavailable"), { code: "SMTP_LIMIT_UNAVAILABLE" });
  return parsed.data;
};

const smtpConnectionOptions = (config: SmtpConnectionConfig, endpoint: ResolvedEndpoint, address: string): SMTPConnection.Options => ({
  host: address,
  port: endpoint.port,
  secure: endpoint.tlsMode === "implicit",
  requireTLS: endpoint.tlsMode === "starttls",
  ignoreTLS: false,
  name: "cloud-mail",
  logger: false,
  debug: false,
  connectionTimeout: 15_000,
  greetingTimeout: 15_000,
  socketTimeout: 60_000,
  tls: {
    rejectUnauthorized: true,
    minVersion: "TLSv1.2",
    servername: isIP(endpoint.host) ? undefined : endpoint.host,
  },
});

/**
 * Opens an SMTP connection for capability evidence. Nodemailer neither calls
 * back nor emits an error when the server closes the socket before its
 * greeting, so the connection's end settles the attempt as well. Aborting
 * settles with the abort reason and closes the connection.
 */
export const connectSmtpConnection = (connection: SMTPConnection, signal?: AbortSignal): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    const settle = (error?: Error): void => {
      connection.off("error", settle);
      connection.off("end", onEnd);
      signal?.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve();
    };
    const onEnd = (): void =>
      settle(Object.assign(new Error("SMTP connection closed before the handshake completed"), { code: "ECONNECTION" }));
    const onAbort = (): void => {
      settle(signal?.reason ?? Object.assign(new Error("SMTP operation was aborted"), { name: "AbortError" }));
      connection.close();
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    connection.once("error", settle);
    connection.once("end", onEnd);
    connection.connect((error) => settle(error));
  });

const connectForSmtpCapabilities = async (
  config: SmtpConnectionConfig,
  endpoint: ResolvedEndpoint,
  address: string,
  signal?: AbortSignal,
): Promise<ProviderLimitSnapshot["smtp"]> => {
  const connection = new SMTPConnection(smtpConnectionOptions(config, endpoint, address));
  try {
    await connectSmtpConnection(connection, signal);
    const evidence = readSmtpCapabilityEvidence(connection);
    if (!evidence.extensions.includes("SIZE")) {
      return { status: "unsupported", maxMessageBytes: null, dsn: evidence.extensions.includes("DSN") };
    }
    return {
      status: "supported",
      maxMessageBytes: evidence.maxAllowedSize > 0 ? evidence.maxAllowedSize : null,
      dsn: evidence.extensions.includes("DSN"),
    };
  } finally {
    connection.close();
  }
};

const discoverSmtpLimits = async (config: ProviderConnectionInput, signal?: AbortSignal): Promise<ProviderLimitSnapshot["smtp"]> => {
  try {
    const endpoint = await resolvePublicEndpoint(config.smtp);
    let lastError: unknown;
    for (const resolved of endpoint.addresses) {
      try {
        return await connectForSmtpCapabilities(config, endpoint, resolved.address, signal);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError ?? new Error("SMTP endpoint did not provide a usable address");
  } catch {
    return { status: "unavailable", maxMessageBytes: null, dsn: false };
  }
};

const verifySmtpTransport = async (config: SmtpConnectionConfig): Promise<SmtpTransportCapabilities> => {
  await verifySmtp(config);
  const endpoint = await resolvePublicEndpoint(config.smtp);
  let lastError: unknown;
  for (const resolved of endpoint.addresses) {
    const connection = new SMTPConnection(smtpConnectionOptions(config, endpoint, resolved.address));
    try {
      await connectSmtpConnection(connection);
      const evidence = readSmtpCapabilityEvidence(connection);
      return {
        dsn: evidence.extensions.includes("DSN"),
        size: evidence.extensions.includes("SIZE"),
        maxMessageBytes: evidence.extensions.includes("SIZE") && evidence.maxAllowedSize > 0 ? evidence.maxAllowedSize : null,
      };
    } catch (error) {
      lastError = error;
    } finally {
      connection.close();
    }
  }
  throw lastError ?? new Error("SMTP endpoint did not provide capability evidence");
};

const discoverImapLimits = async (config: ProviderConnectionInput): Promise<ProviderLimitSnapshot["imap"]> => {
  try {
    return await withImapClient(config, readImapLimits);
  } catch {
    return unavailableImapLimits();
  }
};

const discoverLimits = async (config: ProviderConnectionInput): Promise<ProviderLimitSnapshot> => {
  const checkedAt = new Date().toISOString();
  const [imap, smtp] = await Promise.all([discoverImapLimits(config), discoverSmtpLimits(config)]);
  return { checkedAt, imap, smtp };
};

export const transportDiagnostic = (
  result: PromiseSettledResult<unknown>,
  secrets: readonly string[] = [],
): ProviderTransportDiagnostic => {
  if (result.status === "fulfilled") return { status: "verified", category: null, message: "Verified" };
  const error = result.reason as { code?: unknown; message?: unknown; authenticationFailed?: unknown } | null;
  const code = typeof error?.code === "string" ? error.code.toUpperCase() : "";
  const message = typeof error?.message === "string" ? error.message.toLowerCase() : "";
  const category = isTemporaryLoginFailure(result.reason)
    ? "unavailable"
    : error?.authenticationFailed === true || code.includes("AUTH") || message.includes("auth") || message.includes("credential")
      ? "authentication"
      : code.includes("CERT") || code.includes("TLS") || message.includes("certificate") || message.includes("tls")
        ? "tls"
        : code === "ENDPOINT_BLOCKED" || message.includes("endpoint") || message.includes("resolve")
          ? "endpoint"
          : code.includes("TIMEOUT") || code.includes("CONNECTION") || message.includes("connect") || message.includes("timeout")
            ? "unavailable"
            : "unknown";
  const safeMessage =
    category === "authentication"
      ? "Authentication failed"
      : category === "tls"
        ? "TLS verification failed"
        : category === "endpoint"
          ? "Endpoint policy rejected the server"
          : category === "unavailable"
            ? "Server could not be reached"
            : "Verification failed";
  const detail = providerErrorDetail(result.reason, secrets);
  return { status: "failed", category, message: detail ? `${safeMessage}: ${detail}` : safeMessage };
};

export const verifyImapSmtpTransports = async (
  config: ProviderConnectionInput,
  signal?: AbortSignal,
): Promise<{
  verification: ConnectorVerification | null;
  diagnostics: ProviderTransportDiagnostics;
  failures: unknown[];
  imapFailure: unknown;
}> => {
  const checkedAt = new Date().toISOString();
  const [imap, smtp] = await Promise.allSettled([
    verifyImap(config, signal),
    Promise.all([verifySmtp(config, signal), discoverSmtpLimits(config, signal)]).then(([, limits]) => limits),
  ]);
  const secrets = [config.secret.password];
  const diagnostics = {
    imap: transportDiagnostic(imap, secrets),
    smtp: transportDiagnostic(smtp, secrets),
  } satisfies ProviderTransportDiagnostics;
  const failures = [imap, smtp].flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
  if (imap.status === "rejected" || smtp.status === "rejected") {
    return { verification: null, diagnostics, failures, imapFailure: imap.status === "rejected" ? imap.reason : null };
  }
  const accountId = sha256(`${config.imap.host.toLowerCase()}\n${imap.value.authenticatedPrincipal.toLowerCase()}`);
  return {
    diagnostics,
    failures,
    imapFailure: null,
    verification: {
      authenticatedPrincipal: imap.value.authenticatedPrincipal,
      serverIdentity: imap.value.serverIdentity,
      capabilities: imap.value.capabilities,
      limits: { checkedAt, imap: imap.value.limits, smtp: smtp.value },
      accounts: [{ id: accountId, name: config.email, locator: { accountId }, namespaces: imap.value.namespaces }],
    },
  };
};

const roleFromList = (entry: ListResponse): FolderRole => {
  if (entry.path.toUpperCase() === "INBOX") return "inbox";
  switch (entry.specialUse?.toLowerCase()) {
    case "\\sent":
      return "sent";
    case "\\drafts":
      return "drafts";
    case "\\trash":
      return "trash";
    case "\\archive":
      return "archive";
    case "\\junk":
      return "junk";
    case "\\all":
      return "all";
    default:
      return "other";
  }
};

// Gmail lists \Important as a plain attribute; \All and \Flagged (Starred) are special-use folders.
const PROVIDER_COLLECTION_ATTRIBUTES = new Set(["\\all", "\\flagged", "\\important"]);

/** Whether the provider fills this folder from the others instead of filing mail into it. */
const isProviderCollection = (entry: ListResponse): boolean =>
  [entry.specialUse, ...entry.flags].some((attribute) => attribute && PROVIDER_COLLECTION_ATTRIBUTES.has(attribute.toLowerCase()));

const stableFolderKey = (entry: ListResponse): string => sha256(`${entry.path}\n${entry.status?.uidValidity?.toString() ?? "unknown"}`);

export const mapFolder = (entry: ListResponse): RemoteFolder => ({
  stableKey: stableFolderKey(entry),
  path: entry.path,
  name: entry.name || entry.path,
  delimiter: entry.delimiter || null,
  parentPath: entry.parentPath || null,
  role: roleFromList(entry),
  providerCollection: isProviderCollection(entry),
  subscribed: entry.subscribed === true,
  selectable: !entry.flags.has("\\Noselect"),
  uidValidity: entry.status?.uidValidity?.toString() ?? null,
  uidNext: entry.status?.uidNext?.toString() ?? null,
  highestModseq: entry.status?.highestModseq?.toString() ?? null,
  rights: [],
  rightsSource: "unknown",
});

// imapflow decodes encoded words, and `=?UTF-8?B?AA==?=` decodes to NUL. Postgres text and
// JSON cannot hold it, so one such header would reject the whole envelope batch.
const withoutNul = (value: string): string => value.replaceAll("\u0000", "");

const withoutNulParameters = (parameters: Record<string, string> | undefined): Record<string, string> =>
  Object.fromEntries(Object.entries(parameters ?? {}).map(([key, value]) => [withoutNul(key), withoutNul(value)]));

const mapAddress = (address: MessageAddressObject): ConnectorAddress | null => {
  const normalized = address.address && withoutNul(address.address).trim().toLowerCase();
  return normalized ? { name: (address.name && withoutNul(address.name).trim()) || null, address: normalized } : null;
};

const mapAddresses = (addresses: MessageAddressObject[] | undefined): ConnectorAddress[] =>
  (addresses ?? []).map(mapAddress).filter((address): address is ConnectorAddress => address !== null);

const structureToJson = (structure: MessageStructureObject | undefined): Record<string, unknown> => {
  if (!structure) return {};
  return {
    part: structure.part ?? null,
    type: structure.type,
    parameters: withoutNulParameters(structure.parameters),
    id: structure.id ?? null,
    encoding: structure.encoding ?? null,
    size: structure.size ?? null,
    disposition: structure.disposition ?? null,
    dispositionParameters: withoutNulParameters(structure.dispositionParameters),
    childNodes: structure.childNodes?.map((child) => structureToJson(child)) ?? [],
  };
};

const rawHeaderText = (lines: readonly { key: string; line: string }[], name: string): string | null => {
  const line = lines.find((candidate) => candidate.key.toLowerCase() === name)?.line;
  if (!line) return null;
  const separator = line.indexOf(":");
  return separator >= 0 ? line.slice(separator + 1).trim() || null : null;
};

export const parseEnvelopeHeaders = async (
  headers: Buffer | undefined,
): Promise<{ references: string[]; protocolFacts: ConnectorProtocolFacts }> => {
  const empty = {
    references: [],
    protocolFacts: EMPTY_MESSAGE_PROTOCOL_FACTS,
  } satisfies { references: string[]; protocolFacts: ConnectorProtocolFacts };
  if (!headers?.length) return empty;
  // Protocol facts keep raw header lines, so a raw NUL byte must go before parsing. Decoded
  // encoded words in References can still produce one afterwards.
  const source = headers.includes(0) ? Buffer.from(headers.filter((byte) => byte !== 0)) : headers;
  const parsed = await simpleParser(source, { skipHtmlToText: true, skipTextToHtml: true, skipImageLinks: true });
  const references = (
    Array.isArray(parsed.references)
      ? parsed.references.map(String)
      : typeof parsed.references === "string"
        ? (parsed.references.match(/<[^>]+>/g) ?? parsed.references.split(/\s+/))
        : []
  )
    .map(withoutNul)
    .filter(Boolean);
  const header = (name: string): unknown => rawHeaderText(parsed.headerLines, name) ?? parsed.headers.get(name);
  return {
    references,
    protocolFacts: extractMessageProtocolFacts(header),
  };
};

export const parseReferences = async (headers: Buffer | undefined): Promise<string[]> => (await parseEnvelopeHeaders(headers)).references;

export const mapFetchedEnvelope = async (message: FetchMessageObject, request: EnvelopeBatchRequest): Promise<ConnectorEnvelope> => {
  const envelope = message.envelope;
  // imapflow keeps a Date header or INTERNALDATE it cannot parse as the raw string. Such a string
  // is no usable time, and Postgres would reject it for the whole envelope batch.
  const sentAt = envelope?.date instanceof Date ? envelope.date : null;
  const state = splitRemoteFlags(message.flags ?? []);
  const parsedHeaders = await parseEnvelopeHeaders(message.headers);
  return {
    remoteRef: {
      kind: "imap",
      folderStableKey: request.folderStableKey,
      uidValidity: request.uidValidity,
      uid: String(message.uid),
      modseq: message.modseq?.toString() ?? null,
    },
    providerMessageId: message.emailId ?? null,
    providerThreadId: message.threadId ?? null,
    messageId: (envelope?.messageId && withoutNul(envelope.messageId).trim()) || null,
    inReplyTo: (envelope?.inReplyTo && withoutNul(envelope.inReplyTo).trim()) || null,
    references: parsedHeaders.references,
    protocolFacts: parsedHeaders.protocolFacts,
    subject: withoutNul(envelope?.subject ?? ""),
    sentAt,
    internalDate: message.internalDate instanceof Date ? message.internalDate : (sentAt ?? new Date(0)),
    sizeBytes: message.size ?? 0,
    flags: state.flags,
    labels: projectedKeywords(state.keywords, message.labels),
    addresses: {
      from: mapAddresses(envelope?.from),
      replyTo: mapAddresses(envelope?.replyTo),
      to: mapAddresses(envelope?.to),
      cc: mapAddresses(envelope?.cc),
      bcc: mapAddresses(envelope?.bcc),
    },
    mimeStructure: structureToJson(message.bodyStructure),
  };
};

const splitRemoteFlags = (values: Iterable<string>): { flags: string[]; keywords: string[] } => {
  const flags: string[] = [];
  const keywords: string[] = [];
  for (const value of values) (value.startsWith("\\") ? flags : keywords).push(value);
  return { flags: [...new Set(flags)].sort(), keywords: [...new Set(keywords)].sort() };
};

/**
 * The keywords Mail stores for a message: its IMAP keywords plus, on Gmail, its labels. Every read
 * of a message's state uses this, so a state read before a change compares like with like against
 * what sync stored.
 */
const projectedKeywords = (keywords: readonly string[], labels: Iterable<string> | undefined): string[] =>
  [...new Set([...keywords, ...(labels ?? [])])].sort();

const MESSAGE_STATE_QUERY = { uid: true, flags: true, labels: true, envelope: true } as const;

const existingMessageState = (message: FetchMessageObject): RemoteMessageState => {
  const state = splitRemoteFlags(message.flags ?? []);
  return {
    exists: true,
    flags: state.flags,
    keywords: projectedKeywords(state.keywords, message.labels),
    messageId: message.envelope?.messageId?.trim() || null,
    modseq: message.modseq?.toString() ?? null,
  };
};

/** Reads a selected message's state. imapflow asks for Gmail labels only when the server offers X-GM-EXT-1. */
export const fetchRemoteMessageState = async (client: Pick<ImapFlow, "fetchOne" | "search">, uid: number): Promise<RemoteMessageState> => {
  const message = await client.fetchOne(uid, MESSAGE_STATE_QUERY, { uid: true });
  if (!message) {
    await confirmAbsentUids(client, [uid]);
    return { exists: false, flags: [], keywords: [], messageId: null, modseq: null };
  }
  return existingMessageState(message);
};

/** A UID set in its shortest form, such as `3:5,9`. */
export const imapUidSet = (uids: readonly number[]): string => {
  const sorted = [...new Set(uids)].sort((left, right) => left - right);
  const ranges: string[] = [];
  for (let start = 0; start < sorted.length; ) {
    let end = start;
    while (end + 1 < sorted.length && sorted[end + 1] === sorted[end]! + 1) end += 1;
    ranges.push(end === start ? String(sorted[start]) : `${sorted[start]}:${sorted[end]}`);
    start = end + 1;
  }
  return ranges.join(",");
};

/**
 * A read that could not prove which messages are gone. ImapFlow's code for a throttled command, so
 * the work counts as transient: a command retries before its effect and reconciles after it.
 */
const unconfirmedAbsence = (foundUids?: number[]): Error =>
  foundUids
    ? Object.assign(new Error("The provider did not return a message that is still in the folder"), { code: "ETHROTTLE", foundUids })
    : Object.assign(new Error("Message absence could not be confirmed; the provider may be limiting requests"), { code: "ETHROTTLE" });

// ImapFlow ends FETCH empty after its ETHROTTLE retries run out, and SEARCH returns false
// on command failure. Neither answer proves absence without a successful UID search.
const listedUids = async (client: Pick<ImapFlow, "search">, uids: readonly number[]): Promise<number[]> => {
  if (uids.length === 0) return [];
  const found = await client.search({ uid: imapUidSet(uids) }, { uid: true });
  if (!Array.isArray(found)) throw unconfirmedAbsence();
  return found.filter((uid) => uids.includes(uid));
};

const confirmAbsentUids = async (client: Pick<ImapFlow, "search">, missing: readonly number[]): Promise<void> => {
  const stillListed = await listedUids(client, missing);
  if (stillListed.length > 0) throw unconfirmedAbsence(stillListed);
};

export const selectUidBatch = async (params: {
  lowUid: number;
  highUid: number;
  limit: number;
  search: (lowUid: number, highUid: number) => Promise<number[]>;
}): Promise<{ uids: number[]; nextHighUid: number | null }> => {
  const lowUid = Math.max(1, Math.floor(params.lowUid));
  const highUid = Math.max(lowUid, Math.floor(params.highUid));
  const limit = Math.max(1, Math.floor(params.limit));
  let span = Math.min(highUid - lowUid + 1, limit * 4);

  while (true) {
    const probeLow = Math.max(lowUid, highUid - span + 1);
    const matches = [...new Set(await params.search(probeLow, highUid))]
      .filter((uid) => Number.isInteger(uid) && uid >= probeLow && uid <= highUid)
      .sort((left, right) => left - right);
    if (matches.length >= limit || probeLow === lowUid) {
      const uids = matches.slice(-limit);
      const firstUid = uids[0];
      return {
        uids,
        nextHighUid: probeLow === lowUid && matches.length <= limit ? null : firstUid != null && firstUid > lowUid ? firstUid - 1 : null,
      };
    }
    span = Math.min(highUid - lowUid + 1, span * 4);
  }
};

const verify = async (config: ProviderConnectionInput, signal?: AbortSignal): Promise<ConnectorVerification> => {
  const result = await verifyImapSmtpTransports(config, signal);
  if (result.verification) return result.verification;
  const summary = `IMAP: ${result.diagnostics.imap.message}; SMTP: ${result.diagnostics.smtp.message}`;
  // The original failures let callers tell a provider that is down from one that rejects the account,
  // and the IMAP failure one whose mailbox server does not answer from one whose SMTP server does not.
  throw Object.assign(new Error(summary), {
    code: "PROVIDER_TRANSPORT_VERIFICATION_FAILED",
    diagnostics: result.diagnostics,
    failures: result.failures,
    imapFailure: result.imapFailure,
  });
};

const isServerRefusal = (error: unknown): boolean => {
  const status = (error as { responseStatus?: unknown } | null)?.responseStatus;
  return status === "NO" || status === "BAD";
};

const discoverFolders = async (config: ProviderConnectionInput, signal?: AbortSignal): Promise<RemoteFolder[]> =>
  withImapClient(
    config,
    async (client) => {
      const folders = await client.list({
        statusQuery: { messages: true, uidNext: true, uidValidity: true, unseen: true, highestModseq: true },
      });
      const capabilities = mapCapabilities(client);
      const result: RemoteFolder[] = [];
      for (const entry of folders) {
        const folder = mapFolder(entry);
        if (!folder.selectable) {
          result.push(folder);
          continue;
        }
        const aclRights = await readImapAclRights(client, entry.path, capabilities);
        if (aclRights) {
          folder.rights = aclRights.rights;
          folder.rightsSource = aclRights.source;
          result.push(folder);
          continue;
        }
        try {
          const lock = await client.getMailboxLock(entry.path, { readOnly: false });
          try {
            const readOnly = !client.mailbox || client.mailbox.readOnly === true;
            const fallback = selectFallbackRights(readOnly, capabilities);
            folder.rights = fallback.rights;
            folder.rightsSource = fallback.source;
          } finally {
            lock.release();
          }
        } catch (error) {
          // A server that refuses to select the folder answers NO/BAD; anything
          // else (socket, TLS, auth) is transient and must fail discovery.
          if (!isServerRefusal(error)) throw error;
          folder.rights = [];
          folder.rightsSource = "unknown";
        }
        result.push(folder);
      }
      return result;
    },
    signal,
  );

const fetchEnvelopeBatch = async (
  config: ProviderConnectionInput,
  request: EnvelopeBatchRequest,
  signal?: AbortSignal,
): Promise<EnvelopeBatch> =>
  withImapClient(
    config,
    async (client) => {
      const lock = await client.getMailboxLock(request.folderPath, { readOnly: true });
      try {
        assertSelectedMailbox(client, request.uidValidity);
        const highUid = Math.max(1, request.highUid);
        const lowUid = Math.max(1, request.lowUid ?? 1);
        const selected = request.uids
          ? { uids: [...new Set(request.uids)].sort((left, right) => left - right), nextHighUid: null }
          : await selectUidBatch({
              lowUid,
              highUid,
              limit: request.limit,
              search: async (probeLow, probeHigh) => {
                const matches = await client.search({ uid: `${probeLow}:${probeHigh}` }, { uid: true });
                assertSelectedMailbox(client, request.uidValidity);
                if (!Array.isArray(matches)) throw unconfirmedAbsence();
                return matches;
              },
            });
        const fetched: FetchMessageObject[] = [];
        if (selected.uids.length > 0) {
          for await (const message of client.fetch(
            selected.uids,
            {
              uid: true,
              flags: true,
              envelope: true,
              bodyStructure: true,
              internalDate: true,
              size: true,
              threadId: true,
              labels: true,
              headers: [
                "references",
                "return-path",
                "auto-submitted",
                "precedence",
                "list-id",
                "list-unsubscribe",
                "list-unsubscribe-post",
                "list-post",
                "list-help",
                "list-archive",
                "x-auto-response-suppress",
                "content-type",
                "importance",
                "priority",
                "x-priority",
                "disposition-notification-to",
                "x-spam-flag",
                "x-spam-status",
                "x-spam-score",
              ],
            },
            { uid: true },
          )) {
            fetched.push(message);
          }
          assertSelectedMailbox(client, request.uidValidity);
          const returned = new Set(fetched.map((message) => message.uid));
          await confirmAbsentUids(
            client,
            selected.uids.filter((uid) => !returned.has(uid)),
          );
        }
        fetched.sort((left, right) => right.uid - left.uid);
        const messages = await Promise.all(fetched.map((message) => mapFetchedEnvelope(message, request)));
        return { messages, nextHighUid: selected.nextHighUid };
      } finally {
        lock.release();
      }
    },
    signal,
  );

/**
 * A folder's STATUS as the sync reads it. A mailbox without persistent mod-sequences (NOMODSEQ)
 * reports HIGHESTMODSEQ 0, which offers no flag change either: it counts as no mod-sequence.
 */
export const folderStatusSnapshot = (
  status: Pick<StatusObject, "uidValidity" | "uidNext" | "highestModseq" | "messages">,
): FolderStatusSnapshot => {
  if (!status.uidValidity || !status.uidNext) {
    throw Object.assign(new Error("Provider folder status is incomplete"), { code: "INCOMPLETE_FOLDER_STATUS" });
  }
  return {
    uidValidity: status.uidValidity.toString(),
    uidNext: status.uidNext,
    highestModseq: status.highestModseq ? status.highestModseq.toString() : null,
    messages: status.messages ?? 0,
  };
};

const getFolderStatus = async (config: ProviderConnectionInput, folderPath: string, signal?: AbortSignal): Promise<FolderStatusSnapshot> =>
  withImapClient(
    config,
    async (client) =>
      folderStatusSnapshot(
        await client.status(folderPath, {
          messages: true,
          uidNext: true,
          uidValidity: true,
          highestModseq: true,
        }),
      ),
    signal,
    { statusOf: [folderPath] },
  );

type FolderStatusClient = Pick<ImapFlow, "capabilities" | "close" | "list">;

/** `getFolderStatuses` over a connected client; see there. */
export const readFolderStatuses = async (
  client: FolderStatusClient,
  folderPaths: readonly string[],
): Promise<Map<string, FolderStatusSnapshot | null>> => {
  // Without this command (RFC 5819), ImapFlow's `list` asks folder by folder.
  if (!client.capabilities.has("LIST-STATUS")) return new Map();
  const listed = await client.list({ statusQuery: { messages: true, uidNext: true, uidValidity: true, highestModseq: true } });
  const statuses = new Map(listed.map((entry) => [entry.path, entry.status]));
  return new Map(
    folderPaths.map((path) => {
      const status = statuses.get(path);
      return [path, status?.uidValidity && status.uidNext ? folderStatusSnapshot(status) : null];
    }),
  );
};

const getFolderStatuses: MailConnector["getFolderStatuses"] = async (config, folderPaths, signal) =>
  withImapClient(
    config,
    async (client) => {
      const answers = await readFolderStatuses(client, folderPaths);
      // Folder jobs connect next. They do not wait for the server's goodbye.
      client.close();
      return answers;
    },
    signal,
    { statusOf: folderPaths },
  );

const fetchFlagChanges = async (
  config: ProviderConnectionInput,
  folderPath: string,
  uidValidity: string,
  sinceModseq: string,
  lowUid: number,
  highUid: number,
  signal?: AbortSignal,
): Promise<FlagChange[]> =>
  withImapClient(
    config,
    async (client) => {
      const lock = await client.getMailboxLock(folderPath, { readOnly: true });
      try {
        assertSelectedMailbox(client, uidValidity);
        const changes: FlagChange[] = [];
        for await (const message of client.fetch(
          `${Math.max(1, lowUid)}:${Math.max(1, highUid)}`,
          { uid: true, flags: true, labels: true },
          { uid: true, changedSince: BigInt(sinceModseq) },
        )) {
          const state = splitRemoteFlags(message.flags ?? []);
          changes.push({
            uid: message.uid,
            modseq: message.modseq?.toString() ?? null,
            flags: state.flags,
            labels: projectedKeywords(state.keywords, message.labels),
          });
        }
        assertSelectedMailbox(client, uidValidity);
        // Exhausted FETCH retries can yield no rows or only part of a window. SEARCH MODSEQ
        // is inclusive, unlike CHANGEDSINCE, so start at the following sequence number.
        const found = await client.search(
          { uid: `${Math.max(1, lowUid)}:${Math.max(1, highUid)}`, modseq: BigInt(sinceModseq) + 1n },
          { uid: true },
        );
        if (!Array.isArray(found)) throw unconfirmedAbsence();
        const returned = new Set(changes.map((change) => change.uid));
        const unreturned = found.filter((uid) => !returned.has(uid));
        if (unreturned.length > 0) throw unconfirmedAbsence(unreturned);
        assertSelectedMailbox(client, uidValidity);
        return changes;
      } finally {
        lock.release();
      }
    },
    signal,
  );

const fetchUidWindow = async (
  config: ProviderConnectionInput,
  folderPath: string,
  uidValidity: string,
  lowUid: number,
  highUid: number,
  signal?: AbortSignal,
): Promise<FlagChange[]> =>
  withImapClient(
    config,
    async (client) => {
      const lock = await client.getMailboxLock(folderPath, { readOnly: true });
      try {
        assertSelectedMailbox(client, uidValidity);
        const entries: FlagChange[] = [];
        for await (const message of client.fetch(
          `${Math.max(1, lowUid)}:${Math.max(1, highUid)}`,
          { uid: true, flags: true, labels: true },
          { uid: true },
        )) {
          const state = splitRemoteFlags(message.flags ?? []);
          entries.push({
            uid: message.uid,
            modseq: message.modseq?.toString() ?? null,
            flags: state.flags,
            labels: projectedKeywords(state.keywords, message.labels),
          });
        }
        assertSelectedMailbox(client, uidValidity);
        // Reconciliation retires what this window leaves out, so one SEARCH of the same range
        // proves that the FETCH answer lists every message the folder still has.
        const found = await client.search({ uid: `${Math.max(1, lowUid)}:${Math.max(1, highUid)}` }, { uid: true });
        if (!Array.isArray(found)) throw unconfirmedAbsence();
        const returned = new Set(entries.map((entry) => entry.uid));
        const unreturned = found.filter((uid) => !returned.has(uid));
        if (unreturned.length > 0) throw unconfirmedAbsence(unreturned);
        return entries.sort((left, right) => left.uid - right.uid);
      } finally {
        lock.release();
      }
    },
    signal,
  );

type SourceDownloadClient = SelectedMailboxClient &
  Pick<ImapFlow, "search" | "fetchOne"> & {
    // imapflow resolves an empty object when FETCH returns no message, although its types promise one.
    download(uid: number, part: undefined, options: { uid: true }): Promise<Partial<DownloadObject>>;
  };

/** Only an explicit empty literal at the next byte proves that a source ends there; a missing answer does not. */
const endsAt = async (client: Pick<ImapFlow, "fetchOne">, uid: number, length: number): Promise<boolean> => {
  const probe = await client.fetchOne(uid, { uid: true, source: { start: length, maxLength: 1 } }, { uid: true });
  return !!probe && probe.source?.length === 0;
};

/**
 * Streams the requested sources of the selected folder in order. An absent UID or a listed message
 * whose partial-source probe answers metadata without a source yields nothing for the caller's
 * missing-source budget. A probe with a source retries the download; an empty retry or an
 * unanswered probe fails transiently without using that budget. A recovered source streams normally.
 * Source EOF requires the same usable connection; a source shorter than announced also needs
 * an explicit empty partial-source answer at the next byte.
 * A consumer that resolves "stop" leaves the remaining sources unfetched.
 */
export const downloadSelectedSources = async (
  client: SourceDownloadClient,
  requests: SourceDownloadRequest[],
  consume: (source: SourceDownload) => Promise<void | "stop">,
): Promise<void> => {
  for (const request of requests) {
    let download = await client.download(request.uid, undefined, { uid: true });
    if (!download.content || !download.meta) {
      // imapflow also answers every download with an empty object once the connection has closed.
      assertSelectedMailbox(client, request.uidValidity);
      if ((await listedUids(client, [request.uid])).length === 0) continue;
      const message = await client.fetchOne(request.uid, { uid: true, source: { start: 0, maxLength: 1 } }, { uid: true });
      if (!message) throw unconfirmedAbsence([request.uid]);
      if (message.source === undefined) continue;
      download = await client.download(request.uid, undefined, { uid: true });
      if (!download.content || !download.meta) throw unconfirmedAbsence([request.uid]);
    }
    let receivedBytes = 0;
    const expectedSize = download.meta.expectedSize ?? null;
    const confirmEnd = async (): Promise<void> => {
      assertSelectedMailbox(client, request.uidValidity);
      if (expectedSize == null || receivedBytes >= expectedSize) return;
      // A short source can be a provider size quirk or exhausted midstream FETCH retries.
      if (!(await endsAt(client, request.uid, receivedBytes))) throw unconfirmedAbsence([request.uid]);
      assertSelectedMailbox(client, request.uidValidity);
    };
    const guarded = new Transform({
      transform(chunk, _encoding, callback) {
        receivedBytes += chunk.length;
        callback(null, chunk);
      },
      flush(callback) {
        void confirmEnd().then(
          () => callback(),
          (error: unknown) => callback(error instanceof Error ? error : new Error(String(error))),
        );
      },
    });
    pipeline(download.content, guarded, () => {
      // The consumer receives errors on the guarded stream.
    });
    const source = { ...request, expectedSize: download.meta.expectedSize ?? null, stream: guarded };
    try {
      if ((await consume(source)) === "stop") break;
    } finally {
      if (!guarded.destroyed) guarded.destroy();
      if (!download.content.destroyed) download.content.destroy();
    }
  }
};

const downloadSourceBatch = async (
  config: ProviderConnectionInput,
  folderPath: string,
  requests: SourceDownloadRequest[],
  consume: (source: SourceDownload) => Promise<void | "stop">,
  signal?: AbortSignal,
): Promise<void> =>
  withImapClient(
    config,
    async (client) => {
      if (requests.length === 0) return;
      const expectedUidValidities = new Set(requests.map((request) => request.uidValidity));
      if (expectedUidValidities.size !== 1) {
        throw Object.assign(new Error("Source batch contains multiple UIDVALIDITY values"), { code: "INVALID_SOURCE_BATCH" });
      }
      const lock = await client.getMailboxLock(folderPath, { readOnly: true });
      try {
        assertSelectedUidValidity(client, requests[0]!.uidValidity);
        await downloadSelectedSources(client, requests, consume);
      } finally {
        lock.release();
      }
    },
    signal,
  );

/**
 * Fetches small sources of the selected folder with one command and delivers each as it arrives.
 * A message that is gone, delivered empty, larger than allowed or cut short is left out.
 */
export const fetchSelectedSmallSources = async (
  client: SelectedMailboxClient & Pick<ImapFlow, "fetch" | "fetchOne">,
  request: SmallSourcesRequest,
  deliver: (uid: number, source: Buffer) => void,
): Promise<void> => {
  const announced = new Map(request.messages.map((message) => [message.uid, message.sizeBytes]));
  if (announced.size === 0) return;
  assertSelectedMailbox(client, request.uidValidity);
  const short: { uid: number; source: Buffer }[] = [];
  for await (const { uid, source } of client.fetch(
    imapUidSet([...announced.keys()]),
    // One byte more than allowed tells a source that is larger than its announced size.
    { uid: true, source: { start: 0, maxLength: request.maxBytes + 1 } },
    { uid: true },
  )) {
    const size = announced.get(uid);
    if (size === undefined || !source?.length || source.length > request.maxBytes) continue;
    if (source.length < size) short.push({ uid, source });
    else deliver(uid, source);
  }
  for (const { uid, source } of short) if (await endsAt(client, uid, source.length)) deliver(uid, source);
};

const fetchSmallSources = async (
  config: ProviderConnectionInput,
  folderPath: string,
  request: SmallSourcesRequest,
  deliver: (uid: number, source: Buffer) => void,
  signal?: AbortSignal,
): Promise<void> =>
  withImapClient(
    config,
    async (client) => {
      const lock = await client.getMailboxLock(folderPath, { readOnly: true });
      try {
        await fetchSelectedSmallSources(client, request, deliver);
      } finally {
        lock.release();
      }
    },
    signal,
  );

const MAX_MESSAGE_HEADER_BYTES = 256 * 1024;

/** Fetches the two ends of one message of the selected folder; see `MailConnector.fetchMessageEnds`. */
export const fetchSelectedMessageEnds = async (
  client: SelectedMailboxClient & Pick<ImapFlow, "fetchOne">,
  request: MessageEndsRequest,
): Promise<{ beginning: Buffer; end: Buffer } | null> => {
  assertSelectedMailbox(client, request.uidValidity);
  const message = await client.fetchOne(
    request.uid,
    {
      uid: true,
      size: true,
      bodyParts: [
        // One byte more than allowed tells a header that is larger.
        { key: "HEADER", start: 0, maxLength: MAX_MESSAGE_HEADER_BYTES + 1 },
        { key: "TEXT", start: 0, maxLength: request.beginningBytes },
      ],
      source: { start: request.endStart, maxLength: request.endBytes },
    },
    { uid: true },
  );
  if (!message) return null;
  const { headers, source: end } = message;
  const text = message.bodyParts?.get("text");
  if (!headers || headers.length > MAX_MESSAGE_HEADER_BYTES || !text || !end) return null;
  const endsWith = request.endStart + end.length;
  // A short answer can be the end or a cut one.
  if (end.length < request.endBytes && endsWith !== message.size && !(await endsAt(client, request.uid, endsWith))) return null;
  assertSelectedMailbox(client, request.uidValidity);
  return { beginning: Buffer.concat([headers, text]), end };
};

const fetchMessageEnds = async (
  config: ProviderConnectionInput,
  folderPath: string,
  request: MessageEndsRequest,
  signal?: AbortSignal,
): Promise<{ beginning: Buffer; end: Buffer } | null> =>
  withImapClient(
    config,
    async (client) => {
      const lock = await client.getMailboxLock(folderPath, { readOnly: true });
      try {
        return await fetchSelectedMessageEnds(client, request);
      } finally {
        lock.release();
      }
    },
    signal,
  );

/** Fetches one piece of a source of the selected folder; see `MailConnector.fetchSourcePiece`. */
export const fetchSelectedSourcePiece = async (
  client: SelectedMailboxClient & Pick<ImapFlow, "fetchOne" | "search">,
  request: SourcePieceRequest,
): Promise<{ bytes: Buffer; size: number | null } | null> => {
  assertSelectedMailbox(client, request.uidValidity);
  const message = await client.fetchOne(
    request.uid,
    { uid: true, size: true, source: { start: request.start, maxLength: request.maxBytes } },
    { uid: true },
  );
  assertSelectedMailbox(client, request.uidValidity);
  if (!message) {
    if ((await listedUids(client, [request.uid])).length === 0) return null;
    throw unconfirmedAbsence([request.uid]);
  }
  if (message.source === undefined) return null;
  const size = message.size ?? null;
  const end = request.start + message.source.length;
  // A short piece can be the end or a cut answer.
  if (message.source.length > 0 && message.source.length < request.maxBytes && (size === null || end < size)) {
    if (!(await endsAt(client, request.uid, end))) throw unconfirmedAbsence([request.uid]);
    assertSelectedMailbox(client, request.uidValidity);
  }
  return { bytes: message.source, size };
};

const fetchSourcePiece = async (
  config: ProviderConnectionInput,
  folderPath: string,
  request: SourcePieceRequest,
  signal?: AbortSignal,
): Promise<{ bytes: Buffer; size: number | null } | null> =>
  withImapClient(
    config,
    async (client) => {
      const lock = await client.getMailboxLock(folderPath, { readOnly: true });
      try {
        return await fetchSelectedSourcePiece(client, request);
      } finally {
        lock.release();
      }
    },
    signal,
  );

const send = async (config: ProviderConnectionInput, request: SendRequest): Promise<SendResult> =>
  withSmtpTransport(config, async (transport) => {
    const formatAddress = (address: { name?: string | null; address: string }) => ({
      name: address.name?.trim() ?? "",
      address: address.address,
    });
    const info = await transport.sendMail({
      from: formatAddress(request.from),
      replyTo: request.replyTo ?? undefined,
      envelope: request.envelopeFrom
        ? { from: request.envelopeFrom, to: [...request.to, ...(request.cc ?? []), ...(request.bcc ?? [])].map((item) => item.address) }
        : undefined,
      to: request.to.map(formatAddress),
      cc: request.cc?.map(formatAddress),
      bcc: request.bcc?.map(formatAddress),
      subject: request.subject,
      text: request.text,
      html: request.html ?? undefined,
      messageId: request.messageId,
      inReplyTo: request.inReplyTo ?? undefined,
      references: request.references,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    return {
      accepted: info.accepted.map(String),
      rejected: info.rejected.map(String),
      response: info.response ?? "",
      messageId: info.messageId,
    };
  });

const sendSource = async (config: SmtpConnectionConfig, request: SendSourceRequest): Promise<SendResult> =>
  withSmtpTransport(
    config,
    async (transport) => {
      const abort = (): void => {
        request.source.destroy(request.signal?.reason instanceof Error ? request.signal.reason : undefined);
      };
      request.signal?.addEventListener("abort", abort, { once: true });
      try {
        const info = await transport.sendMail({
          raw: request.source,
          envelope: { from: request.envelopeFrom ?? "", to: request.recipients },
          dsn: request.deliveryStatusNotification
            ? {
                envid: request.deliveryStatusNotification.id,
                ret: "HDRS",
                notify: ["SUCCESS", "FAILURE", "DELAY"],
              }
            : undefined,
          disableFileAccess: true,
          disableUrlAccess: true,
        });
        return {
          accepted: info.accepted.map(String),
          rejected: info.rejected.map(String),
          response: info.response ?? "",
          messageId: info.messageId || request.messageId,
        };
      } finally {
        request.signal?.removeEventListener("abort", abort);
      }
    },
    { signal: request.signal },
  );

export const assertUidValidity = (actual: string | null, expected: string): void => {
  if (!actual || actual !== expected) {
    throw Object.assign(new Error("Folder UIDVALIDITY changed"), {
      code: "UIDVALIDITY_CHANGED",
      expected,
      actual: actual || null,
    });
  }
};

type SelectedMailboxClient = Pick<ImapFlow, "usable" | "mailbox">;

// ImapFlow answers SEARCH with undefined and yields nothing from FETCH once the
// socket dropped, so an empty result is only trustworthy while the mailbox is
// still selected on a usable connection.
export const assertSelectedMailbox = (client: SelectedMailboxClient, expected: string): void => {
  if (!client.usable || !client.mailbox) {
    throw Object.assign(new Error("IMAP connection lost while the folder was selected"), { code: "IMAP_CONNECTION_LOST" });
  }
  assertUidValidity(client.mailbox.uidValidity.toString(), expected);
};

const assertSelectedUidValidity = (client: ImapFlow, expected: string): void => {
  const actual = client.mailbox && client.mailbox.uidValidity.toString();
  assertUidValidity(actual || null, expected);
};

const withSelectedMailbox = async <T>(
  config: ProviderConnectionInput,
  target: Pick<RemoteMutationTarget, "folderPath" | "uidValidity">,
  fn: (client: ImapFlow) => Promise<T>,
): Promise<T> =>
  withImapClient(config, async (client) => {
    const lock = await client.getMailboxLock(target.folderPath, { readOnly: false });
    try {
      assertSelectedUidValidity(client, target.uidValidity);
      return await fn(client);
    } finally {
      lock.release();
    }
  });

const setFlags = async (config: ProviderConnectionInput, target: RemoteMutationTarget, flags: string[]): Promise<void> =>
  withSelectedMailbox(config, target, async (client) => {
    const changed = await client.messageFlagsSet(target.uid, flags, { uid: true });
    if (!changed)
      throw Object.assign(new Error("Provider did not confirm the remote flag replacement"), { code: "REMOTE_FLAGS_UNCONFIRMED" });
  });

export const assertProviderKeywordsSupported = (permanentFlags: Iterable<string> | undefined, keywords: string[]): void => {
  if (keywords.length === 0 || permanentFlags === undefined) return;
  const allowed = new Set([...permanentFlags].map((flag) => flag.toLowerCase()));
  if (allowed.has("\\*") || keywords.every((keyword) => allowed.has(keyword.toLowerCase()))) return;
  throw Object.assign(new Error("The provider does not allow custom keywords in this folder"), {
    code: "REMOTE_KEYWORDS_UNSUPPORTED",
  });
};

const changeMessageState = async (
  config: ProviderConnectionInput,
  target: RemoteMutationTarget,
  change: RemoteMessageStateChange,
): Promise<RemoteMessageState> =>
  withSelectedMailbox(config, target, async (client) => {
    assertProviderKeywordsSupported(client.mailbox ? client.mailbox.permanentFlags : undefined, change.addKeywords);
    const additions = [...new Set([...change.addFlags, ...change.addKeywords])];
    const removals = [...new Set([...change.removeFlags, ...change.removeKeywords])];
    let changedState = false;
    try {
      if (additions.length > 0) {
        const changed = await client.messageFlagsAdd(target.uid, additions, { uid: true });
        if (!changed)
          throw Object.assign(new Error("Provider did not confirm the remote state addition"), { code: "REMOTE_STATE_UNCONFIRMED" });
        changedState = true;
      }
      if (removals.length > 0) {
        const changed = await client.messageFlagsRemove(target.uid, removals, { uid: true });
        if (!changed)
          throw Object.assign(new Error("Provider did not confirm the remote state removal"), { code: "REMOTE_STATE_UNCONFIRMED" });
        changedState = true;
      }
      return await fetchRemoteMessageState(client, target.uid);
    } catch (cause) {
      if (!changedState) throw cause;
      throw Object.assign(new Error("Remote message state may have changed before the operation failed"), {
        code: "REMOTE_STATE_PARTIAL",
        cause,
      });
    }
  });

const mapCopyResult = (result: Awaited<ReturnType<ImapFlow["messageCopy"]>>, sourceUid: number): RemoteCopyResult => ({
  destinationUidValidity: result && result.uidValidity ? result.uidValidity.toString() : null,
  destinationUid: result && result.uidMap ? (result.uidMap.get(sourceUid) ?? null) : null,
});

const copy = async (config: ProviderConnectionInput, target: RemoteMutationTarget, destinationPath: string): Promise<RemoteCopyResult> =>
  withSelectedMailbox(config, target, async (client) => {
    const result = await client.messageCopy(target.uid, destinationPath, { uid: true });
    if (!result) throw Object.assign(new Error("Remote message copy failed"), { code: "REMOTE_COPY_FAILED" });
    return mapCopyResult(result, target.uid);
  });

const mapMoveResult = (result: Awaited<ReturnType<ImapFlow["messageMove"]>>): RemoteMoveResult =>
  result
    ? {
        completed: true,
        destinationUidValidity: result.uidValidity ? result.uidValidity.toString() : null,
        destinationUids: result.uidMap ?? new Map(),
      }
    : { completed: false, destinationUidValidity: null, destinationUids: new Map() };

const moveMessages = async (
  config: ProviderConnectionInput,
  source: RemoteMessageSet,
  destinationPath: string,
): Promise<RemoteMoveResult> =>
  withSelectedMailbox(config, source, async (client) => {
    const uids = imapUidSet(source.uids);
    if (capability(client, "MOVE")) return mapMoveResult(await client.messageMove(uids, destinationPath, { uid: true }));
    // Without MOVE the messages are copied, flagged \Deleted and expunged. Only UID EXPUNGE removes
    // exactly these messages; a plain EXPUNGE would also remove what other clients flagged.
    if (!capability(client, "UIDPLUS")) {
      throw Object.assign(new Error("Provider cannot move a message without losing the source"), { code: "SAFE_MOVE_UNSUPPORTED" });
    }
    // COPY copies all messages or none, so a refused copy left both folders as they were and
    // nothing may be expunged. imapflow's own fallback would expunge the source anyway.
    const copied = await client.messageCopy(uids, destinationPath, { uid: true });
    if (!copied) return mapMoveResult(false);
    const expunged = await client.messageDelete(uids, { uid: true });
    return { ...mapMoveResult(copied), completed: expunged === true };
  });

const deleteMessage = async (config: ProviderConnectionInput, target: RemoteMutationTarget): Promise<void> =>
  withSelectedMailbox(config, target, async (client) => {
    if (!capability(client, "UIDPLUS")) {
      throw Object.assign(new Error("Safe delete requires UIDPLUS"), { code: "SAFE_DELETE_UNSUPPORTED" });
    }
    const deleted = await client.messageDelete(target.uid, { uid: true });
    if (!deleted) {
      throw Object.assign(new Error("Remote delete did not complete safely"), { code: "REMOTE_DELETE_FAILED" });
    }
  });

const appendSource = async (
  config: ProviderConnectionInput,
  folderPath: string,
  source: Readable,
  byteLength: number,
  flags: string[] = ["\\Seen"],
  internalDate = new Date(),
  signal?: AbortSignal,
): Promise<RemoteAppendResult> => {
  let effectPossible = false;
  try {
    return await withImapClient(
      config,
      async (client) => {
        try {
          const result = await appendStream({ client, path: folderPath, source, byteLength, flags, internalDate });
          effectPossible = true;
          return result;
        } catch (error) {
          // Disposal can replace this error. Preserve the command's effect evidence too.
          effectPossible = !!(error && typeof error === "object" && "effectPossible" in error && error.effectPossible);
          throw error;
        }
      },
      signal,
    );
  } catch (error) {
    // A successful APPEND can still be rejected by session postconditions or
    // disposal. Such failures must retain the export's reconciliation marker.
    if (!effectPossible && error && typeof error === "object" && "effectPossible" in error) throw error;
    const sourceError = error instanceof Error ? error : new Error("IMAP APPEND failed");
    throw Object.assign(sourceError, { effectPossible });
  }
};

const normalizeMessageId = (value: string | null | undefined): string => value?.trim().toLowerCase() ?? "";

/**
 * Counts the selected folder's drafts up to `maxUid`: messages flagged `\Draft`, on Gmail the ones
 * with its Drafts label. A server with ESEARCH answers with the count alone; any other lists the
 * UIDs. A search the server refused is an error, not zero drafts.
 */
export const countDraftUids = async (client: Pick<ImapFlow, "search" | "capabilities" | "enabled">, maxUid: number): Promise<number> => {
  if (maxUid < 1) return 0;
  const gmail = client.capabilities.has("X-GM-EXT-1") || client.enabled.has("X-GM-EXT-1");
  const uid = `1:${maxUid}`;
  const result = await client.search(gmail ? { gmraw: "in:drafts", uid } : { draft: true, uid }, { uid: true, returnOptions: ["COUNT"] });
  if (Array.isArray(result)) return result.length;
  if (result && typeof result.count === "number") return result.count;
  throw Object.assign(new Error("Provider did not answer the draft search"), { code: "IMAP_SEARCH_FAILED" });
};

const countDraftMessages = async (
  config: ProviderConnectionInput,
  folderPath: string,
  uidValidity: string,
  maxUid: number,
  signal?: AbortSignal,
): Promise<number> =>
  withImapClient(
    config,
    async (client) => {
      const lock = await client.getMailboxLock(folderPath, { readOnly: true });
      try {
        assertSelectedMailbox(client, uidValidity);
        const count = await countDraftUids(client, maxUid);
        assertSelectedMailbox(client, uidValidity);
        return count;
      } finally {
        lock.release();
      }
    },
    signal,
  );

const findMessageById = async (
  config: ProviderConnectionInput,
  folderPath: string,
  messageId: string,
  signal?: AbortSignal,
): Promise<number[]> =>
  withImapClient(
    config,
    async (client) => {
      const lock = await client.getMailboxLock(folderPath, { readOnly: true });
      try {
        const matches = await client.search({ header: { "message-id": messageId } }, { uid: true });
        if (!Array.isArray(matches)) throw unconfirmedAbsence();
        if (matches.length === 0) return [];
        const expected = normalizeMessageId(messageId);
        const exact: number[] = [];
        for (const uid of matches.slice(-100)) {
          const message = await client.fetchOne(uid, { uid: true, envelope: true }, { uid: true });
          if (!message) await confirmAbsentUids(client, [uid]);
          else if (normalizeMessageId(message.envelope?.messageId) === expected) exact.push(uid);
        }
        return exact.sort((left, right) => left - right);
      } finally {
        lock.release();
      }
    },
    signal,
  );

const getMessageState = async (config: ProviderConnectionInput, target: RemoteMutationTarget): Promise<RemoteMessageState> =>
  withSelectedMailbox(config, target, (client) => fetchRemoteMessageState(client, target.uid));

const getMessageStates = async (config: ProviderConnectionInput, messages: RemoteMessageSet): Promise<Map<number, RemoteMessageState>> =>
  withSelectedMailbox(config, messages, async (client) => {
    const requested = new Set(messages.uids);
    const states = new Map<number, RemoteMessageState>();
    for await (const message of client.fetch(imapUidSet(messages.uids), MESSAGE_STATE_QUERY, { uid: true })) {
      if (requested.has(message.uid)) states.set(message.uid, existingMessageState(message));
    }
    await confirmAbsentUids(
      client,
      messages.uids.filter((uid) => !states.has(uid)),
    );
    return states;
  });

const createFolder = async (config: ProviderConnectionInput, path: string, subscribe: boolean): Promise<void> =>
  withImapClient(config, async (client) => {
    await client.mailboxCreate(path);
    if (subscribe && !(await client.mailboxSubscribe(path))) {
      throw Object.assign(new Error("Remote folder was created but could not be subscribed"), {
        code: "REMOTE_CREATE_SUBSCRIBE_PARTIAL",
      });
    }
  });

type RenameFolderClient = Pick<ImapFlow, "list" | "mailboxRename" | "mailboxSubscribe">;

const sameMailboxPath = (left: string, right: string): boolean =>
  left === right || (left.toUpperCase() === "INBOX" && right.toUpperCase() === "INBOX");

export const renameImapFolder = async (client: RenameFolderClient, path: string, newPath: string): Promise<void> => {
  const current = (await client.list()).find((folder) => sameMailboxPath(folder.path, path));
  if (!current) {
    throw Object.assign(new Error("Remote folder does not exist"), { code: "REMOTE_FOLDER_NOT_FOUND" });
  }

  await client.mailboxRename(path, newPath);
  if (current.subscribed && !(await client.mailboxSubscribe(newPath))) {
    throw Object.assign(new Error("Remote folder was renamed but its subscription could not be restored"), {
      code: "REMOTE_RENAME_SUBSCRIBE_PARTIAL",
    });
  }
};

const renameFolder = async (config: ProviderConnectionInput, path: string, newPath: string): Promise<void> =>
  withImapClient(config, async (client) => {
    await renameImapFolder(client, path, newPath);
  });

const deleteFolder = async (config: ProviderConnectionInput, path: string): Promise<void> =>
  withImapClient(config, async (client) => {
    await client.mailboxDelete(path);
  });

const setFolderSubscription = async (config: ProviderConnectionInput, path: string, subscribed: boolean): Promise<void> =>
  withImapClient(config, async (client) => {
    const changed = subscribed ? await client.mailboxSubscribe(path) : await client.mailboxUnsubscribe(path);
    if (!changed) {
      throw Object.assign(new Error("Provider did not confirm the remote folder subscription"), {
        code: "REMOTE_SUBSCRIPTION_UNCONFIRMED",
      });
    }
  });

/** Connects and opens a change listener, and closes the client when either step fails. */
export const listenOnImapSession = async (
  { client }: ImapSession,
  request: ConnectorChangeListenerRequest,
): Promise<ConnectorChangeListener> => {
  try {
    await client.connect();
    return await openImapChangeListener(client, request);
  } catch (error) {
    client.close();
    throw error;
  }
};

const listenForChanges = async (
  config: ProviderConnectionInput,
  request: ConnectorChangeListenerRequest,
): Promise<ConnectorChangeListener> => {
  const endpoint = await resolvePublicEndpoint(config.imap);
  return connectPastLooks(() => listenOnImapSession(createImapClient(config, endpoint), request));
};

export const imapSmtpConnector: MailConnector = {
  verify,
  verifySmtp: verifySmtpTransport,
  discoverLimits,
  discoverFolders,
  getFolderStatus,
  getFolderStatuses,
  fetchEnvelopeBatch,
  fetchFlagChanges,
  fetchUidWindow,
  countDraftMessages,
  downloadSourceBatch,
  fetchSmallSources,
  fetchMessageEnds,
  fetchSourcePiece,
  send,
  sendSource,
  setFlags,
  changeMessageState,
  copy,
  moveMessages,
  delete: deleteMessage,
  appendSource,
  findMessageById,
  getMessageState,
  getMessageStates,
  createFolder,
  renameFolder,
  deleteFolder,
  setFolderSubscription,
  withSession,
  listenForChanges,
};
