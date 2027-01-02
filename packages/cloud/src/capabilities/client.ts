import { z } from "zod";
import { BoundViewSchema } from "#block-view-schema";
import { beginAppAction } from "../browser/app-actions";
import {
  CAPABILITY_FRAMEWORK_ERROR_CODES,
  CAPABILITY_MAX_CATALOG_BYTES,
  CAPABILITY_MAX_REVIEW_CONTENT_BYTES,
  CAPABILITY_MAX_REVIEW_RESPONSE_BYTES,
  CapabilityActionReviewDataSchema,
  type CapabilityReviewContentRef,
  CapabilityReviewContentRefSchema,
  capabilityResultSchema,
} from "../contracts/capability-calls";
import { CAPABILITY_VIEW_LEVEL, CAPABILITY_VIEW_LEVEL_HEADER } from "../contracts/capability-view-level";
import { capabilityMessages } from "../shared/capability-messages";
import { LOCALE_HEADER } from "../shared/locale";
import { readCapabilityResponse } from "./response";
import type {
  CapabilityCatalogClientResult,
  CapabilityCatalogOptions,
  CapabilityClientError,
  CapabilityClientResult,
  CapabilityHttpOptions,
  CapabilityInvocation,
  CapabilityReviewClientResult,
} from "./types";

export type {
  CapabilityCatalogClientResult,
  CapabilityCatalogOptions,
  CapabilityClientError,
  CapabilityClientResult,
  CapabilityHttpOptions,
  CapabilityInvocation,
  CapabilityKind,
  CapabilityReviewClientResult,
} from "./types";

const capabilityPath = (invocation: Pick<CapabilityInvocation, "appId" | "capabilityId" | "kind">, review = false): string => {
  const kind = invocation.kind === "query" ? "queries" : "actions";
  return `/capabilities/v1/${kind}/${encodeURIComponent(invocation.appId)}/${encodeURIComponent(invocation.capabilityId)}${review ? "/review" : ""}`;
};

const requestUrl = (baseUrl: string, path: string): string => `${baseUrl.replace(/\/$/, "")}${path}`;

const unavailable = (
  cause: unknown,
  invocation?: Pick<CapabilityInvocation, "kind" | "idempotencyKey">,
  locale?: string,
): { ok: false; error: CapabilityClientError } => ({
  ok: false,
  error:
    invocation?.kind === "action" && !invocation.idempotencyKey
      ? {
          code: CAPABILITY_FRAMEWORK_ERROR_CODES.actionOutcomeUnknown,
          message: capabilityMessages(locale).actionOutcomeUnknown,
          status: 502,
          details: { retrySafe: false },
        }
      : cause instanceof Error && cause.name === "AbortError"
        ? { code: CAPABILITY_FRAMEWORK_ERROR_CODES.requestCancelled, message: capabilityMessages(locale).requestCancelled, status: 499 }
        : { code: CAPABILITY_FRAMEWORK_ERROR_CODES.appUnavailable, message: capabilityMessages(locale).cloudUnavailable, status: 503 },
});

const clientLocale = (headers?: HeadersInit): string | undefined => {
  try {
    return new Headers(headers).get(LOCALE_HEADER) ?? (typeof document === "undefined" ? undefined : document.documentElement.lang);
  } catch {
    return typeof document === "undefined" ? undefined : document.documentElement.lang;
  }
};

const invokeCapabilityWithResultSchema = async <TDataSchema extends z.ZodType, TInput = unknown>(
  invocation: CapabilityInvocation<TInput>,
  dataSchema: TDataSchema,
  options: CapabilityHttpOptions = {},
): Promise<CapabilityClientResult<z.output<TDataSchema>>> => {
  const headers = new Headers(options.headers);
  headers.set("accept", "application/json");
  headers.set("content-type", "application/json");
  headers.set(CAPABILITY_VIEW_LEVEL_HEADER, String(CAPABILITY_VIEW_LEVEL));
  if (invocation.idempotencyKey) headers.set("idempotency-key", invocation.idempotencyKey);
  const finishAction = invocation.kind === "action" ? beginAppAction() : () => {};
  try {
    const response = await (options.fetch ?? globalThis.fetch)(requestUrl(options.baseUrl ?? "/api", capabilityPath(invocation)), {
      method: "POST",
      credentials: "same-origin",
      headers,
      body: JSON.stringify({
        input: invocation.input,
        ...(invocation.target ? { target: invocation.target } : {}),
        ...(invocation.refs ? { refs: invocation.refs } : {}),
      }),
      signal: invocation.signal,
    });
    const result = await readCapabilityResponse(response, capabilityResultSchema(dataSchema, { consumer: true }));
    if (
      invocation.kind === "action" &&
      !invocation.idempotencyKey &&
      !result.ok &&
      (result.error.code === CAPABILITY_FRAMEWORK_ERROR_CODES.invalidAppResponse ||
        result.error.code === CAPABILITY_FRAMEWORK_ERROR_CODES.responseTooLarge)
    ) {
      return unavailable(new Error("Action response was invalid"), invocation, clientLocale(options.headers));
    }
    return result;
  } catch (cause) {
    return unavailable(cause, invocation, clientLocale(options.headers));
  } finally {
    finishAction();
  }
};

export const invokeCapability = <TInput = unknown>(
  invocation: CapabilityInvocation<TInput>,
  options: CapabilityHttpOptions = {},
): Promise<CapabilityClientResult<unknown>> => invokeCapabilityWithResultSchema(invocation, z.unknown(), options);

