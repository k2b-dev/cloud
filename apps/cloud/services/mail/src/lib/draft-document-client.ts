import {
  createSharedTextProvider,
  listSharedTextOfflineGenerations,
  openAuthorizedSharedTextOffline,
  SHARED_TEXT_ACK_TIMEOUT_MS,
  type SharedTextInverseRequest,
  type SharedTextOfflineSession,
  type SharedTextProvider,
  type SharedTextProviderError,
} from "@k2b/cloud/browser/shared-text";
import { encoding, i18n } from "@k2b/stdlib";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { z } from "zod";
import { type DraftEditableContent, draftEditableContentInputSchema, draftSchema, type MailDraft } from "../contracts";
import {
  DRAFT_DOCUMENT_EXPECTED_USER_QUERY,
  draftDocumentSaveSchema,
  draftDocumentSessionSchema,
  draftGenerationSchema,
  MAX_DRAFT_DOCUMENT_PAYLOAD,
} from "../draft-document-contracts";
import {
  DRAFT_BODY,
  DRAFT_PAGE_WRITE,
  draftRecipientConfirmation,
  joinDraftContents,
  readDraftDocument,
  writeLocalDraftHeaders,
} from "./draft-document";
import { draftRecoveryRequestId } from "./draft-document-client-recovery";
import { decodeMailDraftDocumentMessage, MAIL_DRAFT_DOCUMENT_TERMINAL_CODES } from "./draft-document-protocol";
import { compileDraftTextChanges } from "./draft-document-text-diff";
import { openMailUserDraftStorage, synchronizeMailDraftStorageUser } from "./mail-user-draft-storage";

export const mailSharedDraftMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      connecting: "Connecting…",
      saved: "Saved on server",
      saving: "Saving…",
      localSaved: "Saved on this device",
      pending: "Changes awaiting durable storage",
      offline: "Offline",
      storageFailed: "This device could not save your changes. Keep the draft open and retry, or copy your text.",
      notRemembered: "Changes stay in this tab only. Keep it open until saving succeeds.",
      remember: "Remember this device",
      forget: "Do not remember this device",
      retry: "Retry saving",
      copy: "Copy draft",
      restoreProposal: "Apply proposal",
      discardProposal: "Discard proposal",
      recover: "Recover unsent changes",
      frozen: "This draft was closed or replaced. Your unsent text remains here for recovery.",
      permission: "Editing is unavailable. Your unsent text remains here to copy.",
      sessionExpired: "Your sign-in expired. Your unsent text remains here until you sign in again.",
      syncFirst: "Wait for the connection and synchronization, then retry saving.",
      generation: "This draft changed. Keep your text and reopen the draft.",
      bodyEditFailed: "This body change could not be applied safely. Keep your proposed text and try a smaller change.",
      syncTimeout: "Synchronization timed out. Your changes remain here. Retry saving or copy your text.",
      recipientsTitle: "Review changed recipients",
      recipients: "Someone changed the sender or recipients. Check them before sending.",
      confirm: "Send to these recipients",
      tableFailed: "The table action could not be confirmed. Keep the draft open.",
      tablePending: "Waiting for the table change…",
      retainedColumn: "Column kept because others wrote in it",
      tableUnknown: "The table action may have been applied. Waiting for confirmation; do not repeat it.",
      stopWaiting: "Stop waiting",
      restSaved: "Unsent changes were saved in a recovery draft.",
      restUnchanged: "This device has no changes beyond the saved draft.",
      restCopied: "This device's unsent changes were kept as a recovery copy of the open draft. Open it to restore them.",
      restCopiedClosed:
        "This device's unsent changes were kept as a recovery copy of this draft. It is being sent, so they can be restored only if the send is undone.",
      restCopiedClosedOther:
        "This device's unsent changes were kept as a recovery copy of another reply in this conversation. It is being sent, so they can be restored only if its send is undone.",
      openRest: "Open recovery draft",
      openDraft: "Open draft",
      reopen: "Reopen current draft",
      restLabel: "Recovery draft",
      restSource: "Original draft",
    },
    de: {
      connecting: "Verbindung wird hergestellt…",
      saved: "Auf dem Server gespeichert",
      saving: "Speichert …",
      localSaved: "Auf diesem Gerät gesichert",
      pending: "Änderungen warten auf dauerhafte Speicherung",
      offline: "Offline",
      storageFailed:
        "Dieses Gerät konnte deine Änderungen nicht speichern. Lass den Entwurf geöffnet und versuche es erneut oder kopiere deinen Text.",
      notRemembered: "Änderungen bleiben nur in diesem Tab. Lass ihn geöffnet, bis das Speichern gelingt.",
      remember: "Dieses Gerät merken",
      forget: "Dieses Gerät nicht merken",
      retry: "Speichern erneut versuchen",
      copy: "Entwurf kopieren",
      restoreProposal: "Vorschlag übernehmen",
      discardProposal: "Vorschlag verwerfen",
      recover: "Ungesendete Änderungen sichern",
      frozen: "Dieser Entwurf wurde geschlossen oder ersetzt. Dein ungesendeter Text bleibt hier zur Wiederherstellung.",
      permission: "Bearbeiten ist nicht möglich. Dein ungesendeter Text bleibt hier zum Kopieren.",
      sessionExpired: "Deine Anmeldung ist abgelaufen. Dein ungesendeter Text bleibt hier, bis du dich erneut anmeldest.",
      syncFirst: "Warte auf die Verbindung und den Abgleich und versuche das Speichern erneut.",
      generation: "Dieser Entwurf hat sich geändert. Behalte deinen Text und öffne ihn erneut.",
      bodyEditFailed:
        "Diese Textänderung konnte nicht sicher übernommen werden. Behalte deinen vorgeschlagenen Text und versuche eine kleinere Änderung.",
      syncTimeout: "Der Abgleich dauert zu lange. Deine Änderungen bleiben hier. Versuche das Speichern erneut oder kopiere deinen Text.",
      recipientsTitle: "Geänderte Empfänger prüfen",
      recipients: "Jemand hat Absender oder Empfänger geändert. Prüfe sie vor dem Senden.",
      confirm: "An diese Empfänger senden",
      tableFailed: "Die Tabellenaktion konnte nicht bestätigt werden. Lass den Entwurf geöffnet.",
      tablePending: "Tabellenänderung wird abgeglichen…",
      retainedColumn: "Spalte bleibt, weil andere darin geschrieben haben",
      tableUnknown: "Die Tabellenaktion wurde möglicherweise übernommen. Die Bestätigung steht noch aus; bitte nicht wiederholen.",
      stopWaiting: "Warten beenden",
      restSaved: "Ungesendete Änderungen wurden in einem Rest-Entwurf gespeichert.",
      restUnchanged: "Dieses Gerät hat keine Änderungen gegenüber dem gespeicherten Entwurf.",
      restCopied:
        "Die ungesendeten Änderungen dieses Geräts wurden als Wiederherstellungskopie des offenen Entwurfs gesichert. Öffne ihn, um sie wiederherzustellen.",
      restCopiedClosed:
        "Die ungesendeten Änderungen dieses Geräts wurden als Wiederherstellungskopie dieses Entwurfs gesichert. Er wird gerade gesendet; wiederherstellen lassen sie sich nur, wenn das Senden rückgängig gemacht wird.",
      restCopiedClosedOther:
        "Die ungesendeten Änderungen dieses Geräts wurden als Wiederherstellungskopie einer anderen Antwort in dieser Unterhaltung gesichert. Sie wird gerade gesendet; wiederherstellen lassen sie sich nur, wenn ihr Senden rückgängig gemacht wird.",
      openRest: "Rest-Entwurf öffnen",
      openDraft: "Entwurf öffnen",
      reopen: "Aktuellen Entwurf öffnen",
      restLabel: "Rest-Entwurf",
      restSource: "Ursprünglicher Entwurf",
    },
  },
});

