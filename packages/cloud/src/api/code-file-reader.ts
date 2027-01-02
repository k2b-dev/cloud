import { createHash } from "node:crypto";
import { z } from "zod";
import { findOtherProtocolVersion } from "../_internal/app-protocol-version";
import { getApp, getCapability } from "../_internal/registry";
import { CapabilityStreamSizeError } from "../capabilities/stream-body";
import { CodeBridgeRefusal } from "../code/bridge-contract";
import { type CodeFileRefSchema, codeFileBinding } from "../code/file-ref";
import type { CodeRunTokenClaims } from "../code/run-token";
import { RunnerCallErrorSchema } from "../code/runner-protocol";
import { capabilityActionPolicy } from "../contracts/capabilities";
import { CAPABILITY_FRAMEWORK_ERROR_CODES } from "../contracts/capability-calls";
import type { CodeRunnerDispatchDependencies } from "./capabilities";
import { dispatchCapabilityStream, inspectCodeStream } from "./capability-streams";

/** The sole byte reader for Code AI attachments and viewer tools. The source app rechecks current access. */
export async function readCodeAiFile(input: {
  ref: z.infer<typeof CodeFileRefSchema>;
  claims: CodeRunTokenClaims;
  request: Request;
  maxBytes: number;
  dependencies: CodeRunnerDispatchDependencies;
}): Promise<Uint8Array> {
  const { ref, claims, request, dependencies } = input;
  const continuation = codeFileBinding(claims);
  const source = await inspectCodeStream(ref.id, continuation).catch((error) => {
    if (error instanceof CodeBridgeRefusal) throw error;
    throw new CodeBridgeRefusal("code_file_invalid");
  });
  if (
    source.stream.direction !== "read" ||
    source.stream.size !== ref.size ||
    source.stream.mediaType !== ref.mediaType ||
    source.stream.name !== ref.name
  )
    throw new CodeBridgeRefusal("code_file_invalid");
  if (ref.size > input.maxBytes) throw new CodeBridgeRefusal("code_file_size_limit");
  const entry = await (dependencies.dispatch?.getCapability ?? getCapability)(source.appId);
  // The reference stays unspent: it counts again once the application has its new version.
  if (!entry && (await findOtherProtocolVersion([source.appId], dependencies.dispatch?.getApp ?? getApp)))
    throw new CodeBridgeRefusal(CAPABILITY_FRAMEWORK_ERROR_CODES.appUpdateRequired.toLowerCase(), 503);
  let bytes: Uint8Array | undefined;
  let status = 403;
  const result = await dependencies.host.withCall(
    {
      claims,
      call: source.codeCall,
      kind: source.kind === "queries" ? "query" : "action",
      policy: source.kind === "actions" && entry ? capabilityActionPolicy(entry.manifest, source.capabilityId) : undefined,
    },
    async (authority) => {
      if (!authority.consumeFileRef) throw new CodeBridgeRefusal("code_bridge_unavailable", 503);
      if (!(await authority.consumeFileRef(createHash("sha256").update(source.redemptionId).digest("hex"))))
        throw new CodeBridgeRefusal("code_file_spent");
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(Math.max(1, claims.exp * 1000 - Date.now()))]);
      const read = await dispatchCapabilityStream(
        new Request(request.url, {
          method: "POST",
          headers: { "x-cloud-stream-id": ref.id, "accept-language": request.headers.get("accept-language") ?? "en" },
          signal,
        }),
        null,
        "read",
        {
          ...dependencies.dispatch,
          continuation,
          code: {
            binding: continuation,
            mandate: { mandateId: authority.mandateId, mandateRevision: authority.mandateRevision, ownerAppId: authority.ownerAppId },
            runId: claims.runId,
          },
          withMandateIssueAuthority: authority.withMandateIssueAuthority,
        },
      );
      status = read.status;
      if (!read.ok || !read.body) {
        await read.body?.cancel();
        authority.onRefusal?.(read.status === 403 || read.status === 404 ? "target_refused" : "bridge");
        return Response.json({ ok: false, error: { code: "code_file_source_refused", status } });
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      const reader = read.body.getReader();
      try {
        for (;;) {
          signal.throwIfAborted();
          const next = await reader.read();
          if (next.done) break;
          size += next.value.byteLength;
          if (size > input.maxBytes || size > ref.size) throw new CodeBridgeRefusal("code_file_size_limit");
          chunks.push(next.value);
        }
        if (size !== ref.size) throw new CodeBridgeRefusal("code_file_size_mismatch");
        bytes = Buffer.concat(chunks, size);
        return Response.json({ ok: true, data: null });
      } catch (error) {
        if (error instanceof CapabilityStreamSizeError)
          throw new CodeBridgeRefusal(error.reason === "overflow" ? "code_file_size_limit" : "code_file_size_mismatch");
        throw error;
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    },
  );
  if (!bytes) {
    const outcome = z.object({ error: RunnerCallErrorSchema }).safeParse(await result.json());
    const code = outcome.success ? outcome.data.error.code : "code_file_source_refused";
    status = outcome.success ? (outcome.data.error.status ?? status) : status;
    throw Object.assign(new Error(`${code} (${status})`), { code, status });
  }
  return bytes;
}