export const invokeCapabilityWithDataSchema = <TDataSchema extends z.ZodType, TInput = unknown>(
  invocation: CapabilityInvocation<TInput>,
  dataSchema: TDataSchema,
  options: CapabilityHttpOptions = {},
): Promise<CapabilityClientResult<z.output<TDataSchema>>> => invokeCapabilityWithResultSchema(invocation, dataSchema, options);

export const listCapabilityCatalog = async (options: CapabilityCatalogOptions = {}): Promise<CapabilityCatalogClientResult> => {
  const query = new URLSearchParams();
  if (options.cursor) query.set("cursor", options.cursor);
  if (options.limit !== undefined) query.set("limit", String(options.limit));
  const suffix = query.size > 0 ? `?${query}` : "";
  try {
    // The manifest schemas load with the first catalog, so a page that only calls capabilities never loads them; the
    // request does not wait for them.
    const [response, { CapabilityCatalogSchema }] = await Promise.all([
      (options.fetch ?? globalThis.fetch)(requestUrl(options.baseUrl ?? "/api", `/capabilities/v1/catalog${suffix}`), {
        method: "GET",
        credentials: "same-origin",
        headers: new Headers(options.headers),
        signal: options.signal,
      }),
      import("./catalog-schema"),
    ]);
    return readCapabilityResponse(response, CapabilityCatalogSchema, CAPABILITY_MAX_CATALOG_BYTES);
  } catch (cause) {
    return unavailable(cause, undefined, clientLocale(options.headers));
  }
};

export const reviewCapabilityAction = async <TInput = unknown>(
  invocation: Omit<CapabilityInvocation<TInput>, "kind" | "idempotencyKey">,
  options: CapabilityHttpOptions = {},
): Promise<CapabilityReviewClientResult> => {
  const headers = new Headers(options.headers);
  headers.set("accept", "application/json");
  headers.set("content-type", "application/json");
  const action = { ...invocation, kind: "action" as const };
  try {
    const response = await (options.fetch ?? globalThis.fetch)(requestUrl(options.baseUrl ?? "/api", capabilityPath(action, true)), {
      method: "POST",
      credentials: "same-origin",
      headers,
      body: JSON.stringify({
        input: invocation.input,
        ...(invocation.target ? { target: invocation.target } : {}),
        ...(invocation.refs ? { refs: invocation.refs } : {}),
      }),
      signal: invocation.signal,
    });
    return await readCapabilityResponse(
      response,
      CapabilityActionReviewDataSchema,
      CAPABILITY_MAX_REVIEW_RESPONSE_BYTES,
      invocation.signal,
    );
  } catch (cause) {
    return unavailable(cause, undefined, clientLocale(options.headers));
  }
};

/** Load exactly one stored snapshot using the caller's normal Cloud authentication. A locator grants no access. */
export const readCapabilityReviewContent = async (
  reference: CapabilityReviewContentRef,
  options: CapabilityHttpOptions & { signal?: AbortSignal } = {},
) => {
  try {
    const ref = CapabilityReviewContentRefSchema.parse(reference);
    const response = await (options.fetch ?? globalThis.fetch)(
      requestUrl(options.baseUrl ?? "/api", `${ref.href.slice(4)}?digest=${encodeURIComponent(ref.digest)}`),
      { headers: options.headers, credentials: "same-origin", cache: "no-store", signal: options.signal },
    );
    return await readCapabilityResponse(response, BoundViewSchema, CAPABILITY_MAX_REVIEW_CONTENT_BYTES, options.signal);
  } catch (cause) {
    return unavailable(cause, undefined, clientLocale(options.headers));
  }
};

/** Resolve an interactive entry; this never runs a domain mutation. */
export const resolveCommand = async (
  command: string,
  input: unknown = {},
  commandOptions: import("../contracts/commands").CommandOptions = {},
  options: CapabilityHttpOptions & { signal?: AbortSignal } = {},
): Promise<import("./types").CapabilityResultState<{ href: string }>> => {
  const { CommandRequestSchema, CommandLinkSchema } = await import("../contracts/commands");
  const separator = command.indexOf(".");
  if (separator < 1) throw new Error("Expected a qualified Command id");
  const appId = command.slice(0, separator);
  const localId = command.slice(separator + 1);
  const body = CommandRequestSchema.parse({ input, ...commandOptions });
  const headers = new Headers(options.headers);
  headers.set("content-type", "application/json");
  try {
    const response = await (options.fetch ?? globalThis.fetch)(
      requestUrl(options.baseUrl ?? "/api", `/capabilities/v1/commands/${encodeURIComponent(appId)}/${encodeURIComponent(localId)}`),
      {
        method: "POST",
        headers,
        credentials: "same-origin",
        body: JSON.stringify(body),
        signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
      },
    );
    return await readCapabilityResponse(response, CommandLinkSchema);
  } catch (cause) {
    return unavailable(cause, undefined, clientLocale(options.headers));
  }
};

export { capabilityChatAsksText } from "../_internal/capability-sentences";
export {
  actionReview,
  type CapabilityReviewForms,
  capabilityReviewRememberScope,
  capabilityReviewView,
} from "./reviews";
export { type CapabilityStreamVerb, transferCapabilityStream } from "./streams";
