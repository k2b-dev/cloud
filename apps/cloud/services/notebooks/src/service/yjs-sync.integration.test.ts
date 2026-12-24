import { expect, spyOn } from "bun:test";
import { bindProcessSync, unbindProcessSync } from "@k2b/cloud";
import { createSync, RetentionGapError } from "@k2b/sync";
import * as Y from "yjs";
import { connectTestNats, testFor, testSyncNamespace } from "../../../../../../scripts/fixtures/test-infra";
import { createYjsTopic, MalformedSyncEventError, NODE_ID, replayYjsTopicToCursor, toBase64 } from "./yjs-sync";

testFor("nats")(
  "Yjs replay uses a finite head, rejects retention gaps and preserves subsequent edits",
  async () => {
    const connection = await connectTestNats();
    const namespace = testSyncNamespace("notebooks-yjs");
    const sync = createSync({ connection, namespace, application: "notebooks", defaults: { replicas: 1 } });
    bindProcessSync(sync);
    const noteId = crypto.randomUUID();
    const source = new Y.Doc();
    const replayed = new Y.Doc();
    try {
      const topic = createYjsTopic();
      await sync.ready();
      const actor = { kind: "user" as const, id: crypto.randomUUID() };
      source.getText("codemirror").insert(0, "first");
      const first = await topic.publish({
        tenantId: noteId,
        data: { kind: "sync", payload: toBase64(Y.encodeStateAsUpdate(source)), originNodeId: NODE_ID, originPeerId: null, actor },
      });
      const state = Y.encodeStateVector(source);
      source.getText("codemirror").insert(5, " second");
      const second = await topic.publish({
        tenantId: noteId,
        data: { kind: "sync", payload: toBase64(Y.encodeStateAsUpdate(source, state)), originNodeId: NODE_ID, originPeerId: null, actor },
      });
      await replayYjsTopicToCursor({ noteId, after: null, targetCursor: first.cursor, doc: replayed });
      expect(replayed.getText("codemirror").toString()).toBe("first");
      await replayYjsTopicToCursor({ noteId, after: first.cursor, targetCursor: second.cursor, doc: replayed });
      expect(replayed.getText("codemirror").toString()).toBe("first second");
      const credited = new Y.Doc();
      try {
        const contributors = await replayYjsTopicToCursor({ noteId, after: null, targetCursor: second.cursor, doc: credited });
        expect(contributors).toEqual([{ ...actor, lastContributedAt: expect.any(Date) }]);
        const events = await Array.fromAsync(topic.replay({ tenantId: noteId, after: topic.cursorAt(0), until: second.cursor }));
        expect(contributors[0]?.lastContributedAt).toEqual(events.at(-1)?.publishedAt);
        expect(await replayYjsTopicToCursor({ noteId, after: second.cursor, targetCursor: second.cursor, doc: credited })).toEqual([]);
      } finally {
        credited.destroy();
      }
      expect(topic.cursorSequence(second.cursor)).toBe(second.streamSequence);

      // Evict the log's front (the first update) only in this test namespace: a
      // document without a covering DB snapshot must fail instead of reconstructing a suffix.
      const { jetstreamManager } = await import("@nats-io/jetstream");
      const manager = await jetstreamManager(connection);
      const streams = await Array.fromAsync(manager.streams.list());
      const stream = streams.find(
        (entry) =>
          entry.config.metadata?.["sync.namespace"] === namespace &&
          entry.config.metadata?.["sync.id"] === "cloud:notebooks:yjs" &&
          entry.config.subjects.some((subject) => subject.endsWith(".event")),
      );
      expect(stream).toBeDefined();
      if (!stream) throw new Error("Test topic stream missing");
      await manager.streams.purge(stream.config.name, { seq: second.streamSequence });
      const incomplete = new Y.Doc();
      try {
        await expect(replayYjsTopicToCursor({ noteId, after: null, targetCursor: second.cursor, doc: incomplete })).rejects.toBeInstanceOf(
          RetentionGapError,
        );
      } finally {
        incomplete.destroy();
      }

      // Exercise the real durable snapshot worker against the retained gap. Only
      // the database seam is stubbed, so no application note is created or changed.
      const notes = await import("./notes");
      const { SNAPSHOT_JOB_CONFIG, yjsSnapshotWorker } = await import("./yjs-snapshot-worker");
      const readState = spyOn(notes, "getAnchoredYjsState").mockResolvedValue({
        yjsState: null,
        // Anchored before any update: covers nothing of the log.
        streamCursor: topic.cursorAt(0),
        restoreRevision: "0",
        contentMd: null,
        historyIncomplete: false,
      });
      const save = spyOn(notes, "save").mockResolvedValue({ ok: true, data: { versionId: null } });
      const adopt = spyOn(notes, "adoptSnapshotAtHead").mockResolvedValue({ cursor: second.cursor });
      try {
        await yjsSnapshotWorker.start();
        await yjsSnapshotWorker.queueSnapshotSave({ noteId, targetCursor: second.cursor, reason: "unload" });
        // One handler slot rotates across eight partition consumers while idle (1.5 s polls each).
        const deadline = Date.now() + 25_000;
        while (readState.mock.calls.length === 0 && Date.now() < deadline) await Bun.sleep(10);
        expect(readState).toHaveBeenCalled();
        await yjsSnapshotWorker.stop();
        expect(save).not.toHaveBeenCalled();
        // The gap is terminal: the stored snapshot is re-anchored once and the
        // job is dead-lettered as the durable record, on the first attempt.
        expect(adopt).toHaveBeenCalledTimes(1);
        expect(adopt.mock.calls[0]?.[0]).toMatchObject({ noteId, cause: expect.any(RetentionGapError) });
        const failures = await sync.job(SNAPSHOT_JOB_CONFIG).deadLetters.list();
        expect(failures).toHaveLength(1);
        expect(failures[0]?.reason).toContain("Document history is incomplete");
        // Replay can race a committed pruning proof. Reload coverage before
        // recovery mutates history; the initial snapshot cannot prove it stayed current.
        expect(readState).toHaveBeenCalledTimes(2);
        // Distinct target cursors stay separately queued. The failed target can
        // be submitted again after its prior coalescing claim was released.
        await yjsSnapshotWorker.queueSnapshotSave({ noteId, targetCursor: second.cursor, reason: "unload" });
        await yjsSnapshotWorker.queueSnapshotSave({ noteId, targetCursor: first.cursor, reason: "unload" });
        const pending = (await Array.fromAsync(manager.streams.list())).filter(
          (entry) =>
            entry.config.metadata?.["sync.namespace"] === namespace &&
            entry.config.metadata?.["sync.id"] === "notebooks.yjs.snapshot.ordered" &&
            entry.state.messages === 2,
        );
        expect(pending.length).toBeGreaterThan(0);

        // A retained event that is not a Yjs update can never be replayed: the
        // stored snapshot is re-anchored at the head (so the reconciler stops
        // re-queueing the note) and the job dead-letters on the first attempt.
        const poisonedId = crypto.randomUUID();
        adopt.mockClear();
        // The poisoned note was anchored just before its only update.
        const beforePoison = await createYjsTopic().head();
        readState.mockImplementation(async ({ noteId: id }) => ({
          yjsState: null,
          streamCursor: id === poisonedId ? beforePoison : topic.cursorAt(0),
          restoreRevision: "0",
          contentMd: null,
          historyIncomplete: false,
        }));
        await createYjsTopic().publish({
          tenantId: poisonedId,
          data: { kind: "sync", payload: toBase64(new Uint8Array([255, 255, 255, 255])), originNodeId: NODE_ID, originPeerId: null },
        });
        readState.mockClear();
        await yjsSnapshotWorker.start();
        await yjsSnapshotWorker.queueSnapshotSave({
          noteId: poisonedId,
          targetCursor: await createYjsTopic().head(),
          reason: "unload",
        });
        const poisonDeadline = Date.now() + 25_000;
        // Observe the handler, then drain its settlement before reading the DLQ.
        // Repeated DLQ scans would create a new ordered consumer on every poll.
        while (!adopt.mock.calls.some(([input]) => input.noteId === poisonedId) && Date.now() < poisonDeadline) {
          await Bun.sleep(25);
        }
        await yjsSnapshotWorker.stop();
        const poisoned = (await sync.job(SNAPSHOT_JOB_CONFIG).deadLetters.list()).filter((letter) =>
          letter.data.key.startsWith(`${poisonedId}:`),
        );
        expect(poisoned).toHaveLength(1);
        expect(poisoned[0]).toMatchObject({ attempts: 1, reason: expect.stringContaining("Retained event cannot be applied") });
        // The two re-submitted jobs of the first note may run in the same window; judge the poisoned note alone.
        expect(readState.mock.calls.filter(([input]) => input.noteId === poisonedId)).toHaveLength(1);
        expect(save).not.toHaveBeenCalled();
        expect(adopt.mock.calls.filter(([input]) => input.noteId === poisonedId)).toEqual([
          [{ noteId: poisonedId, cause: expect.any(MalformedSyncEventError), signal: expect.any(AbortSignal) }],
        ]);
      } finally {
        await yjsSnapshotWorker.stop();
        readState.mockRestore();
        save.mockRestore();
        adopt.mockRestore();
      }
      // A fully saved idle document remains joinable after every retained update
      // expires. Its saved watermark still covers that history; zero does not.
      const saved = await topic.head();
      await manager.streams.purge(stream.config.name);
      expect(await topic.latestCursor({ tenantId: noteId })).toBeNull();
      const idleAbort = new AbortController();
      const idleSubscription = topic
        .hub({ tenantId: noteId })
        .subscribe({ after: saved, signal: idleAbort.signal })
        [Symbol.asyncIterator]();
      const nextLive = idleSubscription.next();
      const third = await topic.publish({
        tenantId: noteId,
        data: { kind: "sync", payload: toBase64(Y.encodeStateAsUpdate(source)), originNodeId: NODE_ID, originPeerId: null },
      });
      expect((await nextLive).value?.cursor).toBe(third.cursor);
      idleAbort.abort();
      await idleSubscription.return?.();
    } finally {
      source.destroy();
      replayed.destroy();
      await sync.drain();
      unbindProcessSync();
      const { jetstreamManager } = await import("@nats-io/jetstream");
      const manager = await jetstreamManager(connection);
      for await (const stream of manager.streams.list()) {
        if (stream.config.metadata?.["sync.namespace"] === namespace) await manager.streams.delete(stream.config.name);
      }
      await connection.drain();
    }
  },
  90_000,
);
