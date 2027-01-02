import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { readBoundedJson } from "../_internal/bounded-json";
import { capabilityActionReceiptIssues } from "../_internal/capability-reviews";
import { getCapability } from "../_internal/registry";
import type { AgentDecision } from "../ai/agents/rules";
import { capabilityCallDigest } from "../capabilities/calls";
import { recordCapabilityExecution } from "../capabilities/executions";
import { CapabilityStreamSizeError, exactStream } from "../capabilities/stream-body";
import { CodeBridgeRefusal } from "../code/bridge-contract";
import type { CapabilityStream } from "../contracts/capabilities";
import {
  CAPABILITY_FRAMEWORK_ERROR_CODES,
  CAPABILITY_MAX_REQUEST_BYTES,
  CAPABILITY_MAX_RESULT_BYTES,
  CAPABILITY_ORIGIN_HEADER,
  CapabilityErrorSchema,
  CapabilityOriginSchema,
  CapabilityStreamSchema,
  CapabilityStreamStatusSchema,
  capabilityActionPolicy,
  capabilityResultSchema,
  NormalizedCapabilityCallSchema,
} from "../contracts/capabilities";
import { redis } from "../runtime/clients";
import type { RequestAuthority } from "../server";
import { hasCredentialScope } from "../server/credential-scope";
import { preferredLocale } from "../server/locale";
import { AppAccessDeniedError, appAccessDeniedBody } from "../server/middleware/app-access";
import { AppUpdateRequiredError } from "../services/app-access";
import { invocationAuthorityFromRequest, withSignInLimit } from "../services/identity/invocation-authority";
import { refusedAsUnknownForm } from "../services/identity/invocation-forms";
import { invocationAuthorityFromMandate } from "../services/identity/invocation-mandate";
import { capabilityInvocationOperation } from "../services/identity/invocation-operations";
import type { InvocationAuthority } from "../services/identity/invocation-token";
import { issueInvocationToken as signInvocationToken } from "../services/identity/issue-invocation";
import { withActiveIdentitySigner } from "../services/identity/key-ring";
import { logger } from "../services/logging";
import { withMandateIssueAuthority } from "../services/mandates";
import { decryptSecret, encryptSecret } from "../services/secrets";
import { capabilityMessages } from "../shared/capability-messages";
import { LOCALE_HEADER } from "../shared/locale";
import type { CapabilityDispatchDependencies, MandatedCapabilityAuthority } from "./capabilities";

const log = logger("capability-streams");

const Grant = z.object({
  purpose: z.literal("capability-stream-v2"),
  continuation: z.string().nullable(),
  origin: CapabilityOriginSchema.default("http"),
  appId: z.string(),
  kind: z.enum(["queries", "actions"]),
  capabilityId: z.string(),
  schemaHash: z.string(),
  authority: z.string(),
  stream: CapabilityStreamSchema,
  requestId: z.string(),
  resources: z.object({ target: NormalizedCapabilityCallSchema.shape.target, refs: NormalizedCapabilityCallSchema.shape.refs }).optional(),
  codeCall: NormalizedCapabilityCallSchema.optional(),
  codeExpiresAt: z.number().int().positive().optional(),
  // Authenticated redemption identity, independent of the encrypted reference's transport encoding.
  redemptionId: z.uuid().optional(),
});
const CodeCallSnapshot = z.object({
  purpose: z.literal("code-stream-call-v1"),
  redemptionId: z.uuid(),
  call: NormalizedCapabilityCallSchema,
});
const codeCallKey = (redemptionId: string) => `capability-stream:code-call:v1:${redemptionId}`;
class CapabilityStreamExpiredError extends Error {}
export class CapabilityStreamReferenceLimitError extends Error {
  readonly code = "STREAM_REFERENCE_TOO_LARGE";
}
async function openGrant(id: string, options: { allowExpiredCode?: boolean } = {}) {
  const grant = Grant.parse(await decryptSecret(id));
  if (
    Date.parse(grant.stream.expiresAt) <= Date.now() ||
    (!options.allowExpiredCode && grant.codeExpiresAt !== undefined && grant.codeExpiresAt <= Date.now())
  )
    throw new CapabilityStreamExpiredError("Stream expired");
  if (grant.redemptionId && !grant.codeCall) {
    const encoded = await redis.send("GET", [codeCallKey(grant.redemptionId)]).catch(() => {
      throw new CodeBridgeRefusal("code_file_unavailable");
    });
    if (typeof encoded !== "string") throw new CodeBridgeRefusal("code_file_unavailable");
    const snapshot = CodeCallSnapshot.parse(await decryptSecret(encoded));
    if (snapshot.redemptionId !== grant.redemptionId) throw new Error("Code stream call mismatch");
    grant.codeCall = snapshot.call;
  }
  return grant;
}
/** A person's renewed session or OAuth token is the same caller: a stream they opened before stays readable. */
const binding = (authority: RequestAuthority) => {
  const identity = invocationAuthorityFromRequest(authority);
  if (identity.principal_type === "service_account" && identity.credential_kind !== "session") return JSON.stringify(identity);
  const { oauth_client_id: _client, credential_expires_at: _end, ...person } = identity;
  return JSON.stringify(person);
};
/**
 * An agent transfers only what it was offered itself, and nothing any more after it was stopped. As for a person, the limit of
 * the sign-in belongs to the caller: an order from another sign-in asks for an offer of its own.
 */
