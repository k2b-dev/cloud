import type { AppKey } from "@k2b/cloud/app-key";
import { signAppProof } from "@k2b/cloud/app-proof";
import {
  RUNNER_PATHS,
  type RunnerBridge,
  RunnerCallResponseSchema,
  type RunnerConfig,
  RunnerConfigSchema,
  RunnerFetchResponseSchema,
  RunnerHeartbeatResponseSchema,
  RunnerJobCallReplySchema,
  RunnerLeaseLostError,
} from "@k2b/cloud/code/runner";

/** Read bounded bytes; truncation retains a prefix and drains the rest until EOF or cancellation. */
export const readBytes = async (
  response: Response,
  max: number,
  signal: AbortSignal,
  overflow: "reject" | "truncate" = "reject",
): Promise<Uint8Array<ArrayBuffer>> => {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const abort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", abort, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    signal.throwIfAborted();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const remaining = max - size;
      if (value.byteLength > remaining && overflow === "reject") {
        abort();
        throw new Error("runner_response_too_large");
      }
      if (remaining > 0) {
        const kept = value.byteLength > remaining ? value.slice(0, remaining) : value;
        size += kept.byteLength;
        chunks.push(kept);
      }
    }
    signal.throwIfAborted();
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  } finally {
    signal.removeEventListener("abort", abort);
    reader.releaseLock();
  }
};

