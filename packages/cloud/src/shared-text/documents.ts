import { ConflictError, RetentionGapError, type Topic } from "@k2b/sync";
import type { MoveFormulas } from "@k2b/ui/text-editor/model";
import * as Y from "yjs";
import type { SharedTextAdmission } from "./admission";
import { checkSharedTextBoundary, SharedTextBoundaryError } from "./boundary";
import { validateChanges } from "./changes";
import { compareStreamCursor, maxStreamCursor } from "./cursor";
import { createSharedTextEventCache } from "./event-cache";
import { applySharedTextEvent, SHARED_TEXT_NAME, sharedTextNodeId, toBase64 } from "./events";
import { type CrossedHistory, followMoves } from "./late-input";
import type { SharedTextUpdateSource } from "./source";
import {
  createStructuralIngressValidation,
  planStructuralInverse,
  prepareIngressHistory,
  prepareStructuralHistory,
  SharedTextInverseDependencyError,
  type SharedTextStructuralHistory,
} from "./structural-history";
import { TableActionRejectedError } from "./table-actions";
import { textDiffHunks } from "./text-diff";
import type {
  SharedTextActor,
  SharedTextChange,
  SharedTextContributor,
  SharedTextEditResult,
  SharedTextSnapshot,
  SharedTextStore,
  SharedTextStoredState,
  SharedTextSyncEvent,
} from "./types";

/** Text for a diffed edit, original-source changes, or an application-prepared Yjs update. */
type PlannedEdit = string | readonly SharedTextChange[] | { update: Uint8Array };

type DocumentLog = {
  checkLifecycle?(docId: string): Promise<() => Promise<void>>;
  /** Ordered custom transports may supply their own admission owner. */
  admit?: SharedTextAdmission;
  /** Omitted logs use Sync’s default message payload limit (128 KiB) for diffs and skip the event size check. */
  maxPayloadBytes?: number;
  events?(
    docId: string,
    after: string | null,
    until: string,
    signal?: AbortSignal,
  ): AsyncIterable<{ cursor: string; data: SharedTextSyncEvent }>;
  topic(): Pick<Topic<SharedTextSyncEvent>, "latestCursor" | "publish">;
  replay(config: {
    docId: string;
    after: string | null;
    until: string;
    doc: Y.Doc;
    restoreRevision?: string;
    signal?: AbortSignal;
  }): Promise<SharedTextContributor[]>;
};

/**
 * Fallback text becomes the same Yjs items in every copy: an update published
 * against one copy then applies to the next one, which a random client ID
 * would leave pending and silently drop from the saved state.
 */
const FALLBACK_CLIENT_ID = 0;

export const createDoc = (stored: SharedTextStoredState): Y.Doc => {
  const doc = new Y.Doc({ gc: true });
  try {
    if (stored.state) Y.applyUpdate(doc, stored.state, "snapshot");
    else if (stored.text) {
      const clientID = doc.clientID;
      doc.clientID = FALLBACK_CLIENT_ID;
      doc.getText(SHARED_TEXT_NAME).insert(0, stored.text);
      doc.clientID = clientID;
    }
    return doc;
  } catch (error) {
    doc.destroy();
    throw error;
  }
};

