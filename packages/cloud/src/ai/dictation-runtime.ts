import type { SQL } from "bun";
import { lazySync } from "../_internal/process-sync";
import { sql } from "../runtime/clients";
import { logger, trace } from "../services/logging";
import { databaseFailure, errorText } from "../services/logging/database-error";
import { startRuntimeInterval, superviseRuntimeTask } from "../services/runtime-lifecycle";
import { loadCurrentUser } from "../services/session/user";
import { chatAccess, chatLevelReaches } from "./agents/chat-access";
import { aiModelAccess } from "./model-access";
import { authorityFor } from "./projects-authorization";
import { AiTranscriptionError, describeTranscriptionFailure, type RunAiTranscriptionInput, runAiTranscription } from "./transcription";

const log = logger("ai:dictations");
const queue = lazySync((sync) =>
  sync.queue<{ id: string }>({ id: "cloud-ai-dictations", owner: "cloud", delivery: { ackWaitMs: 45_000, maxAttempts: 50 } }),
);
export const enqueueAiDictation = async (shortId: string): Promise<void> => {
  const [task] = await sql<
    { id: string }[]
  >`SELECT id FROM ai.dictations WHERE short_id = ${shortId} AND status = 'queued' AND disposition = 'pending'`;
  if (task) await queue().send({ data: { id: task.id }, orderingKey: task.id });
};
const MAX_ATTEMPTS = 3; // Same automatic attempt budget as workflow inference.
const LEASE_MS = 45_000;

type ClaimedDictation = {
  id: string;
  conversation_id: string;
  user_id: string;
  source_path: string;
  source_bytes: Uint8Array;
  language: string | null;
  model_profile_id: string;
  attempts: number;
};

/**
 * Whether the person who spoke may still write in the chat, so that a text from their recording may appear there. They
 * recorded it themselves. The worker is not the person, so in a private chat of theirs it gets less, and only for that
 * reason.
 */
const speakerMayWrite = async (db: SQL, { conversation_id, user_id }: ClaimedDictation): Promise<boolean> => {
  const user = await loadCurrentUser({ userId: user_id }, db);
  if (!user) return false;
  const [chat] = await db`SELECT 1 FROM ai.conversations WHERE id = ${conversation_id} AND archived_at IS NULL`;
  if (!chat) return false;
  const speaker = authorityFor({ actor: { kind: "user", user }, accessSubject: { type: "user", userId: user_id } });
  const { level, reason } = await chatAccess(speaker, conversation_id, { db });
  return chatLevelReaches(level, "use") || reason === "only_in_person";
};
const assertSpeakerMayWrite = async (db: SQL, task: ClaimedDictation): Promise<void> => {
  if (!(await speakerMayWrite(db, task)))
    throw new AiTranscriptionError("transcription_chat_unavailable", "The person who spoke cannot write in this chat any more.");
};

/** Nessi 0.12 exposes normalized messages, not typed HTTP errors. Fail closed for unknown errors. */
export const isRetryableDictationError = (error: unknown): boolean => {
  if (error instanceof AiTranscriptionError) return error.retryable;
  if (!(error instanceof Error)) return false;
  return (
    /^(openai|openai-compatible) (408|409|425|429|5\d\d): /.test(error.message) ||
    /^(openai|openai-compatible) connection failed: /.test(error.message)
  );
};