const agentBinding = ({ mandateId, mandateRevision, signInLimit }: MandatedCapabilityAuthority) =>
  `agent:${JSON.stringify([mandateId, mandateRevision, signInLimit ? [signInLimit.kind, [...new Set(signInLimit.scopes)].sort()] : null])}`;
export async function sealCapabilityStream(
  stream: CapabilityStream,
  params: {
    appId: string;
    kind: "queries" | "actions";
    capabilityId: string;
    schemaHash: string;
    authority?: RequestAuthority;
    target?: z.infer<typeof NormalizedCapabilityCallSchema>["target"];
    refs?: z.infer<typeof NormalizedCapabilityCallSchema>["refs"];
    /** Private Core continuation. No public request can supply this binding or call. */
    code?: { binding: string; call: z.infer<typeof NormalizedCapabilityCallSchema>; expiresAt: number };
    /** The mandate of the agent that made the call. Only Core knows it. */
    agent?: MandatedCapabilityAuthority;
    requestId: string;
    origin?: z.infer<typeof CapabilityOriginSchema>;
    continuation?: string;
  },
): Promise<CapabilityStream> {
  if (Buffer.byteLength(stream.id) > 2048) throw new Error("Provider stream ID exceeds 2 KiB");
  const caller = params.code
    ? `code:${params.code.binding}`
    : params.agent
      ? agentBinding(params.agent)
      : params.authority && binding(params.authority);
  if (!caller) throw new Error("Missing stream authority");
  const grant = Grant.parse({
    ...params,
    purpose: "capability-stream-v2",
    continuation: params.continuation ?? null,
    authority: caller,
    resources:
      !params.code && (params.target || Object.keys(params.refs ?? {}).length)
        ? { target: params.target ?? null, refs: params.refs ?? {} }
        : undefined,
    codeExpiresAt: params.code?.expiresAt,
    ...(params.code ? { redemptionId: randomUUID() } : {}),
    stream,
  });
  const id = await encryptSecret(grant);
  if (id.length > 8192) throw new CapabilityStreamReferenceLimitError("Stream reference exceeds its 8192-character limit");
  if (params.code && grant.redemptionId) {
    if (Buffer.byteLength(JSON.stringify(params.code.call)) > CAPABILITY_MAX_REQUEST_BYTES) throw new CodeBridgeRefusal("code_input_limit");
    // Call input can fill the JSON budget. Keep it out of the bounded FileRef,
    // encrypted at rest until the run deadline (upload retries: at most 24h).
    // A retry can rebind a write reservation after the original run expires.
    const expiresAt =
      params.kind === "actions" && stream.direction === "write"
        ? Date.parse(stream.expiresAt)
        : Math.min(Date.parse(stream.expiresAt), params.code.expiresAt);
    const ttl = Math.max(1, Math.min(86_400_000, expiresAt - Date.now()));
    const snapshot = await encryptSecret(
      CodeCallSnapshot.parse({
        purpose: "code-stream-call-v1",
        redemptionId: grant.redemptionId,
        call: params.code.call,
      }),
    );
    await redis.send("SET", [codeCallKey(grant.redemptionId), snapshot, "PX", String(ttl)]).catch((error) => {
      if (error instanceof CodeBridgeRefusal) throw error;
      throw new CodeBridgeRefusal("code_file_unavailable");
    });
  }
  return CapabilityStreamSchema.parse({
    ...stream,
    expiresAt: params.code ? new Date(Math.min(Date.parse(stream.expiresAt), params.code.expiresAt)).toISOString() : stream.expiresAt,
    id,
  });
}
const denied = (status = 403, code = "STREAM_DENIED") =>
  Response.json({ code, message: "Stream unavailable or not authorized" }, { status });