export const bindDocuments = <Saved, Context>(
  {
    topic,
    replay,
    events,
    maxPayloadBytes,
    checkLifecycle,
    admit = async (_id, signal, run) => run(signal ?? new AbortController().signal),
  }: DocumentLog,
  store: SharedTextStore<Saved, Context>,
) => {
  const historyCache = events ? createSharedTextEventCache(events, maxPayloadBytes ?? 128 * 1024) : undefined;
  let acceptedBase: { docId: string; snapshot: SharedTextStoredState } | undefined;
  let cachedTail: { docId: string; cursor: string; event: SharedTextSyncEvent } | undefined;
  const boundary = async (
    docId: string,
    target: string | null,
    revision: string,
    signal?: AbortSignal,
    observed?: { cursor: string; data: SharedTextSyncEvent },
  ) => {
    const confirm = await checkLifecycle?.(docId);
    if (!target || !events) return confirm;
    // Caches are hints: another document may replace them across an await/yield.
    // Keep this operation's chosen head local until validation has completed.
    let tail =
      observed?.cursor === target
        ? observed.data
        : cachedTail?.docId === docId && cachedTail.cursor === target
          ? cachedTail.event
          : undefined;
    if (!tail) {
      for await (const entry of historyCache!.events(docId, target, target, signal)) if (entry.cursor === target) tail = entry.data;
      if (!tail) throw new Error("Document admission head is unavailable");
    }
    cachedTail = { docId, cursor: target, event: tail };
    checkSharedTextBoundary(tail, revision);
    return confirm;
  };
  const writeUnowned = async (
    docId: string,
    options: {
      actor: SharedTextActor | null;
      context?: Context;
      signal?: AbortSignal;
      actionId?: string;
      inverseOf?: string;
      retained?: () => boolean;
      validate?: () => Promise<void>;
    },
    update: (current: {
      text: string;
      cursor: string | null;
      restoreRevision: string;
      contributors: SharedTextContributor[];
      state(): Uint8Array;
    }) => PlannedEdit | Promise<PlannedEdit>,
    maxLength?: number,
  ): Promise<SharedTextEditResult<Saved>> => {
    if (maxLength !== undefined && (!Number.isSafeInteger(maxLength) || maxLength < 0))
      throw new RangeError("maxLength must be a nonnegative safe integer");
    options = {
      ...options,
      signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000),
    };
    const requestedAt = Date.now();
    const stored = await store.load(docId, { signal: options.signal });
    if (!stored) return { status: "notFound" };
    const handle = topic();
    const target = await handle.latestCursor({ tenantId: docId });
    const doc = createDoc(stored);
    try {
      let contributors: SharedTextContributor[] = [];
      let confirm: (() => Promise<void>) | undefined;
      try {
        confirm = await boundary(docId, target, stored.restoreRevision, options.signal);
        if (target)
          contributors = await replay({
            docId,
            after: stored.cursor,
            until: target,
            doc,
            restoreRevision: stored.restoreRevision,
            signal: options.signal,
          });
      } catch (error) {
        // A cancelled request is not a sync failure: it throws like every other abort before publication.
        options.signal?.throwIfAborted();
        return { status: "syncFailed", error };
      }
      options.signal?.throwIfAborted();
      if (maxLength !== undefined && (doc.store.pendingStructs || doc.store.pendingDs))
        return { status: "syncFailed", error: new Error("Shared text has unresolved update dependencies") };
      const ytext = doc.getText(SHARED_TEXT_NAME);
      const text = ytext.toString();
      const next = await update({
        text,
        cursor: target,
        restoreRevision: stored.restoreRevision,
        contributors,
        state: () => Y.encodeStateAsUpdate(doc),
      });
      let changes: readonly SharedTextChange[] = [];
      let prepared: Uint8Array | undefined;
      if (maxLength === undefined) {
        if (typeof next === "string") {
          if (next === text) return { status: "unchanged", text };
          changes = textDiffHunks(text, next, maxPayloadBytes ?? 128 * 1024).map((diff) => ({
            from: diff.index,
            to: diff.index + diff.deleteCount,
            insert: diff.insert,
          }));
        } else if ("update" in next) prepared = next.update;
        else throw new TypeError("edit must return text or a prepared update");
      } else {
        if (typeof next === "string" || "update" in next) throw new TypeError("change must return disjoint edits");
        changes = validateChanges(text, next, maxLength);
      }
      if (!prepared && !changes.length && !options.inverseOf) return { status: "unchanged", text };
      // A request cancelled while the callback ran must not publish a write.
      options.signal?.throwIfAborted();
      const beforeEditState = Y.encodeStateVector(doc);
      const finishHistory = options.actionId ? prepareStructuralHistory(ytext, changes) : prepareIngressHistory(ytext);
      if (prepared) {
        // Application-prepared transactions preserve exact item identities and
        // may be replayed after a partial publication/persistence failure.
        Y.applyUpdate(doc, prepared, "server-edit");
      } else
        doc.transact(() => {
          for (let index = changes.length - 1; index >= 0; index--) {
            const change = changes[index]!;
            if (change.to > change.from) ytext.delete(change.from, change.to - change.from);
            if (change.insert.length) ytext.insert(change.from, change.insert);
          }
        }, "cli-edit");
      const actor = options.actor;
      const updateBytes = Y.encodeStateAsUpdate(doc, beforeEditState);
      const receipt = options.actionId ? { actionId: options.actionId, update: updateBytes } : undefined;
      const history: SharedTextStructuralHistory = finishHistory();
      if (history && options.inverseOf) {
        history.inverseOf = options.inverseOf;
        history.retained = options.retained?.() ?? false;
      }
      const event: SharedTextSyncEvent = {
        kind: "sync",
        payload: toBase64(updateBytes),
        ...(options.actionId ? { actionId: options.actionId } : {}),
        ...(history ? { history } : {}),
        restoreRevision: stored.restoreRevision,
        originNodeId: sharedTextNodeId,
        originPeerId: null,
        ...(actor ? { actor } : {}),
      };
      if (maxPayloadBytes !== undefined && new TextEncoder().encode(JSON.stringify(event)).length > maxPayloadBytes)
        throw new RangeError("The structural receipt exceeds the document log payload budget");
      await options.validate?.();
      options.signal?.throwIfAborted();
      let publishAfter = target;
      const publish = async (attempt = 1): Promise<Awaited<ReturnType<typeof handle.publish>>> => {
        try {
          return await handle.publish({ tenantId: docId, expectedAfter: publishAfter, data: event });
        } catch (error) {
          if (!(error instanceof ConflictError) || maxLength !== undefined || attempt >= 3) throw error;
          // Ordinary Yjs edits commute with concurrent input. Keep their item
          // identities, but recheck lifecycle/restore authority at the new head.
          const latest = await handle.latestCursor({ tenantId: docId });
          confirm = await boundary(docId, latest, stored.restoreRevision, options.signal);
          if (latest === publishAfter) throw error;
          publishAfter = latest;
          options.signal?.throwIfAborted();
          await new Promise<void>((resolve) => setTimeout(resolve, 25 * 2 ** (attempt - 1)));
          options.signal?.throwIfAborted();
          return publish(attempt + 1);
        }
      };
      const published = await publish();
      await confirm?.();
      let persistedDoc: Y.Doc | undefined;
      try {
        persistedDoc = createDoc(stored);
        await replay({
          docId,
          after: stored.cursor,
          until: published.cursor,
          doc: persistedDoc,
          restoreRevision: stored.restoreRevision,
          signal: options.signal,
        });
        const persistedText = persistedDoc.getText(SHARED_TEXT_NAME).toString();
        const credited = new Map(contributors.map((contributor) => [`${contributor.kind}:${contributor.id}`, contributor]));
        if (actor) credited.set(`${actor.kind}:${actor.id}`, { ...actor, lastContributedAt: new Date(requestedAt) });
        const saved = await store.save(
          docId,
          {
            state: Y.encodeStateAsUpdate(persistedDoc),
            text: persistedText,
            cursor: published.cursor,
            restoreRevision: stored.restoreRevision,
            requestedAt,
            actor,
            contributors: [...credited.values()],
          },
          options.context,
        );
        return { status: "edited", text: persistedText, cursor: published.cursor, saved, ...(receipt ? { receipt } : {}) };
      } catch (error) {
        return { status: "persistFailed", cursor: published.cursor, error, ...(receipt ? { receipt } : {}) };
      } finally {
        persistedDoc?.destroy();
      }
    } finally {
      doc.destroy();
    }
  };
  const write: typeof writeUnowned = (docId, options, update, maxLength) =>
    admit(docId, options.signal, (signal) => writeUnowned(docId, { ...options, signal }, update, maxLength));
  return {
    /** A retained cursor is authority only after document, actor and lineage checks. */
    async inverse(
      docId: string,
      options: {
        actor: SharedTextActor;
        context?: Context;
        signal?: AbortSignal;
        actionId: string;
        receiptCursor: string;
        restoreRevision: string;
        maxLength: number;
        validate?: () => Promise<void>;
        /** The same function as for `planTableAction`, for documents whose tables calculate. */
        moveFormulas?: MoveFormulas;
      },
    ): Promise<SharedTextEditResult<Saved>> {
      if (!events) throw new Error("This document log cannot read structural receipts");
      let retained = false;
      return write(
        docId,
        { ...options, inverseOf: options.receiptCursor, retained: () => retained },
        async (current) => {
          let receipt: SharedTextSyncEvent | undefined;
          // Exact cursor lookup, independent of snapshot progress. A missing or
          // expired event fails visibly; snapshots do not pin receipt history.
          try {
            for await (const event of events(docId, options.receiptCursor, options.receiptCursor, options.signal)) receipt = event.data;
          } catch {
            throw new TableActionRejectedError();
          }
          if (
            !receipt?.history ||
            !receipt.actionId ||
            receipt.actor?.kind !== options.actor.kind ||
            receipt.actor.id !== options.actor.id ||
            receipt.restoreRevision !== options.restoreRevision ||
            current.restoreRevision !== options.restoreRevision
          )
            throw new TableActionRejectedError();
          const alignmentColumns = receipt.history.alignmentColumns;
          if (alignmentColumns?.length && current.cursor && current.cursor !== options.receiptCursor) {
            try {
              for await (const later of events(docId, options.receiptCursor, current.cursor, options.signal)) {
                const actor = later.data.actor;
                const other = !actor || actor.kind !== options.actor.kind || actor.id !== options.actor.id;
                if (other && later.data.history?.alignmentColumns?.some((column) => alignmentColumns.includes(column)))
                  throw new SharedTextInverseDependencyError("alignment");
              }
            } catch (error) {
              if (error instanceof SharedTextInverseDependencyError) throw error;
              options.signal?.throwIfAborted();
              throw new TableActionRejectedError();
            }
          }
          const copy = new Y.Doc();
          try {
            Y.applyUpdate(copy, current.state());
            const planned = planStructuralInverse(copy.getText(SHARED_TEXT_NAME), receipt.history, options.moveFormulas);
            retained = planned.retained;
            return planned.changes;
          } finally {
            copy.destroy();
          }
        },
        options.maxLength,
      );
    },
    /** Validate before retained publication; rejected bytes remain client-owned. */
    async accept(
      docId: string,
      options: {
        /** Authorized join/resync state, or a lazy in-memory base read after admission; never a store load. */
        snapshot: SharedTextStoredState | null | (() => SharedTextStoredState | null);
        actor: SharedTextActor;
        update: Uint8Array;
        baseCursor: string | null;
        restoreRevision: string;
        originNodeId: string;
        originPeerId: string | null;
        source?: SharedTextUpdateSource;
        signal?: AbortSignal;
        validate?: () => Promise<boolean>;
        /** Application-owned limit on the merged canonical UTF-16 text. */
        maxLength?: number;
        /** Validate application-owned fields in the fully merged encoded state. */
        validateState?: (state: Uint8Array) => boolean | Promise<boolean>;
        /** Advance a transport-owned accepted base without waiting for live fan-out. */
        applied?: (snapshot: SharedTextStoredState, previousCursor: string | null, update: Uint8Array) => void;
        /** Server-observed broker head; a newer head still requires an exact retained lookup. */
        observedHead?: { cursor: string; data: SharedTextSyncEvent };
      },
    ): Promise<
      { status: "accepted"; cursor: string } | { status: "recoveryRequired" | "notFound" | "frozen" | "closed"; reason?: "dependencies" }
    > {
      return admit(docId, options.signal, async (signal) => {
        const caller = options.signal;
        options = { ...options, signal };
        if (options.maxLength !== undefined && (!Number.isSafeInteger(options.maxLength) || options.maxLength < 0))
          throw new RangeError("maxLength must be a nonnegative safe integer");
        Y.decodeUpdate(options.update);
        if (!events) throw new Error("This document log cannot validate ingress");
        const joined = typeof options.snapshot === "function" ? options.snapshot() : options.snapshot;
        if (!joined) return { status: "notFound" };
        const cached = acceptedBase?.docId === docId ? acceptedBase.snapshot : undefined;
        const stored =
          cached &&
          cached.restoreRevision === joined.restoreRevision &&
          cached.cursor &&
          (!joined.cursor || compareStreamCursor(cached.cursor, joined.cursor) >= 0)
            ? cached
            : joined;
        if (stored.restoreRevision !== options.restoreRevision) return { status: "recoveryRequired" };
        const handle = topic();
        const target = await handle.latestCursor({ tenantId: docId });
        // Idle notes use a shared-topic watermark, which may be ahead of their
        // own last retained event (or have no retained event at all). CAS still
        // targets the tenant head; browser coverage belongs to the snapshot too.
        const covered = maxStreamCursor(stored.cursor, target);
        if (options.baseCursor) {
          try {
            if (!covered || compareStreamCursor(options.baseCursor, covered) > 0) return { status: "recoveryRequired" };
          } catch {
            return { status: "recoveryRequired" };
          }
        }
        if (!target && stored.cursor !== options.baseCursor) return { status: "recoveryRequired" };
        const doc = createDoc(stored);
        try {
          const confirm = await boundary(docId, target, stored.restoreRevision, options.signal, options.observedHead);
          if (target && (!stored.cursor || compareStreamCursor(stored.cursor, target) < 0))
            for await (const event of historyCache!.events(docId, stored.cursor, target, options.signal))
              applySharedTextEvent(doc, event, docId, stored.restoreRevision);
          const validation = createStructuralIngressValidation(doc, options.update);
          const crossed: CrossedHistory[] = [];
          let fits = true;
          try {
            if (target && (!options.baseCursor || compareStreamCursor(options.baseCursor, target) < 0)) {
              try {
                for await (const event of historyCache!.events(docId, options.baseCursor, target, options.signal)) {
                  options.signal?.throwIfAborted();
                  if (event.data.restoreRevision !== undefined && event.data.restoreRevision !== options.restoreRevision) continue;
                  // An unreferenced send marker has no domain or text effect.
                  // It must not make an otherwise valid pending edit unrecoverable.
                  if (event.data.kind === "freeze") continue;
                  // Old/unclassified retained events cannot prove that an edit's
                  // original table/row targets survived. Do not guess at ingress.
                  const history = event.data.history;
                  if (!history) return { status: "recoveryRequired" };
                  let inverseSource: SharedTextStructuralHistory | undefined;
                  if (history.inverseOf && history.patches.some((patch) => patch.inserted.length > 0)) {
                    // A pure removal can be recreated by a LATER inverse receipt.
                    // Its old IDs must not be acknowledged as a removal of the
                    // new target. Exact retained lookup keeps this proof bounded.
                    for await (const original of historyCache!.events(docId, history.inverseOf, history.inverseOf, options.signal)) {
                      if (original.data.restoreRevision === options.restoreRevision) inverseSource = original.data.history;
                    }
                  }
                  if (history.patches.length || history.ingressBarrier) crossed.push({ history, inverseSource });
                  fits = fits && validation.check(history, inverseSource);
                }
              } catch {
                options.signal?.throwIfAborted();
                return { status: "recoveryRequired" };
              }
            }
          } finally {
            validation.dispose();
          }
          // A retained echo confirms input, not a promise that missing causal
          // predecessors might arrive later. Never strand confirmed bytes behind
          // a predecessor which was rejected for requiring recovery.
          // A row or column moved meanwhile: the input goes to where its cell stands now, in the same step. Input that fits
          // can still stand beside characters that were gone before the move, or change an address in a formula that stayed.
          const moved = !fits || crossed.some(({ history }) => history.patches.some((patch) => patch.inserted));
          const followed = moved ? followMoves(doc, options.update, crossed) : null;
          if (!fits && !followed) return { status: "recoveryRequired" };
          const update = followed?.update ?? options.update;
          const finishHistory = prepareIngressHistory(doc.getText(SHARED_TEXT_NAME));
          Y.applyUpdate(doc, update, "ingress-probe");
          if (doc.store.pendingStructs || doc.store.pendingDs) return { status: "recoveryRequired", reason: "dependencies" };
          if (options.maxLength !== undefined && doc.getText(SHARED_TEXT_NAME).length > options.maxLength)
            return { status: "recoveryRequired" };
          const encoded = options.validateState ? Y.encodeStateAsUpdate(doc) : undefined;
          if (encoded && options.validateState && !(await options.validateState(encoded))) return { status: "recoveryRequired" };
          options.signal?.throwIfAborted();
          if (options.validate && !(await options.validate())) return { status: "recoveryRequired" };
          options.signal?.throwIfAborted();
          const event: SharedTextSyncEvent = {
            kind: "sync",
            payload: toBase64(update),
            history: followed?.history ?? finishHistory(),
            actor: options.actor,
            restoreRevision: options.restoreRevision,
            originNodeId: options.originNodeId,
            originPeerId: options.originPeerId,
            ...(options.source ? { source: options.source } : {}),
          };
          // Led input is there twice, and its receipt as well. What is too large for the log needs the person, as a deleted cell does.
          if (followed && maxPayloadBytes !== undefined && new TextEncoder().encode(JSON.stringify(event)).length > maxPayloadBytes)
            return { status: "recoveryRequired" };
          let published = await handle.publish({ tenantId: docId, expectedAfter: target, data: event });
          await confirm?.();
          historyCache!.remember(docId, target, { cursor: published.cursor, data: event });
          if (update !== options.update) {
            // The sender knows its input by the exact bytes. They bring nothing new any more, so a retry is safe as well.
            const echo = { ...event, payload: toBase64(options.update), history: { patches: [], tables: [] } };
            const after = published.cursor;
            published = await handle.publish({ tenantId: docId, expectedAfter: after, data: echo });
            historyCache!.remember(docId, after, { cursor: published.cursor, data: echo });
          }
          const snapshot = {
            state: encoded ?? Y.encodeStateAsUpdate(doc),
            text: doc.getText(SHARED_TEXT_NAME).toString(),
            cursor: published.cursor,
            restoreRevision: stored.restoreRevision,
          };
          acceptedBase = { docId, snapshot };
          if (!caller?.aborted) options.applied?.(snapshot, target, update);
          return { status: "accepted", cursor: published.cursor };
        } catch (error) {
          if (error instanceof ConflictError) {
            try {
              await boundary(docId, await handle.latestCursor({ tenantId: docId }), stored.restoreRevision, options.signal);
            } catch (boundaryError) {
              error = boundaryError;
            }
          }
          if (error instanceof SharedTextBoundaryError)
            return {
              status: error.code === "DOCUMENT_FROZEN" ? "frozen" : error.code === "DOCUMENT_CLOSED" ? "closed" : "recoveryRequired",
            };
          if (error instanceof RetentionGapError) return { status: "recoveryRequired" };
          throw error;
        } finally {
          doc.destroy();
        }
      });
    },
    /**
     * Capture an exact ordered boundary. The application commits this cursor,
     * full state and generation with its send transaction; an unreferenced
     * marker has no domain effect. Later updates are outside the captured state.
     */
    async freeze(
      docId: string,
      options: {
        actor: SharedTextActor;
        restoreRevision: string;
        signal?: AbortSignal;
        validate: (state: Uint8Array) => Promise<void>;
      },
    ): Promise<{ state: Uint8Array; text: string; cursor: string; restoreRevision: string } | null> {
      return admit(docId, options.signal, async (signal) => {
        options = { ...options, signal };
        options.signal?.throwIfAborted();
        const stored = await store.load(docId, { signal: options.signal });
        if (!stored) return null;
        if (stored.restoreRevision !== options.restoreRevision) throw new Error("Document generation changed before freeze");
        const handle = topic();
        const target = await handle.latestCursor({ tenantId: docId });
        const doc = createDoc(stored);
        try {
          const confirm = await boundary(docId, target, stored.restoreRevision, options.signal);
          if (target)
            await replay({
              docId,
              after: stored.cursor,
              until: target,
              doc,
              restoreRevision: stored.restoreRevision,
              signal: options.signal,
            });
          if (doc.store.pendingStructs || doc.store.pendingDs) throw new Error("Document has unresolved dependencies before freeze");
          const state = Y.encodeStateAsUpdate(doc);
          // Give validation a copy: it cannot alter the state returned for sending.
          await options.validate(state.slice());
          options.signal?.throwIfAborted();
          const published = await handle.publish({
            tenantId: docId,
            expectedAfter: target,
            data: {
              kind: "freeze",
              payload: "",
              restoreRevision: stored.restoreRevision,
              actor: options.actor,
              originNodeId: sharedTextNodeId,
              originPeerId: null,
            },
          });
          await confirm?.();
          return {
            state,
            text: doc.getText(SHARED_TEXT_NAME).toString(),
            cursor: published.cursor,
            restoreRevision: stored.restoreRevision,
          };
        } finally {
          doc.destroy();
        }
      });
    },
    async read(docId: string, options: { signal?: AbortSignal } = {}): Promise<SharedTextSnapshot | null> {
      const stored = await store.load(docId, options);
      if (!stored) return null;
      const latest = await topic().latestCursor({ tenantId: docId });
      if (!latest || (stored.cursor && compareStreamCursor(latest, stored.cursor) <= 0))
        return { state: stored.state, text: stored.text, cursor: stored.cursor, restoreRevision: stored.restoreRevision };
      const doc = createDoc(stored);
      try {
        await replay({ docId, after: stored.cursor, until: latest, doc, restoreRevision: stored.restoreRevision, signal: options.signal });
        return {
          state: Y.encodeStateAsUpdate(doc),
          text: doc.getText(SHARED_TEXT_NAME).toString(),
          cursor: latest,
          restoreRevision: stored.restoreRevision,
        };
      } finally {
        doc.destroy();
      }
    },
    edit(
      docId: string,
      options: { actor: SharedTextActor | null; context?: Context; signal?: AbortSignal },
      update: (current: {
        text: string;
        contributors: SharedTextContributor[];
        state(): Uint8Array;
      }) => string | { update: Uint8Array } | Promise<string | { update: Uint8Array }>,
    ): Promise<SharedTextEditResult<Saved>> {
      return write(docId, options, update);
    },
    /** Disjoint original-source changes, accepted only while the captured tenant head is unchanged. */
    async change(
      docId: string,
      options: { actor: SharedTextActor | null; context?: Context; signal?: AbortSignal; maxLength: number; actionId?: string },
      update: (current: {
        text: string;
        restoreRevision: string;
        contributors: SharedTextContributor[];
        state(): Uint8Array;
      }) => readonly SharedTextChange[] | Promise<readonly SharedTextChange[]>,
    ): Promise<SharedTextEditResult<Saved>> {
      if (!Number.isSafeInteger(options.maxLength) || options.maxLength < 0)
        throw new RangeError("maxLength must be a nonnegative safe integer");
      return write(docId, options, update, options.maxLength);
    },
  };
};
