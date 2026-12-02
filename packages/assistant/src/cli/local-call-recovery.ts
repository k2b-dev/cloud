import { createHash } from "node:crypto";
import { chmod, mkdir, open, readdir, readFile, rename, stat, unlink } from "node:fs/promises";
import { hostname } from "node:os";
import { basename, join } from "node:path";
import type { AiPendingTurnAction } from "@k2b/cloud/ai";
import {
  CloudAiLocalBashOutputSchema,
  CloudAiLocalDownloadOutputSchema,
  CloudAiLocalMoveOutputSchema,
  CloudAiLocalWriteOutputSchema,
} from "@k2b/cloud/ai/browser";
import type { CloudCliContext, CloudCliOptions } from "@k2b/cloud/cli";
import { z } from "zod";
import { getLocalCallStateDirectory } from "./local-paths";
import { AI_API } from "./shared";

const Names = z.enum(["local_bash", "local_write", "local_download", "local_move"]);
const Call = z.object({ server: z.string(), conversationId: z.string(), turnId: z.string(), callId: z.string(), name: Names });
const Record = z.discriminatedUnion("state", [
  Call.extend({ state: z.literal("running"), at: z.number(), pid: z.number().int().positive(), host: z.string() }),
  Call.extend({ state: z.literal("result"), at: z.number(), result: z.unknown() }),
]);
type Stored = z.infer<typeof Record>;
export type LocalCall = { conversationId: string; turnId: string; callId: string; name: string };
const schemas = {
  local_bash: CloudAiLocalBashOutputSchema,
  local_write: CloudAiLocalWriteOutputSchema,
  local_download: CloudAiLocalDownloadOutputSchema,
  local_move: CloudAiLocalMoveOutputSchema,
};
// Every local tool has a 120 s work deadline. Allow 30 s for publishing its result.
const CLAIM_WAIT_MS = 150_000;
export const LOCAL_CALL_UNKNOWN = "Outcome unknown. It may have run fully, partly, or still be running. Do not repeat; check first.";
const hasCode = (error: unknown, code: string) => error instanceof Error && "code" in error && error.code === code;
const text = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const localCallFailure = (name: string, message: string): unknown => {
  const error = message.slice(0, 2000);
  return name === "local_bash"
    ? { status: "failed", exitCode: null, stdout: "", stderr: error, truncated: false }
    : name === "local_move"
      ? { status: "failed", moved: [], conflicts: [], error }
      : { status: "failed", error };
};

/** A previous session's full Bash output file may already have been removed. */
export const redeliveredLocalResult = (name: string, result: unknown): unknown => {
  if (name !== "local_bash") return result;
  const parsed = CloudAiLocalBashOutputSchema.safeParse(result);
  if (!parsed.success || !parsed.data.outputPath) return result;
  const { outputPath, ...kept } = parsed.data;
  return {
    ...kept,
    stdout: kept.stdout.replaceAll(outputPath, "[previous output unavailable]"),
    stderr:
      `${kept.stderr.replaceAll(outputPath, "[previous output unavailable]")}\nFull output from the previous local session is no longer available.`.slice(
        0,
        512 * 1024,
      ),
  };
};