/** Core-only inspection; does not redeem or authorize a transfer. */
export async function inspectCodeStream(id: string, continuation: string) {
  const grant = await openGrant(id);
  if (
    grant.authority !== `code:${continuation}` ||
    grant.continuation !== continuation ||
    !grant.codeCall ||
    !grant.redemptionId ||
    Date.parse(grant.stream.expiresAt) <= Date.now() ||
    !grant.codeExpiresAt ||
    grant.codeExpiresAt <= Date.now()
  )
    throw new Error("Invalid Code file reference");
  return { ...grant, codeCall: grant.codeCall, redemptionId: grant.redemptionId };
}

/** A fresh, authorized idempotent target call can continue the same provider reservation.
 * This issues a NEW grant; the old run's reference and deadline never change. */
export async function rebindCodeWriteStream(
  stream: CapabilityStream,
  code: NonNullable<Parameters<typeof sealCapabilityStream>[1]["code"]>,
) {
  const grant = await openGrant(stream.id, { allowExpiredCode: true });
  const previous = grant.continuation ? JSON.parse(grant.continuation) : null;
  const current: unknown = JSON.parse(code.binding);
  if (
    !grant.codeCall ||
    grant.kind !== "actions" ||
    grant.stream.direction !== "write" ||
    !Array.isArray(previous) ||
    !Array.isArray(current) ||
    previous[0] !== "code-file-v1" ||
    previous[1] !== current[1] ||
    capabilityCallDigest(grant.codeCall) !== capabilityCallDigest(code.call) ||
    Date.parse(grant.stream.expiresAt) <= Date.now()
  )
    throw new Error("Code upload reservation unavailable");
  return sealCapabilityStream(grant.stream, {
    appId: grant.appId,
    kind: grant.kind,
    capabilityId: grant.capabilityId,
    schemaHash: grant.schemaHash,
    requestId: grant.requestId,
    origin: grant.origin,
    continuation: code.binding,
    code,
  });
}

/**
 * Whose claim an idempotency key belongs to can come back with another sign-in, such as a person in the browser after their
 * API key. The answer of the claim then carries the reference of the first sign-in, which counts only there. This issues a
 * NEW one for the same reservation, with the same end. Call it only with the answer of a claim that belongs to the caller.
 * A reference that cannot be issued again comes back as it is, and using it says why.
 */
export async function rebindWriteStream(
  stream: CapabilityStream,
  call: Required<Pick<Parameters<typeof sealCapabilityStream>[1], "appId" | "capabilityId" | "schemaHash" | "target" | "refs">> & {
    authority: RequestAuthority;
  },
): Promise<CapabilityStream> {
  const grant = await openGrant(stream.id).catch(() => null);
  if (
    !grant ||
    grant.kind !== "actions" ||
    grant.stream.direction !== "write" ||
    grant.codeCall ||
    grant.continuation !== null ||
    grant.appId !== call.appId ||
    grant.capabilityId !== call.capabilityId ||
    grant.schemaHash !== call.schemaHash ||
    !isDeepStrictEqual(grant.resources ?? { target: null, refs: {} }, { target: call.target ?? null, refs: call.refs ?? {} }) ||
    grant.authority === binding(call.authority)
  )
    return stream;
  return sealCapabilityStream(grant.stream, { ...call, kind: grant.kind, requestId: grant.requestId, origin: grant.origin });
}

