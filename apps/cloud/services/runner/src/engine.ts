import { chmod, chown, lstat, mkdtemp, readFile, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  CODE_FILE_LIMITS,
  CODE_FILE_PIECES_OPERATION,
  CODE_OUTPUT_OPERATION,
  CODE_REQUEST_LIMITS,
  type CodeRouteResponse,
  CodeRouteResponseSchema,
} from "@k2b/cloud/code";
import type { RunnerConfig, RunnerJsonValue, RunnerLease, RunnerOutcome } from "@k2b/cloud/code/runner";
import { RunnerCallError } from "@k2b/cloud/code/runner";
import { z as schema } from "zod";
import { readBytes } from "./bridge";
import { allocateRunnerIdentities } from "./identities";
import { runnerOutputLimits } from "./output";
import { streamPieces } from "./pieces";

/** Only bridge calls can leave a sandbox. No run token or app key crosses this interface. */
export type SandboxCall = (operation: string, input: RunnerJsonValue) => Promise<RunnerJsonValue>;
/** Execution seam for C14 attacks and C17 simulations. load does not execute user code. */
export type RunnerExecutionResult =
  | RunnerOutcome
  | { outcome: RunnerOutcome; response: CodeRouteResponse; file?: ReadableStream<Uint8Array> };
export interface RunnerEngine {
  load(
    lease: RunnerLease,
    source: string,
    config: RunnerConfig,
    call: SandboxCall,
    signal: AbortSignal,
    modules?: Record<string, string>,
  ): Promise<void>;
  run(lease: RunnerLease, signal: AbortSignal): Promise<RunnerExecutionResult>;
  kill(runId: string): Promise<void>;
  close(): Promise<void>;
}
type Loaded = {
  lease: RunnerLease;
  source: string;
  config: RunnerConfig;
  call: SandboxCall;
  signal: AbortSignal;
  calls: number;
  /** An output batch has one place beside the script's calls. */
  output: boolean;
  /** Files in pieces: every open file may stream beside the script's calls, and one step may be on its way. */
  files: number;
  /** Core receives the pieces of a run one after the other. */
  piece: Promise<unknown>;
  modules?: Record<string, string>;
  group?: Group;
};
type Group = {
  process: Bun.Subprocess<"ignore", "pipe", "ignore">;
  socket: string;
  directory: string;
  server: ReturnType<typeof Bun.serve>;
  watchdog: ReturnType<typeof setInterval>;
  lastPing: number;
  checking: boolean;
  runs: Set<string>;
  outcome?: RunnerOutcome;
  closing?: Promise<void>;
  retire: () => void;
};
const CallSchema = schema.object({ runId: schema.string(), operation: schema.string().min(1), input: schema.json() }).strict();