const durableSchema = draftDocumentSaveSchema;
const restSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unchanged"), durableSourceState: z.string() }),
  z.object({ status: z.enum(["kept", "recovered"]), draft: draftSchema, durableSourceState: z.string() }),
]);

/** Includes delete sets: state vectors alone cannot prove that a deletion was stored. */
export const draftSnapshotCovers = (snapshot: Uint8Array, state: Uint8Array): boolean => {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, snapshot);
    return !doc.store.pendingStructs && !doc.store.pendingDs && Y.snapshotContainsUpdate(Y.snapshot(doc), state);
  } finally {
    doc.destroy();
  }
};

const applyDraftTextChanges = (text: Y.Text, changes: ReturnType<typeof compileDraftTextChanges>): void => {
  let offset = 0;
  for (let index = 0; index < changes.length; ) {
    const part = changes[index]!;
    if (!part.added && !part.removed) {
      offset += part.value.length;
      index++;
      continue;
    }
    let removed = 0;
    let inserted = "";
    while (index < changes.length && (changes[index]!.added || changes[index]!.removed)) {
      const change = changes[index++]!;
      if (change.removed) removed += change.value.length;
      else inserted += change.value;
    }
    // Preserve every unchanged run and retain each replacement's right-edge anchor.
    // jsdiff compares code points; Y.Text positions use UTF-16 lengths.
    if (inserted) text.insert(offset, inserted);
    if (removed) text.delete(offset + inserted.length, removed);
    offset += inserted.length;
  }
};

/** Local external body edits (templates/signatures); remote updates always go through yCollab. */
export const spliceDraftText = (text: Y.Text, next: string): void =>
  applyDraftTextChanges(text, compileDraftTextChanges(text.toString(), next));

export type MailSharedDraftState = {
  connected: boolean;
  ready: boolean;
  terminal: boolean;
  changes: number;
  dirty: boolean;
  remembering: boolean;
  locallySaved: boolean;
  saving: boolean;
  message: string;
  error: boolean;
  structuring: boolean;
  recipientsChanged: boolean;
  recoveryDraft: MailDraft | null;
  restUnchanged: boolean;
  /**
   * The input became a recovery copy of an existing draft (the server's `kept`): `open` when that draft can
   * restore it, `closed` while it is being sent. `recoveryDraft` names it when it is another draft.
   */
  restCopied: "open" | "closed" | null;
  /** The comparison with the closed draft failed: the device's input is not known to be safe yet. */
  restFailed: boolean;
  /** A refused external proposal, independent of incoming document projections. */
  rejectedEdit: DraftEditableContent | null;
};