export const processAiDictation = async (
  id: string,
  signal: AbortSignal,
  run: (input: RunAiTranscriptionInput) => Promise<{ text: string; modelId: string }> = runAiTranscription,
): Promise<void> => {
  const token = crypto.randomUUID();
  const [task] = await sql<ClaimedDictation[]>`
    UPDATE ai.dictations SET status = 'running', lease_token = ${token}, lease_until = now() + ${LEASE_MS} * interval '1 millisecond', attempts = attempts + 1, updated_at = now()
    WHERE id = ${id} AND disposition = 'pending' AND source_bytes IS NOT NULL AND attempts < ${MAX_ATTEMPTS}
      AND ((status = 'queued' AND next_attempt_at <= now()) OR (status = 'running' AND lease_until < now()))
    RETURNING id, conversation_id, user_id, source_path, source_bytes, language, model_profile_id, attempts
  `;
  if (!task) return;
  const span = await trace.start({
    name: "ai.dictation",
    source: "ai:dictations",
    category: "ai",
    attributes: { dictationId: id, conversationId: task.conversation_id, modelId: task.model_profile_id, attempt: task.attempts },
  });
  let failure: AiTranscriptionError | undefined;
  const canceled = new AbortController();
  const combined = AbortSignal.any([signal, canceled.signal]);
  let checking = false;
  const heartbeat = async () => {
    if (checking) return;
    checking = true;
    try {
      const [row] = await sql`UPDATE ai.dictations SET lease_until = now() + ${LEASE_MS} * interval '1 millisecond'
        WHERE id = ${id} AND lease_token = ${token} AND status = 'running' AND disposition = 'pending' RETURNING id`;
      if (!row || !(await speakerMayWrite(sql, task))) canceled.abort();
    } catch {
      canceled.abort();
    } finally {
      checking = false;
    }
  };
  // runtime-timer: lease heartbeat of work already in flight; quiesce drains that work, so the lease must keep running.
  const timer = setInterval(() => void heartbeat(), 3_000);
  try {
    await assertSpeakerMayWrite(sql, task);
    await aiModelAccess.assertAllowed(task.model_profile_id, { type: "user", userId: task.user_id });
    const result = await run({
      task: "dictation",
      traceParent: span,
      file: new Blob([new Uint8Array(task.source_bytes)]),
      filename: task.source_path,
      model: { id: task.model_profile_id },
      language: task.language ?? undefined,
      signal: combined,
      attribution: { userId: task.user_id, conversationId: task.conversation_id },
    });
    combined.throwIfAborted();
    // Same text payload ceiling as the existing file-write endpoint.
    if (result.text.length > 12_000_000) throw new Error("Transcript exceeds the text file limit.");
    await sql.begin(async (tx) => {
      // The chat, then the person, then the recording, as everybody who writes one. What is gone by now took it along.
      await tx`SELECT 1 FROM ai.conversations WHERE id = ${task.conversation_id} FOR SHARE`;
      await tx`SELECT 1 FROM auth.users WHERE id = ${task.user_id} FOR KEY SHARE`;
      await assertSpeakerMayWrite(tx, task);
      await tx`UPDATE ai.dictations SET status = 'succeeded', result = ${result.text}, source_bytes = CASE WHEN keeps_sound THEN source_bytes END,
          lease_token = NULL, lease_until = NULL, error_code = NULL, updated_at = now()
        WHERE id = ${id} AND lease_token = ${token} AND status = 'running' AND disposition = 'pending'`;
    });
  } catch (error) {
    failure = describeTranscriptionFailure(error, "configuration", combined.aborted);
    const interrupted = signal.aborted;
    const retry = !canceled.signal.aborted && task.attempts < MAX_ATTEMPTS && (interrupted || isRetryableDictationError(error));
    log[combined.aborted ? "info" : retry ? "warn" : "error"](failure.message, {
      dictationId: id,
      traceId: span.traceId,
      modelId: task.model_profile_id,
      attempt: task.attempts,
      retry,
      errorCode: failure.code,
      ...databaseFailure(failure),
    });
    await sql`UPDATE ai.dictations SET status = ${retry ? "queued" : "failed"}, lease_token = NULL, lease_until = NULL,
      error_code = ${retry ? null : failure.code}, next_attempt_at = now() + ${task.attempts * 2} * interval '1 second', updated_at = now()
      WHERE id = ${id} AND lease_token = ${token} AND status = 'running' AND disposition = 'pending'`;
  } finally {
    clearInterval(timer);
    await trace.end({ context: span, status: failure ? "error" : "ok", statusMessage: failure && errorText(failure) });
  }
};

/** DB recovery is authoritative, including a crash after upload commit but before enqueue. */
export const sweepAiDictations = async (): Promise<void> => {
  // It changes several recordings at once, so it waits for none of them: the next sweep comes back.
  await sql`UPDATE ai.dictations SET status = 'failed', error_code = 'attempts_exhausted', lease_token = NULL, lease_until = NULL, updated_at = now()
    WHERE id IN (SELECT id FROM ai.dictations WHERE disposition = 'pending' AND attempts >= ${MAX_ATTEMPTS}
      AND (status = 'queued' OR (status = 'running' AND lease_until < now())) FOR UPDATE SKIP LOCKED)`;
  const tasks = await sql<{ id: string }[]>`SELECT id FROM ai.dictations WHERE disposition = 'pending'
    AND ((status = 'queued' AND next_attempt_at <= now()) OR (status = 'running' AND lease_until < now())) ORDER BY updated_at LIMIT 100`;
  for (const task of tasks) await queue().send({ data: { id: task.id }, orderingKey: task.id });
};

export const startAiDictationRuntime = (): (() => void) => {
  const controller = new AbortController();
  // runtime-timer: supervises the Sync worker, which follows quiesce and retries its resume without a limit.
  void superviseRuntimeTask({
    name: "AI dictation worker",
    signal: controller.signal,
    run: async (signal) => {
      const worker = await queue().process({ concurrency: 2, signal }, (message) => processAiDictation(message.data.id, message.signal));
      try {
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener("abort", () => resolve(), { once: true });
        });
      } finally {
        worker.stop();
      }
    },
    onError: () => log.warn("Dictation worker unavailable; retrying"),
  });
  const sweep = startRuntimeInterval({
    run: () => sweepAiDictations(),
    intervalMs: 15_000,
    onError: () => log.warn("Dictation recovery unavailable; retrying"),
  });
  return () => {
    controller.abort();
    void sweep.stop();
  };
};