/** One local user/state folder coordinates all profiles for the same Cloud origin. */
export const createLocalCallRecovery = (options: Pick<CloudCliOptions, "server">, directory = getLocalCallStateDirectory()) => {
  const server = new URL(options.server).origin;
  const pathOf = (call: LocalCall) =>
    join(
      directory,
      `${createHash("sha256")
        .update(JSON.stringify([server, call.conversationId, call.turnId, call.callId]))
        .digest("hex")}.json`,
    );
  const read = async (path: string): Promise<Stored | null> => {
    try {
      return Record.parse(JSON.parse(await readFile(path, "utf8")));
    } catch (error) {
      if (hasCode(error, "ENOENT") || hasCode(error, "ENOTDIR")) return null;
      throw error;
    }
  };
  const syncDirectory = async () => {
    const file = await open(directory, "r");
    try {
      await file.sync();
    } finally {
      await file.close();
    }
  };
  const remove = async (call: LocalCall) => {
    const path = pathOf(call);
    await unlink(path).catch((error: unknown) => {
      if (!hasCode(error, "ENOENT")) throw error;
    });
    const prefix = `.${basename(path, ".json")}.`;
    for (const name of await readdir(directory).catch((error: unknown) => {
      if (hasCode(error, "ENOENT")) return [];
      throw error;
    })) {
      if (name.startsWith(prefix) && name.endsWith(".tmp"))
        await unlink(join(directory, name)).catch((error: unknown) => {
          if (!hasCode(error, "ENOENT")) throw error;
        });
    }
  };
  const pending = async (ctx: CloudCliContext, call: LocalCall, signal: AbortSignal): Promise<boolean | null> => {
    // Same 30 s request budget as ACP; Bash otherwise has no work deadline while opening this GET.
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(new DOMException("The pending-action check timed out.", "TimeoutError")), 30_000);
    try {
      const response = await ctx.fetch(
        `${AI_API}/conversations/${encodeURIComponent(call.conversationId)}/pending-actions/${encodeURIComponent(call.turnId)}`,
        { signal: AbortSignal.any([signal, deadline.signal]) },
      );
      // Another profile on the same origin may belong to a different Cloud account.
      if (response.status === 404) return null;
      const actions = await ctx.readJson<AiPendingTurnAction[]>(response);
      return actions.some((action) => action.type === "frontend_tool" && action.callId === call.callId && action.name === call.name);
    } finally {
      clearTimeout(timer);
    }
  };
  const save = async (call: LocalCall, result: unknown) => {
    const path = pathOf(call);
    const temporary = join(directory, `.${basename(path, ".json")}.${crypto.randomUUID()}.tmp`);
    const file = await open(temporary, "wx", 0o600);
    try {
      try {
        await file.writeFile(JSON.stringify({ ...call, server, state: "result", at: Date.now(), result }));
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporary, path);
      await syncDirectory();
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  };
  const claim = async (call: LocalCall): Promise<boolean> => {
    const path = pathOf(call);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);
    const file = await open(path, "wx", 0o600).catch((error: unknown) => {
      if (hasCode(error, "EEXIST")) return null;
      throw error;
    });
    if (!file) return false;
    try {
      try {
        await file.writeFile(JSON.stringify({ ...call, server, state: "running", at: Date.now(), pid: process.pid, host: hostname() }));
        await file.sync();
      } finally {
        await file.close();
      }
      await syncDirectory();
    } catch (error) {
      // This call created the claim and has not run the effect.
      await remove(call).catch(() => undefined);
      throw error;
    }
    return true;
  };
  const waiting = (record: Extract<Stored, { state: "running" }>) => {
    if (Date.now() - record.at >= CLAIM_WAIT_MS) return false;
    if (record.host === hostname()) {
      try {
        process.kill(record.pid, 0);
      } catch (error) {
        if (hasCode(error, "ESRCH")) return false;
      }
    }
    return true;
  };
  type Result = { result: unknown; tracked: boolean } | undefined;
  const inspect = async (call: LocalCall, notice: (message: string) => Promise<void>): Promise<Result | null> => {
    let record: Stored | null;
    try {
      record = await read(pathOf(call));
    } catch (error) {
      if (!(error instanceof SyntaxError) && !(error instanceof z.ZodError)) {
        await notice(`Could not read local step at ${pathOf(call)}; keeping it for recovery: ${text(error)}`);
        return undefined;
      }
      // wx makes an empty file visible before the owner can finish writing and syncing its claim.
      const info = await stat(pathOf(call)).catch(() => null);
      if (!info || Date.now() - info.mtimeMs < CLAIM_WAIT_MS) return undefined;
      await notice(`${call.name}: ${LOCAL_CALL_UNKNOWN}`);
      return { result: localCallFailure(call.name, LOCAL_CALL_UNKNOWN), tracked: true };
    }
    if (!record) return null;
    if (
      record.server !== server ||
      record.conversationId !== call.conversationId ||
      record.turnId !== call.turnId ||
      record.callId !== call.callId ||
      record.name !== call.name
    ) {
      await notice(`${call.name}: ${LOCAL_CALL_UNKNOWN}`);
      return { result: localCallFailure(call.name, LOCAL_CALL_UNKNOWN), tracked: true };
    }
    if (record.state === "running" && waiting(record)) {
      await notice(`${call.name}: waiting for another local process to finish this step.`);
      return undefined;
    }
    if (record.state === "result") {
      const parsed = schemas[record.name].safeParse(record.result);
      if (parsed.success) return { result: redeliveredLocalResult(call.name, parsed.data), tracked: true };
    }
    await notice(`${call.name}: ${LOCAL_CALL_UNKNOWN}`);
    return { result: localCallFailure(call.name, LOCAL_CALL_UNKNOWN), tracked: true };
  };
  const run = async (input: {
    ctx: CloudCliContext;
    call: LocalCall;
    signal: AbortSignal;
    execute: (beforeEffect: (signal: AbortSignal) => Promise<boolean>) => Promise<unknown>;
    notice: (message: string) => Promise<void>;
  }): Promise<Result> => {
    const { call, ctx, signal, execute } = input;
    const notice = async (message: string) => {
      try {
        await input.notice(message);
      } catch {
        /* The editor may already be gone. */
      }
    };
    if (!Names.safeParse(call.name).success) return { result: await execute(async () => true), tracked: false };
    const previous = await inspect(call, notice);
    if (previous !== null) return previous;
    let claimed = false;
    let skipped = false;
    let competing: Result;
    let result: unknown;
    try {
      result = await execute(async (workSignal) => {
        workSignal.throwIfAborted();
        try {
          claimed = await claim(call);
        } catch (error) {
          throw new Error(`Could not claim local step at ${pathOf(call)}: ${text(error)}`);
        }
        if (!claimed) {
          skipped = true;
          competing = (await inspect(call, notice)) ?? undefined;
          return false;
        }
        // Claim first: another process may have delivered and removed its entry since our snapshot.
        let listed: boolean | null;
        try {
          listed = await pending(ctx, call, workSignal);
        } catch (error) {
          // beforeEffect has not returned true: no local effect has started, so this claim can be released.
          await remove(call);
          claimed = false;
          skipped = true;
          if (!signal.aborted)
            await notice(`Could not check the pending local step; it has not run and will be checked again: ${text(error)}`);
          return false;
        }
        if (listed !== true || workSignal.aborted) {
          await remove(call);
          claimed = false;
          skipped = true;
          return false;
        }
        workSignal.throwIfAborted();
        return true;
      });
    } catch (error) {
      result = localCallFailure(call.name, text(error));
    }
    if (skipped) return competing;
    if (!claimed) return signal.aborted ? undefined : { result, tracked: false };
    if (signal.aborted) {
      const moved = call.name === "local_move" ? CloudAiLocalMoveOutputSchema.safeParse(result) : null;
      result = moved?.success
        ? { ...moved.data, status: "failed", error: LOCAL_CALL_UNKNOWN }
        : localCallFailure(call.name, LOCAL_CALL_UNKNOWN);
    }
    const name = Names.parse(call.name);
    const parsed = schemas[name].safeParse(result);
    result = parsed.success
      ? parsed.data
      : localCallFailure(call.name, "The local step returned an invalid result. It may have run; check before repeating.");
    try {
      await save(call, result);
    } catch (error) {
      await notice(`Could not save local result at ${pathOf(call)}; sending it from memory: ${text(error)}`);
    }
    if (signal.aborted) await notice(`${call.name}: ${LOCAL_CALL_UNKNOWN}`);
    return { result, tracked: true };
  };
  /** Age selects candidates only; Cloud must prove each entry is no longer pending before deletion. */
  let swept = false;
  const sweep = async (ctx: CloudCliContext, signal: AbortSignal) => {
    if (swept) return;
    swept = true;
    const names = await readdir(directory).catch((error: unknown) => {
      if (hasCode(error, "ENOENT")) return [];
      throw error;
    });
    for (const name of names) {
      signal.throwIfAborted();
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      const record = await read(join(directory, name)).catch(() => null);
      if (!record || record.server !== server || Date.now() - record.at < CLAIM_WAIT_MS) continue;
      try {
        if ((await pending(ctx, record, signal)) === false) await remove(record);
      } catch (error) {
        if (!signal.aborted) ctx.error(`Could not check an old local result: ${text(error)}`);
      }
    }
  };
  return { run, remove, save, sweep, directory };
};
export type LocalCallRecovery = ReturnType<typeof createLocalCallRecovery>;