export type MailDraftDocumentClient = {
  doc: Y.Doc;
  awareness: Awareness;
  undoManager: Y.UndoManager;
  provider: SharedTextProvider;
  generation: string;
  edit: (content: DraftEditableContent) => void;
  restoreRejectedEdit: () => void;
  discardRejectedEdit: () => void;
  save: () => Promise<z.infer<typeof durableSchema>>;
  recover: () => Promise<z.infer<typeof restSchema>>;
  refresh: () => Promise<void>;
  retry: () => Promise<void | z.infer<typeof durableSchema> | z.infer<typeof restSchema>>;
  postAction: (body: unknown, signal: AbortSignal) => Promise<Response>;
  /** The person did more in a table than the document has, because the server works on an earlier table action. */
  holdTable: (holds: boolean) => void;
  freeze: () => void;
  content: () => DraftEditableContent;
  state: () => MailSharedDraftState;
  recipientsConfirmed: () => void;
  setRemembering: (value: boolean) => Promise<void>;
  flushLocal: () => Promise<boolean>;
  discardLocal: () => Promise<void>;
  dispose: () => void;
};

export async function openMailDraftDocumentClient(options: {
  mailboxId: string;
  draft: MailDraft;
  userId: string;
  locale: () => string;
  signal: AbortSignal;
  rememberDevice?: boolean;
  /**
   * What the composer showed when it started to open the draft, and what it holds now. A person types meanwhile; that
   * input joins the document before `onContent` first reports it.
   */
  input: () => { base: DraftEditableContent; current: DraftEditableContent };
  onState: (state: MailSharedDraftState) => void;
  onContent: (content: DraftEditableContent) => void;
  onDurable: (content: DraftEditableContent, revision: number) => void;
  onFrozen: () => void;
  onAuthenticationRequired: () => void;
}): Promise<MailDraftDocumentClient> {
  const t = () => mailSharedDraftMessages.resolve([options.locale()]).t;
  let deviceStorage: Storage | null;
  try {
    deviceStorage = localStorage;
    deviceStorage.getItem("cloud:mail:shared:probe");
  } catch (error) {
    // Explicit memory-only editing must also work when the browser blocks device storage entirely.
    if (options.rememberDevice !== false) throw error;
    deviceStorage = null;
  }
  const pendingGenerationPrefix = `cloud:mail:shared:pending:${options.userId}:${options.draft.id}:`;
  // IndexedDB keys share the saved bytes' transaction boundary. A localStorage hint
  // can disappear while another tab's save commits, so it cannot discover pending input.
  const pendingGenerations =
    typeof indexedDB === "undefined"
      ? [] // No offline database API exists in this browser; explicit tab-only editing remains available.
      : await listSharedTextOfflineGenerations({ userId: options.userId, draftId: options.draft.id });
  const previousGeneration = pendingGenerations
    .map((value) => draftGenerationSchema.safeParse(value))
    .flatMap((result) => (result.success ? [result.data] : []))
    .sort((left, right) => (BigInt(left) < BigInt(right) ? -1 : BigInt(left) > BigInt(right) ? 1 : 0))[0];
  const generation = previousGeneration ?? options.draft.generation;
  const pendingGenerationKey = `${pendingGenerationPrefix}${generation}`;
  if (!generation) throw new Error(t().generation);
  const path = `/api/mail/mailboxes/${encodeURIComponent(options.mailboxId)}/drafts/${encodeURIComponent(options.draft.id)}/document`;
  const accountQuery = new URLSearchParams({ [DRAFT_DOCUMENT_EXPECTED_USER_QUERY]: options.userId }).toString();
  const identity = { userId: options.userId, draftId: options.draft.id, generation };
  const storageKey = `cloud:mail:shared:${identity.userId}:${identity.draftId}:${generation}`;
  // Yjs input lives in logout-fenced IndexedDB. Refused external proposals use
  // Mail's separate expiring recovery journal; transport hints contain no text.
  let remembering = options.rememberDevice ?? deviceStorage?.getItem(`${storageKey}:remember`) !== "no";
  if (!remembering && previousGeneration !== undefined) throw new Error(t().storageFailed);
  if (options.rememberDevice !== undefined) deviceStorage?.setItem(`${storageKey}:remember`, remembering ? "yes" : "no");
  const request = async (suffix: string, body?: unknown, signal: AbortSignal = options.signal): Promise<unknown> => {
    const response = await fetch(`${path}${suffix}?${accountQuery}`, {
      method: body === undefined ? "GET" : "POST",
      credentials: "same-origin",
      cache: "no-store",
      signal,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      if (response.status === 401) {
        options.onAuthenticationRequired();
        throw new Error(t().sessionExpired);
      }
      const result: unknown = await response.json().catch(() => null);
      const message =
        result && typeof result === "object" && "message" in result && typeof result.message === "string" ? result.message : t().pending;
      throw new Error(message);
    }
    return response.json();
  };
  let metadataFailure = false;
  const authorize = async (signal: AbortSignal) => {
    const authorized = draftDocumentSessionSchema.parse(await request("", undefined, signal));
    if (deviceStorage) {
      try {
        synchronizeMailDraftStorageUser(deviceStorage, options.userId);
        metadataFailure = false;
      } catch {
        // Metadata failure must not prevent server editing or reading existing recovery input.
        metadataFailure = remembering;
      }
    }
    return authorized;
  };
  let offline: SharedTextOfflineSession | undefined;
  let local: Uint8Array | null = null;
  let originalBaseCursor: string | null = null;
  let authorization: z.infer<typeof draftDocumentSessionSchema>;
  // Capture logout epoch before authorization, then check the live generation before any bytes leave storage.
  if (remembering) {
    const opened = await openAuthorizedSharedTextOffline(
      identity,
      async (signal) => {
        const current = await authorize(signal);
        // A closed generation may be read only to recover its original input; it never starts a provider.
        return current;
      },
      options.signal,
    );
    offline = opened.session;
    authorization = opened.authorization;
    local = opened.state;
    originalBaseCursor = local ? opened.baseCursor : authorization.fresh.cursor;
  } else {
    authorization = await authorize(options.signal);
    originalBaseCursor = authorization.fresh.cursor;
  }
  const doc = new Y.Doc();
  let cleanupAwareness: Awareness | undefined;
  let cleanupManager: Y.UndoManager | undefined;
  let cleanupProvider: SharedTextProvider | undefined;
  try {
    options.signal.throwIfAborted();
    offline?.signal.throwIfAborted();
    if (!authorization.historyComplete) throw new Error(t().generation);
    const outdated = authorization.generation !== generation;
    // Never apply a new generation's base to old pending identities.
    if (!outdated) Y.applyUpdate(doc, encoding.fromBase64(authorization.fresh.state), "remote");
    if (local) Y.applyUpdate(doc, local, "remote");
    if (outdated && !local) {
      offline?.close();
      doc.destroy();
      if (deviceStorage?.getItem(pendingGenerationKey) === generation) deviceStorage?.removeItem(pendingGenerationKey);
      return openMailDraftDocumentClient({ ...options, draft: { ...options.draft, generation: authorization.generation } });
    }
    let recipientBaseline: DraftEditableContent = options.draft;
    if (local && !outdated) {
      const previous = new Y.Doc();
      try {
        Y.applyUpdate(previous, local);
        recipientBaseline = readDraftDocument(previous);
      } finally {
        previous.destroy();
      }
    }
    let projection = readDraftDocument(doc);
    const awareness = new Awareness(doc);
    cleanupAwareness = awareness;
    const undoManager = new Y.UndoManager(doc.getText(DRAFT_BODY), { trackedOrigins: new Set([null, DRAFT_PAGE_WRITE]) });
    cleanupManager = undoManager;
    const closed = outdated || authorization.frozen !== null || authorization.lifecycle !== "draft";
    // The authorized fresh state is the SQL snapshot plus the retained JetStream log,
    // so everything in it is already durable. With lazy snapshots it often runs ahead
    // of the SQL row; starting from SQL alone would keep "saving" forever.
    let durableState = outdated
      ? encoding.fromBase64(authorization.durable.state)
      : Y.mergeUpdates([encoding.fromBase64(authorization.durable.state), encoding.fromBase64(authorization.fresh.state)]);
    const state: MailSharedDraftState = {
      connected: false,
      ready: false,
      terminal: closed,
      changes: local ? 1 : 0,
      dirty: !draftSnapshotCovers(durableState, Y.encodeStateAsUpdate(doc)),
      remembering,
      locallySaved: Boolean(local) && !metadataFailure,
      saving: false,
      message: closed ? t().frozen : metadataFailure ? t().storageFailed : t().connecting,
      error: metadataFailure,
      structuring: false,
      recipientsChanged: draftRecipientConfirmation(projection) !== draftRecipientConfirmation(recipientBaseline),
      recoveryDraft: null,
      restUnchanged: false,
      restCopied: null,
      restFailed: false,
      rejectedEdit: null,
    };
    let disposed = false;
    let storageQueue: Promise<void> = Promise.resolve();
    let storageFailure: Error | null = metadataFailure ? new Error(t().storageFailed) : null;
    let proposalStorage: ReturnType<typeof openMailUserDraftStorage> | undefined;
    let proposalKey: string | undefined;
    const openProposalStorage = () => {
      if (deviceStorage) {
        proposalStorage = openMailUserDraftStorage(deviceStorage, options.userId);
        const pointer = `cloud:mail:rejected-editor:${options.userId}:${options.draft.id}`;
        const editor = window.sessionStorage.getItem(pointer) ?? crypto.randomUUID();
        window.sessionStorage.setItem(pointer, editor);
        proposalKey = `rejected:${options.draft.id}:editor:${editor}`;
        const raw = proposalStorage.getItem(proposalKey);
        if (raw && !state.rejectedEdit) {
          state.rejectedEdit = draftEditableContentInputSchema.parse(JSON.parse(raw));
        }
      }
    };
    if (remembering) {
      try {
        openProposalStorage();
      } catch {
        /* A rejected proposal will remain guarded in memory if device storage fails. */
      }
    }
    let storageVersion = 0;
    const waiters = new Set<() => void>();
    let structuralPending = 0;
    let tableHolds = false;
    /** A socket error the provider survives; a later replay proves the connection works again. */
    let transportError = false;
    const snapshotState = (): MailSharedDraftState =>
      state.rejectedEdit && !state.terminal && !state.error ? { ...state, error: true, message: t().bodyEditFailed } : { ...state };
    const emit = () => {
      // The action stays pending across a network drop; losing readiness is not a receipt.
      state.structuring = structuralPending > 0 || tableHolds;
      if (!disposed) options.onState(snapshotState());
      for (const wake of waiters) wake();
    };
    const fail = (error: unknown) => {
      state.error = true;
      state.message = error instanceof Error ? error.message : t().pending;
      emit();
    };
    let pendingLocal: { bytes: Uint8Array; baseCursor: string | null; version: number } | null = null;
    let pendingSnapshot: Uint8Array | null = null;
    let storageRunning = false;
    const pumpStorage = () => {
      if (storageRunning || !offline || offline.signal.aborted || !remembering) return;
      storageRunning = true;
      const store = offline;
      storageQueue = (async () => {
        // Coalesce full states while IndexedDB is busy. At most one next input and snapshot stay in memory.
        while (offline === store && !store.signal.aborted && remembering && (pendingLocal || pendingSnapshot)) {
          if (pendingLocal) {
            const input = pendingLocal;
            pendingLocal = null;
            await store.save(input.bytes, input.baseCursor);
            store.signal.throwIfAborted();
            storageFailure = null;
            state.locallySaved = input.version === storageVersion && !metadataFailure;
            emit();
          } else if (pendingSnapshot) {
            const bytes = pendingSnapshot,
              version = storageVersion;
            pendingSnapshot = null;
            const covered = await store.acknowledgeSnapshot({ identity, state: bytes, durability: "durable" });
            store.signal.throwIfAborted();
            if (covered && version === storageVersion && !pendingLocal && deviceStorage?.getItem(pendingGenerationKey) === generation) {
              deviceStorage?.removeItem(pendingGenerationKey);
            }
          }
        }
      })()
        .catch((error: unknown) => {
          storageFailure = error instanceof Error ? error : new Error(t().storageFailed);
          state.locallySaved = false;
          state.error = true;
          state.message = t().storageFailed;
          emit();
        })
        .finally(() => {
          storageRunning = false;
          if (!storageFailure && (pendingLocal || pendingSnapshot)) pumpStorage();
        });
    };
    const flushStorage = async () => {
      while (storageRunning) await storageQueue;
    };
    const persistLocal = (bytes: Uint8Array, baseCursor?: string | null) => {
      state.locallySaved = false;
      if (!remembering || !offline) return;
      try {
        deviceStorage?.setItem(pendingGenerationKey, generation);
        metadataFailure = false;
      } catch (error) {
        metadataFailure = true;
        storageFailure = error instanceof Error ? error : new Error(t().storageFailed);
        state.error = true;
        state.message = t().storageFailed;
      }
      pendingLocal = { bytes, baseCursor: baseCursor === undefined ? originalBaseCursor : baseCursor, version: ++storageVersion };
      pumpStorage();
    };
    const acknowledge = (bytes: Uint8Array) => {
      // Retained log updates and persisted snapshots are both durable evidence.
      // Never fill gaps with the live document: it may contain unacknowledged input.
      durableState = Y.mergeUpdates([durableState, bytes]);
      pendingSnapshot = durableState;
      pumpStorage();
      if (draftSnapshotCovers(durableState, Y.encodeStateAsUpdate(doc))) {
        state.dirty = false;
        state.changes = 0;
        // A BUSY retry can recover on the same socket, without another onReady.
        transportError = false;
        if (!state.terminal && !storageFailure) {
          state.message = t().saved;
          state.error = false;
        }
      }
      emit();
    };
    const project = (_update: Uint8Array, _origin: unknown, _doc: Y.Doc, transaction: Y.Transaction) => {
      try {
        const next = readDraftDocument(doc);
        if (!transaction.local && draftRecipientConfirmation(next) !== draftRecipientConfirmation(projection))
          state.recipientsChanged = true;
        projection = next;
        if (!transaction.local && !draftSnapshotCovers(durableState, Y.encodeStateAsUpdate(doc))) {
          state.dirty = true;
          persistLocal(Y.encodeStateAsUpdate(doc));
          if (!state.error && !state.terminal) state.message = t().pending;
        }
        options.onContent(next);
        emit();
      } catch (error) {
        state.terminal = true;
        fail(error);
      }
    };
    doc.on("update", project);
    const acknowledgeLogState = (bytes: Uint8Array[]) =>
      queueMicrotask(() => {
        // A broker cursor proves retention whatever the connection state: replay
        // frames arrive before replayReady and must still count as durable.
        if (!disposed && !state.terminal && bytes.length) acknowledge(Y.mergeUpdates(bytes));
      });
    const socketUrl = new URL(`${path}/socket?${accountQuery}`, window.location.href);
    socketUrl.protocol = socketUrl.protocol === "https:" ? "wss:" : "ws:";
    /**
     * The room refused this device's own unacknowledged input on the live generation; only a copy can keep it.
     * A reopen without such input (an access or history check) refuses nothing and copies nothing.
     */
    let refused = false;
    const fatal = (error: SharedTextProviderError) => {
      const expired = error.code === "SESSION_EXPIRED";
      if (expired) options.onAuthenticationRequired();
      state.terminal = true;
      state.ready = false;
      state.connected = false;
      state.message = expired ? t().sessionExpired : error.message || t().permission;
      state.error = true;
      emit();
      if (error.reopen) {
        refused = cleanupProvider?.hasUnsentChanges() ?? false;
        options.onFrozen();
        void recover().catch(fail);
      }
    };
    const provider: SharedTextProvider = createSharedTextProvider({
      doc,
      awareness,
      undoManager,
      docId: options.draft.id,
      initialGeneration: generation,
      initialCursor: outdated ? null : authorization.fresh.cursor,
      initialPending:
        local && !closed
          ? {
              docId: options.draft.id,
              generation,
              state: local,
              text: projection.body,
              pending: [],
              baseCursor: originalBaseCursor,
            }
          : undefined,
      maxSyncPayloadLength: MAX_DRAFT_DOCUMENT_PAYLOAD,
      terminalErrorCodes: MAIL_DRAFT_DOCUMENT_TERMINAL_CODES,
      updateSource: (origin) => (origin === DRAFT_PAGE_WRITE ? "page" : origin === undoManager ? "undo" : "typing"),
      transport: {
        url: socketUrl.href,
        encode: (packet) => packet,
        decode: (packet) => {
          const decoded = decodeMailDraftDocumentMessage(packet, options.draft.id);
          // Only a broker cursor proves retention. A transport echo, a remote
          // update or replay-ready cannot acknowledge unrelated local input.
          // Defer until the provider has validated/applied these exact bytes.
          if (decoded?.type === "syncPush" && decoded.payload.generation === generation)
            acknowledgeLogState(
              decoded.payload.updates
                .filter((update) => update.cursor && (update.generation ?? decoded.payload.generation) === generation)
                .map((update) => encoding.fromBase64(update.payload)),
            );
          return decoded;
        },
        closeError: (code, reason) =>
          [1008, 1009, 4401, 4403].includes(code) ? { code: "ACCESS_DENIED", message: reason || t().permission } : null,
      },
      reconnectDelayMs: (attempt) => Math.min(1_000 * 2 ** Math.min(attempt, 5), 30_000),
      generationMessages: { changed: t().generation, restored: t().frozen },
      onConnectionChange: (connected) => {
        state.connected = connected;
        if (!connected) state.ready = false;
        emit();
      },
      onReady: () => {
        state.ready = true;
        if (transportError && !state.terminal) {
          transportError = false;
          state.error = storageFailure !== null;
          state.message = storageFailure ? t().storageFailed : state.dirty ? t().pending : t().saved;
        }
        if (!state.dirty && !state.error) state.message = t().saved;
        emit();
      },
      onUnsentChange: () => {
        emit();
      },
      onRetainedColumn: () => {
        state.message = t().retainedColumn;
        emit();
      },
      onLocalUpdate: ({ state: bytes, baseCursor, pending }) => {
        originalBaseCursor = baseCursor === undefined ? (pending[0]?.baseCursor ?? originalBaseCursor) : baseCursor;
        state.dirty = true;
        state.changes++;
        state.message = t().pending;
        state.error = false;
        persistLocal(bytes, originalBaseCursor);
        emit();
      },
      onSnapshot: (snapshot) => {
        if (snapshot.generation === generation) acknowledge(snapshot.state);
      },
      onError: (error) => {
        transportError = true;
        state.error = true;
        state.message = error.code === "SYNC_TIMEOUT" ? t().syncTimeout : error.message;
        emit();
      },
      onFatal: fatal,
      onHistoryIncomplete: () => fatal({ code: "HISTORY_INCOMPLETE", message: t().generation }),
    });
    cleanupProvider = provider;
    const trackStructure = (applied: Promise<void>) => {
      structuralPending++;
      emit();
      const settled = () => {
        structuralPending--;
        emit();
      };
      void applied.then(settled, settled);
    };
    const publicProvider: SharedTextProvider = {
      ...provider,
      beginAction: (actionId) => {
        const pending = provider.beginAction(actionId);
        trackStructure(pending.applied);
        return pending;
      },
      setInverseHandler: (handler: (request: SharedTextInverseRequest) => Promise<void>) =>
        provider.setInverseHandler((request) => {
          trackStructure(request.applied);
          return handler(request);
        }),
    };
    let providerClosed = false;
    const storeAborted = () => {
      if (disposed) return;
      storageFailure = new Error(t().storageFailed);
      state.locallySaved = false;
      provider.dispose();
      providerClosed = true;
      state.terminal = true;
      state.ready = false;
      state.connected = false;
      state.error = true;
      state.message = t().storageFailed;
      emit();
    };
    offline?.signal.addEventListener("abort", storeAborted, { once: true });
    /** Keeps input the document cannot take as a proposal, on the screen and on this device. */
    const refuse = (next: DraftEditableContent) => {
      state.rejectedEdit = structuredClone(next);
      if (remembering && proposalStorage && proposalKey) {
        try {
          proposalStorage.setItem(proposalKey, JSON.stringify(next));
        } catch {
          /* beforeunload and flushLocal retain the unsaved proposal guard. */
        }
      }
      emit();
    };
    const write = (next: DraftEditableContent) => {
      if (JSON.stringify(next) === JSON.stringify(projection)) {
        return;
      }
      // Read once; transactions synchronously project composer signals and must not overwrite the submitted body.
      const before = projection;
      draftEditableContentInputSchema.parse(next);
      let bodyChanges: ReturnType<typeof compileDraftTextChanges>;
      try {
        // Compile before changing ANY header or body field. Failure leaves the proposal available in the composer.
        bodyChanges = compileDraftTextChanges(before.body, next.body);
      } catch {
        refuse(next);
        throw new Error(t().bodyEditFailed);
      }
      doc.transact(() => {
        writeLocalDraftHeaders(doc, before, next);
        applyDraftTextChanges(doc.getText(DRAFT_BODY), bodyChanges);
      }, DRAFT_PAGE_WRITE);
    };
    const edit = (next: DraftEditableContent) => {
      if (!disposed && !state.terminal) write(next);
    };
    const discardRejectedEdit = () => {
      try {
        if (proposalStorage && proposalKey) proposalStorage.removeItem(proposalKey);
      } catch {
        // Discard still clears this tab after another account invalidated its storage handle.
        storageFailure = new Error(t().storageFailed);
        state.error = true;
        state.message = t().storageFailed;
      }
      state.rejectedEdit = null;
      if (
        !state.terminal &&
        !storageFailure &&
        !metadataFailure &&
        !transportError &&
        (!state.error || state.message === t().bodyEditFailed)
      ) {
        state.error = false;
        state.message = state.dirty ? t().pending : t().saved;
      }
      emit();
    };
    const awaitSynchronized = async () => {
      if (state.terminal) throw new Error(state.message || t().syncFirst);
      const synchronized = () => state.connected && state.ready && !tableHolds && provider.canStructure();
      if (synchronized()) return;
      await new Promise<void>((resolve, reject) => {
        const stop = () => {
          clearTimeout(timer);
          waiters.delete(check);
          options.signal.removeEventListener("abort", check);
        };
        const timer = setTimeout(() => {
          stop();
          transportError = true;
          reject(new Error(t().syncTimeout));
        }, SHARED_TEXT_ACK_TIMEOUT_MS);
        const check = () => {
          if (disposed || options.signal.aborted || state.terminal) {
            stop();
            reject(new Error(state.message || t().syncFirst));
          } else if (synchronized()) {
            stop();
            resolve();
          }
        };
        waiters.add(check);
        options.signal.addEventListener("abort", check, { once: true });
        check();
      });
    };
    const runSave = async () => {
      state.saving = true;
      emit();
      try {
        if (state.rejectedEdit) throw new Error(t().bodyEditFailed);
        await awaitSynchronized();
        const submitted = Y.encodeStateAsUpdate(doc);
        const saved = durableSchema.parse(await request("/snapshot", { generation }));
        if (saved.generation !== generation) throw new Error(t().generation);
        Y.applyUpdate(doc, encoding.fromBase64(saved.durable.state), "remote");
        acknowledge(encoding.fromBase64(saved.durable.state));
        options.onDurable(saved.durable.content, saved.revision);
        // Typing after the request started is pending work, not a failed save.
        // Require coverage of this request's input; newer input keeps its journal.
        if (!draftSnapshotCovers(encoding.fromBase64(saved.durable.state), submitted)) throw new Error(t().pending);
        return saved;
      } catch (error) {
        fail(error);
        throw error;
      } finally {
        state.saving = false;
        emit();
      }
    };
    let savingPromise: Promise<z.infer<typeof durableSchema>> | null = null;
    const save = () => {
      if (!savingPromise)
        savingPromise = runSave().finally(() => {
          savingPromise = null;
        });
      return savingPromise;
    };
    let switchingDevice = false;
    let recovering: Promise<z.infer<typeof restSchema>> | null = null;
    const recover = () => {
      if (recovering) return recovering;
      recovering = (async () => {
        state.restFailed = false;
        if (state.rejectedEdit) throw new Error(t().bodyEditFailed);
        // Re-authorize before requesting recovery; permission failure leaves local bytes untouched.
        const current = await authorize(options.signal);
        // An open draft at this generation either still accepts this device's input,
        // or its room refused it (for example a base behind the pruned log prefix).
        // Reloading resends the same stored input, so only a recovery copy ends the refusal.
        if (!refused && current.lifecycle === "draft" && !current.frozen && current.generation === generation)
          throw new Error(t().generation);
        const sourceState = encoding.toBase64(Y.encodeStateAsUpdate(doc));
        const requestId = await draftRecoveryRequestId(identity, sourceState);
        const result = restSchema.parse(await request("/rest", { generation, clientId: requestId, state: sourceState }));
        if (result.status === "kept") {
          // The server names the draft that holds the copy; only an open one can restore it.
          state.restCopied = result.draft.state === "draft" ? "open" : "closed";
          state.recoveryDraft = result.draft.id === options.draft.id ? null : result.draft;
          state.message =
            state.restCopied === "open" ? t().restCopied : state.recoveryDraft ? t().restCopiedClosedOther : t().restCopiedClosed;
          acknowledge(encoding.fromBase64(result.durableSourceState));
        } else if (result.status === "recovered") {
          state.recoveryDraft = result.draft;
          state.message = t().restSaved;
          // Parent returns exact source_state committed alongside the recovery draft.
          acknowledge(encoding.fromBase64(result.durableSourceState));
        } else {
          state.restUnchanged = true;
          state.message = t().restUnchanged;
          acknowledge(encoding.fromBase64(result.durableSourceState));
        }
        state.error = false;
        emit();
        return result;
      })()
        .catch((error: unknown) => {
          state.restFailed = true;
          emit();
          throw error;
        })
        .finally(() => {
          recovering = null;
        });
      return recovering;
    };
    // Input typed while the draft opened joins it before the composer hears of the document for the first time: a
    // projection without that input would take it off the screen, and its caret with it. A draft that closed meanwhile
    // takes it too, so the recovery below keeps it.
    const input = options.input();
    let joined = input.current;
    try {
      joined = joinDraftContents(input.base, projection, input.current);
      write(joined);
    } catch {
      refuse(joined);
    }
    if (closed) state.message = t().frozen;
    options.onContent(projection);
    emit();
    if (!closed) provider.connect();
    else {
      options.onFrozen();
      queueMicrotask(() => void recover().catch(fail));
    }
    const onOnline = () => provider.reconnectNow();
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (state.rejectedEdit || state.structuring || (state.dirty && (!remembering || !state.locallySaved || storageFailure))) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("beforeunload", onBeforeUnload);
    return {
      doc,
      awareness,
      undoManager,
      provider: publicProvider,
      generation,
      edit,
      restoreRejectedEdit: () => {
        if (!state.rejectedEdit) return;
        if (disposed || state.terminal) throw new Error(t().generation);
        edit(state.rejectedEdit);
        discardRejectedEdit();
      },
      discardRejectedEdit,
      save,
      recover,
      postAction: async (body: unknown, signal: AbortSignal) => {
        const response = await fetch(`${path}/table-action?${accountQuery}`, {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (response.status === 401) options.onAuthenticationRequired();
        const result: unknown = await response
          .clone()
          .json()
          .catch(() => null);
        if (result && typeof result === "object" && "persisted" in result && result.persisted === false) {
          state.dirty = true;
          state.message = t().pending;
          state.error = true;
          emit();
        }
        return response;
      },
      holdTable: (holds: boolean) => {
        tableHolds = holds;
        emit();
      },
      freeze: () => {
        if (state.terminal) return;
        provider.dispose();
        providerClosed = true;
        state.terminal = true;
        state.ready = false;
        state.connected = false;
        state.message = t().frozen;
        emit();
        options.onFrozen();
        void recover().catch(fail);
      },
      content: () => readDraftDocument(doc),
      state: snapshotState,
      recipientsConfirmed: () => {
        state.recipientsChanged = false;
        emit();
      },
      refresh: async () => {
        const current = await authorize(options.signal);
        if (current.generation !== generation || current.frozen || current.lifecycle !== "draft") throw new Error(t().generation);
        Y.applyUpdate(doc, encoding.fromBase64(current.fresh.state), "remote");
        acknowledge(Y.mergeUpdates([encoding.fromBase64(current.durable.state), encoding.fromBase64(current.fresh.state)]));
        options.onDurable(current.durable.content, current.revision);
      },
      retry: async () => {
        if (state.terminal || !state.connected) {
          const current = await authorize(options.signal);
          options.signal.throwIfAborted();
          if (disposed) return;
          if (current.generation !== generation || current.frozen || current.lifecycle !== "draft") return recover();
          if (providerClosed) throw new Error(t().generation);
          if (state.terminal) {
            const result = provider.resume();
            // The room refused this input: retrying returns the same idempotent recovery copy.
            if (result === "reopen" && refused) return recover();
            if (result !== "resumed") {
              state.message = t().generation;
              state.error = true;
              emit();
              throw new Error(t().generation);
            }
            state.terminal = false;
            state.error = false;
            state.message = t().connecting;
            emit();
            return;
          }
        }
        if (remembering) persistLocal(Y.encodeStateAsUpdate(doc));
        provider.reconnectNow();
        return save();
      },
      setRemembering: async (next: boolean) => {
        if (next === remembering || switchingDevice) return;
        switchingDevice = true;
        try {
          await flushStorage();
          if (!next) {
            if (offline) await offline.forget();
            if (proposalStorage && proposalKey) proposalStorage.removeItem(proposalKey);
            proposalStorage = undefined;
            if (deviceStorage?.getItem(pendingGenerationKey) === generation) deviceStorage?.removeItem(pendingGenerationKey);
            remembering = false;
            deviceStorage?.setItem(`${storageKey}:remember`, "no");
            offline?.signal.removeEventListener("abort", storeAborted);
            offline?.close();
            offline = undefined;
            pendingLocal = null;
            pendingSnapshot = null;
            state.locallySaved = false;
          } else {
            const opened = await openAuthorizedSharedTextOffline(
              identity,
              async (signal) => {
                const current = await authorize(signal);
                if (current.generation !== generation || current.lifecycle !== "draft" || current.frozen) throw new Error(t().generation);
                return current;
              },
              options.signal,
            );
            offline = opened.session;
            offline.signal.addEventListener("abort", storeAborted, { once: true });
            remembering = true;
            openProposalStorage();
            if (state.rejectedEdit && proposalStorage && proposalKey)
              proposalStorage.setItem(proposalKey, JSON.stringify(state.rejectedEdit));
            deviceStorage?.removeItem(`${storageKey}:remember`);
            if (opened.state) {
              originalBaseCursor = opened.baseCursor;
              Y.applyUpdate(doc, opened.state, "remote");
            }
            persistLocal(Y.encodeStateAsUpdate(doc));
          }
          state.remembering = remembering;
          emit();
        } finally {
          switchingDevice = false;
        }
      },
      flushLocal: async () => {
        await flushStorage();
        return (
          !state.rejectedEdit &&
          (!state.dirty || (remembering && offline !== undefined && !offline.signal.aborted && state.locallySaved && !storageFailure))
        );
      },
      discardLocal: async () => {
        // Called only after the person confirmed discard and the server committed it.
        provider.dispose();
        providerClosed = true;
        state.terminal = true;
        await flushStorage();
        if (offline) await offline.forget();
        discardRejectedEdit();
        deviceStorage?.removeItem(pendingGenerationKey);
        pendingLocal = null;
        pendingSnapshot = null;
        state.dirty = false;
        state.changes = 0;
        emit();
      },
      dispose: () => {
        if (disposed) return;
        disposed = true;
        provider.dispose();
        for (const wake of waiters) wake();
        window.removeEventListener("online", onOnline);
        window.removeEventListener("beforeunload", onBeforeUnload);
        doc.off("update", project);
        offline?.signal.removeEventListener("abort", storeAborted);
        // Closing IDB immediately aborts queued writes. Drain full state first, even on owner cleanup.
        void flushStorage().finally(() => {
          offline?.close();
          awareness.destroy();
          undoManager.destroy();
          doc.destroy();
        });
      },
    };
  } catch (error) {
    cleanupProvider?.dispose();
    cleanupAwareness?.destroy();
    cleanupManager?.destroy();
    offline?.close();
    doc.destroy();
    throw error;
  }
}