/** Signed HTTP seam; no app runtime import, bootstrap, infrastructure client or redirect. */
export class CoreBridge implements RunnerBridge {
  #config: RunnerConfig | undefined;
  readonly origin: URL;
  constructor(
    readonly key: AppKey,
    origin: string,
    readonly send: typeof fetch = fetch,
  ) {
    const url = new URL(origin);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname !== "/" || url.search || url.hash)
      throw new Error("CLOUD_CORE_INTERNAL_ORIGIN must be a direct http(s) Core origin");
    if (key.appId !== "runner") throw new Error("Expected the runner app key");
    this.origin = url;
  }
  async #post(path: string, payload: unknown, signal: AbortSignal, max = 64 * 1024, timeoutMs = 10_000) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const bounded = AbortSignal.any([signal, timeout]);
    const body = new TextEncoder().encode(JSON.stringify(payload));
    const proof = await signAppProof(this.key, { method: "POST", path, body });
    bounded.throwIfAborted();
    const response = await this.send(new URL(path, this.origin), {
      method: "POST",
      headers: { Authorization: `Bearer ${proof}`, "Content-Type": "application/json" },
      body,
      timeout: false,
      redirect: "error",
      signal: bounded,
    });
    const capabilityRefusal = path === RUNNER_PATHS.call && response.status === 403;
    if (!response.ok && !capabilityRefusal) {
      void response.body?.cancel().catch(() => undefined);
      if (response.status === 409) throw new RunnerLeaseLostError();
      throw new Error(`runner_core_http_${response.status}`);
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await readBytes(response, max, bounded));
    if (capabilityRefusal) {
      let refusal: ReturnType<typeof RunnerCallResponseSchema.safeParse>;
      try {
        refusal = RunnerCallResponseSchema.safeParse(JSON.parse(text));
      } catch {
        throw new Error("runner_core_http_403");
      }
      if (!refusal.success || refusal.data.ok || refusal.data.error.code !== "code_capability_undeclared")
        throw new Error("runner_core_http_403");
    }
    return text;
  }
  async configure(signal: AbortSignal) {
    this.#config = RunnerConfigSchema.parse(JSON.parse(await this.#post(RUNNER_PATHS.config, {}, signal)));
    return this.#config;
  }
  #settings() {
    if (!this.#config) throw new Error("Runner must configure before polling");
    return this.#config;
  }
  async fetch(request: Parameters<RunnerBridge["fetch"]>[0], signal: AbortSignal) {
    const config = this.#settings();
    return RunnerFetchResponseSchema.parse(
      JSON.parse(await this.#post(RUNNER_PATHS.fetch, request, signal, 64 * 1024 * request.freeSlots, config.pollMs + config.transportMs)),
    );
  }
  async jobHeartbeat(request: import("@k2b/cloud/code/runner").RunnerJobProof, signal: AbortSignal) {
    return RunnerHeartbeatResponseSchema.parse(
      JSON.parse(await this.#post(RUNNER_PATHS.heartbeat, request, signal, 64 * 1024, this.#settings().transportMs)),
    );
  }
  async jobComplete(request: import("zod").z.infer<typeof import("@k2b/cloud/code/runner").RunnerJobCompleteSchema>, signal: AbortSignal) {
    await this.#post(RUNNER_PATHS.complete, request, signal, 64 * 1024, this.#settings().transportMs);
  }
  async jobInput(request: import("@k2b/cloud/code/runner").RunnerJobProof, signal: AbortSignal, maxBytes: number) {
    return this.#post(RUNNER_PATHS.jobInput, request, signal, maxBytes, this.#settings().transportMs);
  }
  async jobCall(request: Parameters<NonNullable<RunnerBridge["jobCall"]>>[0], signal: AbortSignal) {
    return RunnerJobCallReplySchema.parse(
      JSON.parse(await this.#post(RUNNER_PATHS.jobCall, request, signal, this.#settings().bridgeBytes, 240_000)),
    );
  }
  async bundle(request: Parameters<RunnerBridge["bundle"]>[0], signal: AbortSignal) {
    const config = this.#settings();
    return this.#post(RUNNER_PATHS.bundle, request, signal, config.bundleBytes, config.transportMs);
  }
  async heartbeat(request: Parameters<RunnerBridge["heartbeat"]>[0], signal: AbortSignal) {
    return RunnerHeartbeatResponseSchema.parse(
      JSON.parse(await this.#post(RUNNER_PATHS.heartbeat, request, signal, 64 * 1024, this.#settings().transportMs)),
    );
  }
  async complete(request: Parameters<RunnerBridge["complete"]>[0], signal: AbortSignal) {
    await this.#post(RUNNER_PATHS.complete, request, signal, 64 * 1024, this.#settings().transportMs);
  }
  async output(request: Parameters<NonNullable<RunnerBridge["output"]>>[0], signal: AbortSignal) {
    await this.#post(RUNNER_PATHS.output, request, signal, this.#settings().bridgeBytes, this.#settings().transportMs);
  }
  async file(request: Parameters<NonNullable<RunnerBridge["file"]>>[0], signal: AbortSignal) {
    const config = this.#settings();
    signal = AbortSignal.any([signal, AbortSignal.timeout(config.transportMs)]);
    // As with output, the Core-issued lease token is the proof; no body signature or SQL per chunk.
    const response = await this.send(new URL(RUNNER_PATHS.file, this.origin), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
      signal,
      redirect: "error",
      // The explicit signal above bounds the acknowledgement, including reading its error body.
      timeout: false,
    });
    if (!response.ok) {
      if (response.status === 409) {
        await response.body?.cancel();
        throw new RunnerLeaseLostError();
      }
      const error: unknown = JSON.parse(new TextDecoder().decode(await readBytes(response, config.bridgeBytes, signal)));
      if (typeof error === "object" && error !== null && "code" in error && error.code === "code_file_size_limit")
        throw new Error(error.code);
      throw new Error("code_file_transfer_failed");
    }
    await response.body?.cancel();
  }
  async pieces(request: Parameters<NonNullable<RunnerBridge["pieces"]>>[0], signal: AbortSignal) {
    const config = this.#settings();
    signal = AbortSignal.any([signal, AbortSignal.timeout(config.transportMs)]);
    // The credential of the attempt is the proof, as for output and page files; no body signature per piece.
    const response = await this.send(new URL(RUNNER_PATHS.pieces, this.origin), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
      signal,
      redirect: "error",
      timeout: false,
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 409) throw new RunnerLeaseLostError();
      throw new Error(`runner_core_http_${response.status}`);
    }
    const bytes = await readBytes(response, config.bridgeBytes, signal);
    return RunnerCallResponseSchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
  }
  async call(request: Parameters<RunnerBridge["call"]>[0], signal: AbortSignal) {
    const config = this.#settings();
    if (Buffer.byteLength(JSON.stringify(request)) > config.bridgeBytes) throw new Error("runner_call_too_large");
    return RunnerCallResponseSchema.parse(JSON.parse(await this.#post(RUNNER_PATHS.call, request, signal, config.bridgeBytes, 240_000)));
  }
}