/** A transfer continues an already-authorized operation; it cannot manufacture a new Action. */
export async function dispatchCapabilityStream(
  request: Request,
  authority: RequestAuthority | null,
  verb: string,
  dependencies: CapabilityDispatchDependencies & {
    recordStreamExecution?: typeof recordCapabilityExecution;
    continuation?: string;
    allow?: (operation: { appId: string; capabilityId: string }) => Promise<boolean>;
    /** Verified runner bridge only; reissues through its fenced mandate wrapper. */
    code?: { binding: string; mandate: MandatedCapabilityAuthority; runId: string };
    /** Core-only: the agent that made the call, and what its rules say about this operation now. */
    agent?: { mandate: MandatedCapabilityAuthority; decision: AgentDecision };
  } = {},
): Promise<Response> {
  const id = request.headers.get("x-cloud-stream-id");
  if (!id || id.length > 8192 || !["read", "write", "status", "abort"].includes(verb)) return denied(400);
  let grant: z.infer<typeof Grant>;
  try {
    grant = await openGrant(id);
  } catch (error) {
    if (error instanceof CapabilityStreamExpiredError) return denied(410, "STREAM_EXPIRED");
    if (error instanceof CodeBridgeRefusal) return denied(error.errorStatus, error.code);
    return denied();
  }
  try {
    if (dependencies.code) {
      if (authority || !grant.codeCall || grant.authority !== `code:${dependencies.code.binding}`) return denied();
    } else if (dependencies.agent) {
      if (authority || grant.authority !== agentBinding(dependencies.agent.mandate)) return denied();
    } else if (!authority || grant.codeCall || grant.authority !== binding(authority)) return denied();
  } catch {
    return denied();
  }
  if (grant.continuation !== (dependencies.continuation ?? null)) return denied();
  if (dependencies.allow && !(await dependencies.allow(grant))) return denied();
  if ((verb === "read") !== (grant.stream.direction === "read")) return denied();
  if (authority && !hasCredentialScope(authority, grant.appId, grant.kind === "actions" ? "write" : "read", "admin")) return denied();
  const startedAt = new Date();
  let recorded = false;
  let destructive = false;
  let issuedAuthority: InvocationAuthority | undefined;
  const record = async (status: number, errorCode: string | null = null) => {
    if (recorded || (verb !== "read" && verb !== "write")) return;
    recorded = true;
    const identity = authority ? invocationAuthorityFromRequest(authority) : issuedAuthority;
    if (!identity) return;
    const actorId = identity.sub;
    const subjectId = identity.access_subject_id;
    await (dependencies.recordStreamExecution ?? recordCapabilityExecution)({
      requestId: grant.requestId,
      origin: grant.origin,
      appId: grant.appId,
      capability: `${grant.appId}.${grant.capabilityId}`,
      kind: grant.kind === "queries" ? "query" : "action",
      destructive,
      actorKind: identity.principal_type,
      actorId,
      userId: identity.principal_type === "user" ? actorId : (identity.delegated_user_id ?? null),
      accessSubject: subjectId !== actorId ? { type: identity.access_subject_type, id: subjectId } : null,
      status: status < 400 ? "succeeded" : status === 403 ? "denied" : status === 504 ? "timed_out" : "failed",
      errorCode,
      inputMeta: { type: "object", keys: [`stream.${verb}`], omittedKeys: 0 },
      outputMeta: status < 400 ? { type: "number", value: grant.stream.size } : null,
      startedAt,
      completedAt: new Date(),
    }).catch(() => log.error("Stream execution could not be recorded", { requestId: grant.requestId }));
  };
  /** The application is older than Core. Nothing was transferred, and only its update helps. */
  const updateRequired = async () => {
    const code = CAPABILITY_FRAMEWORK_ERROR_CODES.appUpdateRequired;
    await record(502, code);
    const message = capabilityMessages(preferredLocale(request.headers)).appUpdateRequired({ appId: grant.appId });
    return Response.json({ code, message }, { status: 502 });
  };
  let outdated = false;
  let agentRefused = false;
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(300_000)]);
  try {
    const entry = await (dependencies.getCapability ?? getCapability)(grant.appId);
    const operation = entry?.manifest[grant.kind].find((item) => item.localId === grant.capabilityId);
    if (
      !entry ||
      !operation ||
      operation.schemaHash !== grant.schemaHash ||
      operation.stream?.direction !== grant.stream.direction ||
      grant.stream.size > operation.stream.maxBytes ||
      (dependencies.code && "code" in operation && operation.code === false) ||
      ((dependencies.code || dependencies.agent) &&
        (("unattended" in operation && operation.unattended === false) || ("appOnly" in operation && operation.appOnly)))
    )
      return denied(409, "SCHEMA_MISMATCH");
    destructive = "destructive" in operation && operation.destructive;
    const signed = await (dependencies.withActiveSigner ?? withActiveIdentitySigner)(
      "invocation",
      async (signer, db) => {
        const sign = (identity: InvocationAuthority) => {
          issuedAuthority = identity;
          return (dependencies.signInvocation ?? signInvocationToken)(
            {
              targetAppId: grant.appId,
              callingAppId: "core",
              operation: capabilityInvocationOperation(grant.kind, grant.capabilityId),
              schemaHash: operation.schemaHash,
              authority: identity,
              requestId: grant.requestId,
              signer,
              issuer: signer.issuer,
            },
            { db },
          ).catch((error) => {
            outdated = error instanceof AppUpdateRequiredError;
            throw error;
          });
        };
        const code = dependencies.code;
        if (code && grant.codeCall) {
          if (!dependencies.withMandateIssueAuthority) throw new Error("Code stream needs a fenced issuer");
          const issued = await dependencies.withMandateIssueAuthority(
            {
              ...code.mandate,
              expectedRevision: code.mandate.mandateRevision,
              targetAppId: grant.appId,
              operation: capabilityInvocationOperation(grant.kind, grant.capabilityId),
              actionApproval: "none",
              input: grant.codeCall.input,
              call: grant.codeCall,
              capabilityApproval: "approval" in operation ? (operation.approval ?? "always") : "always",
              capabilityPolicy: capabilityActionPolicy(entry.manifest, grant.capabilityId),
              requestId: grant.requestId,
              codeRun: true,
            },
            (current) =>
              sign(
                withSignInLimit({ ...invocationAuthorityFromMandate(current), workload_run: code.runId }, code.mandate.signInLimit ?? null),
              ),
            { db },
          );
          if (!issued.ok) throw new Error("Code stream mandate unavailable");
          return issued.data;
        }
        const agent = dependencies.agent;
        if (agent) {
          const issued = await (dependencies.withMandateIssueAuthority ?? withMandateIssueAuthority)(
            {
              mandateId: agent.mandate.mandateId,
              expectedRevision: agent.mandate.mandateRevision,
              ownerAppId: agent.mandate.ownerAppId,
              targetAppId: grant.appId,
              operation: capabilityInvocationOperation(grant.kind, grant.capabilityId),
              actionApproval: agent.mandate.actionApproval ?? "none",
              requestId: grant.requestId,
              agentDecision: agent.decision,
            },
            (current) => sign(withSignInLimit(invocationAuthorityFromMandate(current), agent.mandate.signInLimit ?? null)),
            { db },
          );
          if (issued.ok) return issued.data;
          agentRefused = issued.error.code !== "INTERNAL";
          throw new Error("Agent stream mandate unavailable");
        }
        if (!authority) throw new Error("Missing stream authority");
        return sign(invocationAuthorityFromRequest(authority));
      },
      { signal, timeoutMs: 30_000 },
    );
    const headers = new Headers({
      authorization: `Bearer ${signed.token}`,
      "x-request-id": grant.requestId,
      "x-cloud-capability-schema-hash": operation.schemaHash,
      "x-cloud-stream-offer": Buffer.from(JSON.stringify(grant.stream)).toString("base64url"),
      "content-type": "application/octet-stream",
    });
    const resources = grant.codeCall ?? grant.resources;
    if (resources && (resources.target || Object.keys(resources.refs).length)) {
      headers.set(
        "x-cloud-stream-resources",
        Buffer.from(JSON.stringify({ target: resources.target, refs: resources.refs })).toString("base64url"),
      );
    }
    headers.set(CAPABILITY_ORIGIN_HEADER, grant.origin);
    if (request.headers.has(LOCALE_HEADER)) headers.set(LOCALE_HEADER, request.headers.get(LOCALE_HEADER)!);
    if (request.headers.has("accept-language")) headers.set("accept-language", request.headers.get("accept-language")!);
    const body =
      verb === "write"
        ? exactStream(
            request.body ??
              new ReadableStream({
                start(c) {
                  c.close();
                },
              }),
            grant.stream.size,
          )
        : undefined;
    const response = await (dependencies.fetch ?? fetch)(
      `${entry.endpoint}/streams/${grant.kind}/${encodeURIComponent(grant.capabilityId)}/${verb}`,
      {
        method: "POST",
        headers,
        body,
        signal,
        redirect: "error",
        // @ts-expect-error Bun and Node stream request bodies use duplex.
        duplex: body ? "half" : undefined,
      },
    );
    log.info("Capability stream response", {
      requestId: grant.requestId,
      appId: grant.appId,
      capabilityId: grant.capabilityId,
      verb,
      status: response.status,
      bytes: grant.stream.size,
    });
    if (verb === "read" && response.ok) {
      if (!response.body) return denied(502, "STREAM_FAILED");
      const reader = exactStream(response.body, grant.stream.size).getReader();
      return new Response(
        new ReadableStream({
          async pull(controller) {
            try {
              const chunk = await reader.read();
              if (chunk.done) {
                await record(200);
                controller.close();
              } else controller.enqueue(chunk.value);
            } catch (error) {
              await record(502, "STREAM_FAILED");
              controller.error(error instanceof CapabilityStreamSizeError ? error : new Error("Incomplete capability stream"));
            }
          },
          async cancel(reason) {
            await reader.cancel(reason).catch(() => undefined);
            await record(499, "REQUEST_CANCELLED");
          },
        }),
        {
          headers: {
            "content-type": grant.stream.mediaType,
            "content-length": String(grant.stream.size),
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
          },
        },
      );
    }
    if (issuedAuthority && refusedAsUnknownForm(issuedAuthority, response)) {
      await response.body?.cancel();
      log.warn(capabilityMessages().appUpdateRequired({ appId: grant.appId }), { appId: grant.appId, requestId: grant.requestId });
      return updateRequired();
    }
    const receipt = await readBoundedJson(response, CAPABILITY_MAX_RESULT_BYTES);
    if (!receipt.ok) {
      await record(502, "STREAM_FAILED");
      return denied(502, "STREAM_FAILED");
    }
    if (response.ok) {
      const resultSchema = capabilityResultSchema(z.fromJSONSchema(operation.dataSchema));
      const parsed = (verb === "write" ? resultSchema : CapabilityStreamStatusSchema).safeParse(receipt.data);
      if (!parsed.success) {
        await record(502, "STREAM_FAILED");
        return denied(502, "STREAM_FAILED");
      }
      const nested =
        verb === "write" ? parsed.data : "state" in parsed.data && parsed.data.state === "completed" ? parsed.data.result : null;
      if (nested && !resultSchema.safeParse(nested).success) {
        await record(502, "STREAM_FAILED");
        return denied(502, "STREAM_FAILED");
      }
      if (nested && typeof nested === "object" && "stream" in nested) {
        await record(502, "STREAM_FAILED");
        return denied(502, "STREAM_FAILED");
      }
      // The same receipt rules as an ordinary Action result, so a stream completion cannot skip them.
      if (
        nested &&
        typeof nested === "object" &&
        "receipt" in nested &&
        nested.receipt !== undefined &&
        (grant.kind !== "actions" || capabilityActionReceiptIssues(nested.receipt, "links" in nested ? nested.links : undefined).length > 0)
      ) {
        await record(502, "STREAM_FAILED");
        return denied(502, "STREAM_FAILED");
      }
    }
    if (!response.ok) {
      const error = CapabilityErrorSchema.safeParse(receipt.data);
      const status = response.status === 401 ? 502 : response.status;
      await record(status, error.success ? error.data.code : "STREAM_FAILED");
      if (!error.success || response.status === 401) return denied(status, "STREAM_FAILED");
    } else await record(response.status);
    return Response.json(receipt.data, { status: response.status, headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (outdated) return updateRequired();
    if (agentRefused) return denied();
    if (error instanceof AppAccessDeniedError) {
      await record(403, error.code);
      return Response.json(appAccessDeniedBody(error.app), { status: 403 });
    }
    const status = request.signal.aborted ? 499 : signal.aborted ? 504 : 502;
    const code = status === 499 ? "REQUEST_CANCELLED" : status === 504 ? "DEADLINE_EXCEEDED" : "STREAM_FAILED";
    await record(status, code);
    return Response.json({ code, message: "Transfer interrupted; inspect write status before retrying" }, { status });
  }
}