/** One workerd process per organization and trust tier, independent of the number of replicas. */
export class WorkerdEngine implements RunnerEngine {
  #loaded = new Map<string, Loaded>();
  #groups = new Map<string, Promise<Group>>();
  constructor(readonly executable?: string) {}
  async load(
    lease: RunnerLease,
    source: string,
    config: RunnerConfig,
    call: SandboxCall,
    signal: AbortSignal,
    modules?: Record<string, string>,
  ) {
    signal.throwIfAborted();
    if (this.#loaded.has(lease.runId)) throw new Error("runner_already_loaded");
    this.#loaded.set(lease.runId, {
      lease,
      source,
      config,
      call,
      signal,
      calls: 0,
      output: false,
      files: 0,
      piece: Promise.resolve(),
      modules,
    });
  }
  async #spawn(config: RunnerConfig, retire: () => void): Promise<Group> {
    if (process.platform !== "linux" || process.getuid?.() !== 0) throw new Error("runner_isolation_requires_root");
    const temporary = await lstat("/tmp");
    if (!temporary.isDirectory() || temporary.uid !== 0 || (temporary.mode & 0o1777) !== 0o1777)
      throw new Error("runner_isolation_requires_root_owned_sticky_tmp");
    const uid = allocateRunnerIdentities();
    const directory = await mkdtemp("/tmp/cloud-workerd-");
    const socket = join(directory, "workerd.sock");
    const bridgeSocket = join(directory, "bridge.sock");
    const capability = crypto.randomUUID();
    const members = new Set<string>();
    let server: Group["server"] | undefined;
    let child: Group["process"] | undefined;
    try {
      server = Bun.serve({
        unix: bridgeSocket,
        // Calls are read up to bridgeBytes. Core refuses a file that becomes too large long before this end.
        maxRequestBodySize: 2 * CODE_FILE_LIMITS.fileBytes,
        fetch: async (request, server) => {
          server.timeout(request, 0);
          if (request.method !== "POST" || new URL(request.url).pathname !== "/call" || request.headers.get("Authorization") !== capability)
            return new Response(null, { status: 403 });
          try {
            const head = request.headers.get("X-Code-Call");
            const text = head ?? new TextDecoder().decode(await readBytes(new Response(request.body), config.bridgeBytes, request.signal));
            const call = CallSchema.parse(JSON.parse(text));
            const content = head === null ? null : (request.body ?? new Blob().stream());
            const loaded = this.#loaded.get(call.runId);
            if (!members.has(call.runId) || !loaded || loaded.signal.aborted) return new Response(null, { status: 409 });
            const files = call.operation === CODE_FILE_PIECES_OPERATION;
            const output = call.operation === CODE_OUTPUT_OPERATION;
            if (content && !files) return new Response(null, { status: 400 });
            // Reject overload immediately; there is no unbounded per-worker queue of HTTP calls.
            if (files ? loaded.files > CODE_FILE_LIMITS.files : output ? loaded.output : loaded.calls >= config.bridgeConcurrency)
              return Response.json({ ok: false, error: { code: "runner_bridge_busy" } });
            if (files) loaded.files++;
            else if (output) loaded.output = true;
            else loaded.calls++;
            const piece = (operation: string, input: RunnerJsonValue) => {
              const answer = loaded.piece.then(() => {
                loaded.signal.throwIfAborted();
                return loaded.call(operation, input);
              });
              loaded.piece = answer.catch(() => undefined);
              return answer;
            };
            let result: RunnerJsonValue;
            try {
              result = content
                ? await streamPieces(call.input, content, piece)
                : await (files ? piece : loaded.call)(call.operation, call.input);
            } finally {
              if (files) loaded.files--;
              else if (output) loaded.output = false;
              else loaded.calls--;
            }
            const body = JSON.stringify({ ok: true, data: result });
            if (Buffer.byteLength(body) > config.bridgeBytes) throw new Error("runner_call_too_large");
            return new Response(body, { headers: { "Content-Type": "application/json" } });
          } catch (error) {
            return Response.json({
              ok: false,
              error: {
                code: error instanceof RunnerCallError ? error.code : "runner_bridge_unavailable",
                ...(error instanceof RunnerCallError && error.origin ? { origin: error.origin } : {}),
                ...(error instanceof RunnerCallError && error.status ? { status: error.status } : {}),
                ...(error instanceof RunnerCallError && error.displayMessage ? { message: error.displayMessage } : {}),
              },
            });
          }
        },
      });
      // Root owns every pathname. The group may traverse, never replace a socket
      // with a symlink that would redirect the privileged supervisor to another group.
      await chown(directory, 0, uid);
      await chmod(directory, 0o710);
      await chown(bridgeSocket, 0, uid);
      await chmod(bridgeSocket, 0o660);
      await Bun.write(join(directory, "host.js"), Bun.file(join(import.meta.dir, "assets/host.js")));
      await Bun.write(join(directory, "console.js"), Bun.file(join(import.meta.dir, "assets/console.js")));
      await Bun.write(
        join(directory, "config.capnp"),
        `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  # Short-lived objects may fill 8 MiB instead of 16 MiB before V8 collects them. A script that passes on much
  # data in small parts, such as the rows of a large file, then stays about 10 MiB further below processMemoryBytes.
  v8Flags = ["--max-semi-space-size=8"],
  services = [
    (name = "host", worker = (
      compatibilityDate = "2026-10-01", compatibilityFlags = ["experimental"],
      modules = [(name = "host.js", esModule = embed "host.js"), (name = "console-source", text = embed "console.js")],
      bindings = [(name = "LOADER", workerLoader = ()),
        (name = "BRIDGE", service = "bridge"), (name = "CAPABILITY", text = ${JSON.stringify(capability)})],
      globalOutbound = (name = "denied")
    )),
    (name = "bridge", external = (address = "unix:${bridgeSocket}", http = ())),
    (name = "denied", network = (allow = []))
  ],
  sockets = [(name = "http", http = (), service = "host")]
);`,
      );
      // Do not depend on the supervisor's umask for child readability.
      await Promise.all(["host.js", "console.js", "config.capnp"].map((file) => chmod(join(directory, file), 0o444)));
      // The workerd child has no environment, including no app key or Core origin.
      const executable =
        this.executable ?? (import.meta.path.endsWith(".ts") ? (await import("workerd")).default : join(import.meta.dir, "workerd"));
      child = Bun.spawn(
        [
          join(import.meta.dir, "runner-isolate"),
          String(uid),
          socket,
          executable,
          "serve",
          "--experimental",
          "--control-fd=1",
          "--socket-fd=http=3",
          join(directory, "config.capnp"),
        ],
        {
          env: {},
          stdin: "ignore",
          stdout: "pipe",
          stderr: "ignore",
        },
      );
      const reader = child.stdout.getReader();
      let readyTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          (async () => {
            let text = "";
            while (text.length < 4096) {
              const chunk = await reader.read();
              if (chunk.done) break;
              text += new TextDecoder().decode(chunk.value);
              const line = text.split("\n")[0];
              if (line && text.includes("\n")) {
                schema
                  .object({ event: schema.literal("listen"), socket: schema.literal("http") })
                  .passthrough()
                  .parse(JSON.parse(line));
                return;
              }
            }
            throw new Error("runner_workerd_start_failed");
          })(),
          new Promise<never>((_, reject) => {
            readyTimer = setTimeout(() => reject(new Error("runner_workerd_start_timeout")), config.transportMs);
          }),
        ]);
      } finally {
        clearTimeout(readyTimer);
        void reader.cancel().catch(() => undefined);
      }
      const group: Group = {
        process: child,
        directory,
        server,
        socket,
        lastPing: performance.now(),
        checking: false,
        runs: members,
        retire,
        // runtime-timer: watchdog for the workerd process already in flight; maintenance must not suspend its limits.
        watchdog: setInterval(() => {
          void this.#check(group, config);
        }, 100),
      };
      return group;
    } catch {
      if (child) {
        child.kill("SIGKILL");
        await child.exited;
      }
      await server?.stop(true);
      await this.#remove(directory);
      throw new Error("runner_workerd_start_failed");
    }
  }
  async #check(group: Group, config: RunnerConfig) {
    if (group.closing) return;
    if (performance.now() - group.lastPing >= 1000) {
      await this.#terminate(group, "stalled");
      return;
    }
    try {
      if (process.platform === "linux") {
        const status = await readFile(`/proc/${group.process.pid}/status`, "utf8");
        const rss = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0) * 1024;
        if (rss > config.processMemoryBytes) {
          await this.#terminate(group, "memory_limit");
          return;
        }
      }
    } catch {
      /* A dead child also fails the independent ping budget. */
    }
    if (group.checking || group.closing) return;
    group.checking = true;
    try {
      const response = await fetch("http://workerd/ping", { unix: group.socket, signal: AbortSignal.timeout(1000), timeout: false });
      await response.body?.cancel();
      if (response.ok) group.lastPing = performance.now();
    } catch {
      /* The independent 100ms tick enforces the stall budget. */
    } finally {
      group.checking = false;
    }
  }
  async #remove(directory: string) {
    await Promise.all(
      ["host.js", "console.js", "config.capnp", "workerd.sock", "bridge.sock"].map((file) =>
        unlink(join(directory, file)).catch(() => undefined),
      ),
    );
    await rmdir(directory).catch(() => undefined);
  }
  async #terminate(group: Group, outcome: RunnerOutcome) {
    if (!group.closing) {
      group.retire();
      group.outcome = outcome;
      clearInterval(group.watchdog);
      group.closing = (async () => {
        group.process.kill("SIGKILL");
        await group.process.exited;
        await group.server.stop(true);
        await this.#remove(group.directory);
      })();
    }
    await group.closing;
  }
  async run(lease: RunnerLease, signal: AbortSignal): Promise<RunnerExecutionResult> {
    const loaded = this.#loaded.get(lease.runId);
    if (!loaded) throw new Error("runner_not_loaded");
    const key = JSON.stringify([lease.organizationId, lease.trustTier]);
    let pending = this.#groups.get(key);
    if (!pending) {
      pending = this.#spawn(loaded.config, () => {
        if (this.#groups.get(key) === pending) this.#groups.delete(key);
      });
      this.#groups.set(key, pending);
    }
    let group: Group;
    try {
      group = await pending;
    } catch {
      if (this.#groups.get(key) === pending) this.#groups.delete(key);
      throw new Error("runner_workerd_start_failed");
    }
    if (group.closing) {
      return this.run(lease, signal);
    }
    if (this.#loaded.get(lease.runId) !== loaded || signal.aborted) {
      if (group.runs.size === 0) await this.#terminate(group, "failed");
      return "failed";
    }
    loaded.group = group;
    group.runs.add(lease.runId);
    try {
      signal.throwIfAborted();
      const response = await fetch("http://workerd/run", {
        unix: group.socket,
        method: "POST",
        body: JSON.stringify({
          runId: lease.runId,
          source: loaded.source,
          entrypoint: lease.entrypoint,
          input: lease.input,
          modules: loaded.modules,
          outputLimits: runnerOutputLimits(lease),
        }),
        signal,
        // The run's abort signal owns execution time, including SDK calls and the file body.
        // The supervisor separately bounds each file read and acknowledgement after these headers.
        timeout: false,
      });
      if (response.ok && lease.kind === "request") {
        const file = response.headers.get("X-Code-File");
        if (file) {
          if (Buffer.byteLength(file) > CODE_REQUEST_LIMITS.responseBytes || !response.body) throw new Error("runner_invalid_file");
          const head = CodeRouteResponseSchema.parse(JSON.parse(file));
          if (head.kind !== "file" || head.body !== "") throw new Error("runner_invalid_file");
          return { outcome: "succeeded", response: head, file: response.body };
        }
        const bytes = await readBytes(response, CODE_REQUEST_LIMITS.responseBytes, signal);
        return { outcome: "succeeded", response: CodeRouteResponseSchema.parse(JSON.parse(new TextDecoder().decode(bytes))) };
      }
      await response.body?.cancel();
      return response.ok ? "succeeded" : "failed";
    } catch {
      return group.outcome ?? "failed";
    }
  }
  async kill(runId: string) {
    const loaded = this.#loaded.get(runId);
    this.#loaded.delete(runId);
    const group = loaded?.group;
    if (!group) return;
    group.runs.delete(runId);
    if (group.runs.size === 0) {
      await this.#terminate(group, "failed");
    }
  }
  async close() {
    for (const pending of this.#groups.values()) {
      const group = await pending.catch(() => undefined);
      if (group) await this.#terminate(group, "failed");
    }
    this.#groups.clear();
    this.#loaded.clear();
  }
}
